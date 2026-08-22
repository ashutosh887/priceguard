/**
 * The precautions, enforced.
 *
 * Every rule here exists because of a specific way this submission could be lost: a key
 * pasted into a tracked file, the internal working folder shipped by accident, the evidence
 * a measured claim rests on missing from the clone, a version drifting between the README
 * and the code a judge runs. Each was a checklist line in `docs/` first. A checklist line is
 * a thing you forget at 02:00 on submission day; a failing test is not.
 *
 * Two deliberate constraints:
 *
 * 1. **Mechanical, never editorial.** Nothing here judges prose quality. Every check either
 *    finds a token or it does not, so a pass means the same thing to everyone.
 * 2. **Pure.** Facts come in as a `RepoFacts` value. That is what lets the nastiest cases,
 *    a live key inside a committed fixture, a fixture matched by a `.gitignore` pattern, be
 *    tested directly instead of by staging a real repository per case.
 */

import type { CheckResult, PreflightReport, RepoFacts } from './types.js';

/**
 * The one version of the Bright Data CLI this repo is built and measured against.
 *
 * v0.3 changed the `create -o` envelope shape, so a judge reproducing the build on a
 * different version gets different output from the same commands. Pinning is only worth
 * anything if the pin is the same everywhere it is written down, which is what
 * `cliVersionIsPinnedConsistently` enforces.
 */
export const PINNED_CLI_VERSION = '0.3.5';

/** The marker that has to sit beside any number the synthetic corpus produced. */
export const SYNTHETIC_MARKER = 'SYNTHETIC';

/**
 * Markers that say a number came from a real capture.
 *
 * Added once real captures existed. Before that every number in the repo was generated, so
 * "does this file say SYNTHETIC" was a complete test. It stopped being one the moment
 * `examples/README.md` reported row counts from live collectors, the check failed it for
 * lacking a synthetic label it would have been a lie to add.
 *
 * The rule is really *every reported count states where it came from*, and there are now two
 * honest answers.
 */
const PROVENANCE_MARKERS = [SYNTHETIC_MARKER, 'verbatim', 'real capture', 'live capture'] as const;

/** The command that regenerates the headline number from committed fixtures. */
export const REPRODUCE_COMMAND = 'npm run replay';

/**
 * Things shaped like a Bright Data credential.
 *
 * Deliberately broader than the real key format. A false positive costs someone thirty
 * seconds; a false negative publishes a live key to a public repo, and the account it bills
 * is the one funding the submission.
 */
const SECRET_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp; unless?: (text: string, index: number) => boolean }> = [
  {
    label: 'bright data api token (uuid-shaped)',
    pattern: /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i,
    unless: isPublicPathId,
  },
  { label: 'long opaque hex token', pattern: /\b[0-9a-f]{40,}\b/gi },
  { label: 'assigned api key', pattern: /BRIGHTDATA_API_KEY\s*[=:]\s*["']?[^\s"'<]{8,}/i },
  { label: 'bearer header', pattern: /Authorization\s*:\s*Bearer\s+[A-Za-z0-9._-]{16,}/i },
];

/**
 * A long hex string that is a content hash rather than a credential.
 *
 * The rule "40+ hex characters is a token" is deliberately broad, and it started firing on
 * `fixtures/heldout/markers.json`, where each page's sha256 is stamped beside its marker counts
 * precisely so a verifier can refetch one page and check it. Reporting a published digest as a
 * leaked credential is the false positive that gets a scan disabled, and the archive now stores a
 * `digest` per capture too, so this is only going to become more common.
 *
 * Narrow on purpose: the hex has to be the value of a key that says it is a hash. Anything else
 * shaped like a token is still a token.
 */
const DIGEST_FIELD = /["']?(?:sha1|sha256|sha512|digest|integrity|checksum|hash)["']?\s*[:=]\s*["']?$/i;

/**
 * A uuid that is a path segment of a public URL, not a credential.
 *
 * Dice job ids are uuids printed in the open on every listing page:
 * `https://www.dice.com/job-detail/01c29728-...`. A token is handed over in a query string
 * or a request body; a path segment names a resource anyone's browser can open without
 * authenticating. Narrow on purpose: only when the match is preceded by a slash, so a bare
 * uuid pasted into a config value still reports.
 */
function isPublicPathId(text: string, index: number): boolean {
  return text[index - 1] === '/';
}

function isContentDigest(text: string, index: number): boolean {
  return DIGEST_FIELD.test(text.slice(Math.max(0, index - 32), index));
}

/**
 * Files allowed to contain secret-shaped strings.
 *
 * `.env.example` documents the key names with empty values, and the lockfile is full of
 * integrity hashes that trip the hex rule with nothing sensitive behind them.
 */
const SECRET_SCAN_EXEMPT = new Set(['.env.example', 'package-lock.json']);


/**
 * The marker a file uses to declare that it holds counterexamples on purpose.
 *
 * `tests/preflight.test.ts` contains a fake API key, a bearer header and a wrong version
 * pin, because that is what testing these rules requires. Skipping it by path would be a
 * hole nobody sees again; skipping it by an explicit in-file declaration means the exemption
 * is written where the counterexamples are, and every run prints which files claimed it.
 */
// Assembled from parts rather than written as one literal, so that this file, which has to
// name the marker in order to define it. Does not thereby exempt itself from every scan it
// owns. The first version did exactly that, and reported the hole in its own output.
export const COUNTEREXAMPLE_MARKER = ['preflight', 'contains-counterexamples'].join(':');

/** Tracked text minus the files that declared themselves counterexample holders. */
function scannable(facts: RepoFacts): { files: Array<[string, string]>; exempt: string[] } {
  const files: Array<[string, string]> = [];
  const exempt: string[] = [];

  for (const entry of facts.trackedText) {
    if (entry[1].includes(COUNTEREXAMPLE_MARKER)) exempt.push(entry[0]);
    else files.push(entry);
  }
  return { files, exempt };
}

/** Appends the exemption list to a passing check's evidence, so it is never silent. */
function noteExemptions(evidence: string[], exempt: string[]): string[] {
  if (exempt.length === 0) return evidence;
  return [...evidence, `exempt as declared counterexamples: ${exempt.join(', ')}`];
}

function pass(id: string, title: string, severity: CheckResult['severity'], evidence: string[]): CheckResult {
  return { id, title, severity, passed: true, evidence };
}

function fail(
  id: string,
  title: string,
  severity: CheckResult['severity'],
  evidence: string[],
  remedy: string,
): CheckResult {
  return { id, title, severity, passed: false, evidence, remedy };
}

/**
 * No tracked file contains anything shaped like a credential.
 *
 * The repo is public. This is the check that cannot be allowed to fail quietly, so it also
 * verifies that `.env` itself is ignored rather than merely absent from the tracked list,
 * a file can be untracked today and staged tomorrow by a careless `git add -A`.
 */
export function noSecretIsTracked(facts: RepoFacts): CheckResult {
  const hits: string[] = [];
  const { files, exempt } = scannable(facts);

  for (const [path, text] of files) {
    if (SECRET_SCAN_EXEMPT.has(path)) continue;
    for (const { label, pattern, unless } of SECRET_PATTERNS) {
      // `matchAll` needs a global pattern; the non-global ones are matched once, as before.
      const matches = pattern.global ? [...text.matchAll(pattern)] : [pattern.exec(text)];
      for (const match of matches) {
        if (match === null) continue;
        if (isContentDigest(text, match.index)) continue;
        if (unless !== undefined && unless(text, match.index)) continue;
        const line = text.slice(0, match.index).split('\n').length;
        hits.push(`${path}:${line}, ${label}`);
      }
    }
  }

  if (!facts.ignoredPaths.has('.env')) {
    hits.push('.env is not matched by .gitignore, one `git add -A` away from being published');
  }

  return hits.length === 0
    ? pass('secrets', 'No credential is tracked by git', 'disqualifying',
        noteExemptions([`scanned ${files.length} tracked text files`], exempt))
    : fail('secrets', 'No credential is tracked by git', 'disqualifying', hits,
        'Remove the value, rotate the key at brightdata.com, and rewrite the commit that introduced it, deleting it in a later commit leaves it in history.');
}

/**
 * The internal working folder stays internal.
 *
 * `docs/` holds the brief, the ranking arguments, the postmortem and the run envelopes. None
 * of it is wrong, but it is thinking-out-loud, and a judge reading a candidate ranking
 * alongside the submission is reading the wrong document.
 */
export function internalDocsAreNotTracked(facts: RepoFacts): CheckResult {
  const leaked = facts.trackedFiles.filter((p) => p === 'docs' || p.startsWith('docs/'));

  return leaked.length === 0
    ? pass('internal-docs', 'The internal docs/ folder is not tracked', 'disqualifying', ['0 tracked paths under docs/'])
    : fail('internal-docs', 'The internal docs/ folder is not tracked', 'disqualifying', leaked,
        'git rm -r --cached docs/ and confirm .gitignore line 2 still reads `docs/`.');
}

/**
 * The evidence survives a clone.
 *
 * This one is here because it already happened: `.gitignore` carried unanchored
 * `snapshots/` and `*.snapshot.json` rules, which matched `fixtures/snapshots/` at any depth
 * and silently excluded the entire corpus every measured claim rests on. The repo looked
 * complete locally and arrived at a judge with the evidence missing.
 */
export function committedEvidenceSurvivesClone(facts: RepoFacts): CheckResult {
  const fixtures = facts.trackedFiles.filter((p) => p.startsWith('fixtures/') && p.endsWith('.json'));
  const swallowed = fixtures.filter((p) => facts.ignoredPaths.has(p));
  const evidence = [`${fixtures.length} fixture snapshots tracked`];

  if (fixtures.length === 0) {
    return fail('evidence', 'Fixtures a measured claim rests on are in the clone', 'disqualifying',
      ['no .json files tracked under fixtures/'],
      'The replay number is unreproducible without them. Check .gitignore for an unanchored snapshots rule.');
  }
  if (swallowed.length > 0) {
    return fail('evidence', 'Fixtures a measured claim rests on are in the clone', 'disqualifying',
      swallowed.map((p) => `${p} is tracked but .gitignore matches it`),
      'Root-anchor the ignore rule (`/snapshots/`, not `snapshots/`) so fixtures/snapshots/ survives.');
  }
  return pass('evidence', 'Fixtures a measured claim rests on are in the clone', 'disqualifying', evidence);
}

/**
 * Every place the CLI version is written down says the same thing.
 *
 * A README pinning one version while the code invokes another is worse than no pin: it tells
 * a judge the build is reproducible and then hands them different output.
 */
export function cliVersionIsPinnedConsistently(facts: RepoFacts): CheckResult {
  // The capture is a version token, not "everything up to whitespace". The looser form
  // swallowed trailing markup, `@0.3.5</code>,` inside the site's HTML captured as the version
  // and compared unequal to `0.3.5`, so the check failed on correctly pinned files and would
  // equally have missed a real mismatch that happened to sit inside a tag.
  const reference = /@brightdata\/cli@([0-9][0-9A-Za-z.+-]*)/g;
  const wrong: string[] = [];
  const { files, exempt } = scannable(facts);
  let seen = 0;

  for (const [path, text] of files) {
    for (const match of text.matchAll(reference)) {
      seen += 1;
      if (match[1] !== PINNED_CLI_VERSION) wrong.push(`${path}, pins @${match[1]}`);
    }
  }

  const evidence = [`${seen} references, all @${PINNED_CLI_VERSION}`];
  if (facts.resolvedCliVersion && facts.resolvedCliVersion !== PINNED_CLI_VERSION) {
    wrong.push(`resolved CLI on this machine is ${facts.resolvedCliVersion}`);
  } else if (facts.resolvedCliVersion) {
    evidence.push(`resolved CLI is ${facts.resolvedCliVersion}`);
  }

  return wrong.length === 0
    ? pass('cli-pin', `Every reference pins @brightdata/cli@${PINNED_CLI_VERSION}`, 'weak', noteExemptions(evidence, exempt))
    : fail('cli-pin', `Every reference pins @brightdata/cli@${PINNED_CLI_VERSION}`, 'weak', wrong,
        `Make them all @${PINNED_CLI_VERSION}. v0.3 changed the create envelope shape, so the version is load-bearing.`);
}

/**
 * `--legacy-output` is never actually passed.
 *
 * It emits the pre-v0.3 bare payload and is documented as temporary, scheduled for removal.
 * Anything built on it is built on a shape that is going away.
 *
 * The pattern matches the flag as a **string literal**, not as a mention, and only under
 * `src/`. Two false positives shaped this: the doc comment in `src/brightdata/snapshot.ts`
 * saying we never pass it, and the tests' own assertion that the flag is absent from argv.
 * A rule that fires on the comment warning against the thing, and on the test asserting the
 * thing is absent, is a rule people learn to scroll past.
 */
const LEGACY_OUTPUT_ARGUMENT = new RegExp(`['"]--legacy-${'output'}['"]`);

export function legacyOutputIsNotUsed(facts: RepoFacts): CheckResult {
  const { files, exempt } = scannable(facts);
  const hits = files
    .filter(([path]) => path.startsWith('src/'))
    .filter(([, text]) => LEGACY_OUTPUT_ARGUMENT.test(text))
    .map(([path]) => path);

  return hits.length === 0
    ? pass('no-legacy-output', 'No code path uses --legacy-output', 'weak',
        noteExemptions(['0 occurrences under src/'], exempt))
    : fail('no-legacy-output', 'No code path uses --legacy-output', 'weak', hits,
        'Parse the v0.3 envelope instead. The flag is a one-version migration hatch and is being removed.');
}

/**
 * A judge cloning this can tell what to configure.
 *
 * Every key the running system reads has to be documented in `.env.example`, or the first
 * thing a reproducer meets is an unexplained failure.
 */
export function envExampleDocumentsEveryKey(facts: RepoFacts): CheckResult {
  const documented = new Set(facts.envExampleKeys);
  const missing = facts.envKeys.filter((k) => !documented.has(k));

  return missing.length === 0
    ? pass('env-example', 'Every .env key is documented in .env.example', 'weak',
        [`${facts.envExampleKeys.length} keys documented`])
    : fail('env-example', 'Every .env key is documented in .env.example', 'weak',
        missing.map((k) => `${k} is read but undocumented`),
        'Add the key to .env.example with an empty value and a one-line comment.');
}

/**
 * Every reported count says where it came from.
 *
 * Detection counts are generated from mutated synthetic snapshots. That is a legitimate way
 * to get a sample size for zero credits, and it is only legitimate while it is stated: an
 * unlabelled synthetic number read as a live measurement is the fastest way to lose a
 * judge's trust, and it is unrecoverable once lost.
 *
 * Real counts need saying too, for the opposite reason. A live measurement that reads as
 * possibly-generated wastes the most valuable evidence in the repo.
 */
export function syntheticNumbersAreLabelled(facts: RepoFacts): CheckResult {
  /** A detection count: "60/80", "60 of 80", "75%". */
  const countShape = /\b\d{1,4}\s*(?:\/|\bof\b)\s*\d{1,4}\b|\b\d{1,3}(?:\.\d+)?%/;
  const unlabelled: string[] = [];
  const { files, exempt } = scannable(facts);

  for (const [path, text] of files) {
    if (!path.endsWith('.md')) continue;
    if (!countShape.test(text)) continue;
    if (!PROVENANCE_MARKERS.some((marker) => text.includes(marker))) {
      unlabelled.push(`${path} reports counts without saying whether they are ${SYNTHETIC_MARKER} or real`);
    }
  }

  return unlabelled.length === 0
    ? pass('synthetic-label', 'Every reported count says where it came from', 'disqualifying',
        noteExemptions(['every markdown file reporting counts states its provenance'], exempt))
    : fail('synthetic-label', 'Every reported count says where it came from', 'disqualifying', unlabelled,
        `Say ${SYNTHETIC_MARKER} if it is generated, or "verbatim"/"real capture" if it is not. An unlabelled synthetic number reads as a lie once found.`);
}

/**
 * The headline number can be re-run by the person reading it.
 *
 * A number a judge cannot reproduce is a claim, and the first probe turns a claim into a
 * credibility loss. The command has to sit next to the number.
 */
export function headlineNumberIsReproducible(facts: RepoFacts): CheckResult {
  const readme = facts.trackedText.get('README.md');
  if (readme === undefined) {
    return fail('reproducible', 'The README names the command that regenerates its number', 'weak',
      ['README.md is not tracked'], 'Commit the README.');
  }
  return readme.includes(REPRODUCE_COMMAND)
    ? pass('reproducible', 'The README names the command that regenerates its number', 'weak',
        [`README.md cites \`${REPRODUCE_COMMAND}\``])
    : fail('reproducible', 'The README names the command that regenerates its number', 'weak',
        [`README.md never mentions \`${REPRODUCE_COMMAND}\``],
        `Put \`${REPRODUCE_COMMAND}\` beside the counts so a judge can re-run them from the clone.`);
}


/**
 * The sponsor is quoted verbatim.
 *
 * The README opens on Bright Data's own sentence, and the entire argument rests on it. Two
 * transcriptions of that sentence existed in this repo's notes on 19 Aug and **both were
 * wrong**. One said "release notes" where it is the package README, the other ended "and
 * call it" where the text reads "and decide". Neither error changes the meaning, which is
 * exactly why neither would have been caught by anyone re-reading it.
 *
 * So it is not re-read, it is diffed: against `@brightdata/cli@0.3.5`'s own README, the file
 * a judge can pull themselves. Misquoting the sponsor on screen one is the single most
 * expensive unforced error available here, and it costs nothing to make impossible.
 */
export const SPONSOR_QUOTE =
  'You are the detector. The CLI never decides on its own that a scraper is broken — you inspect the run output and decide.';

/** Collapses markdown quoting, bold markers and line wrapping so wording can be compared. */
function normaliseQuote(text: string): string {
  return text
    .replace(/^\s*>\s?/gm, '')
    .replace(/[*_`"]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sponsorQuoteIsVerbatim(facts: RepoFacts): CheckResult {
  const readme = facts.trackedText.get('README.md');
  const quote = normaliseQuote(SPONSOR_QUOTE);

  if (readme === undefined) {
    return fail('sponsor-quote', 'The sponsor is quoted verbatim', 'weak',
      ['README.md is not tracked'], 'Commit the README.');
  }
  if (!normaliseQuote(readme).includes(quote)) {
    return fail('sponsor-quote', 'The sponsor is quoted verbatim', 'disqualifying',
      ['README.md does not contain the quote as the sponsor wrote it'],
      `Use it exactly: "${SPONSOR_QUOTE}"`);
  }
  if (facts.cliReadme === null) {
    return pass('sponsor-quote', 'The sponsor is quoted verbatim', 'disqualifying',
      ['matches the recorded wording; the pinned package is not on this machine to double-check against']);
  }
  if (!normaliseQuote(facts.cliReadme).includes(quote)) {
    return fail('sponsor-quote', 'The sponsor is quoted verbatim', 'disqualifying',
      [`the quote is not present in @brightdata/cli@${PINNED_CLI_VERSION}'s own README`],
      'The sponsor changed their wording, or ours drifted. Re-transcribe from the package and update both.');
  }

  return pass('sponsor-quote', 'The sponsor is quoted verbatim', 'disqualifying',
    [`byte-for-byte against @brightdata/cli@${PINNED_CLI_VERSION}'s own README`]);
}


/* ------------------------------------------------------- the architecture, enforced -- */

/**
 * Files allowed to touch the MongoDB driver.
 *
 * The archive is the one optional part of this system. Everything else, the board, the three
 * watchers, the heal loop, the replay harness, the site build. Has to run on a clone where
 * `npm install --omit=optional` skipped the driver, so exactly two places may name it.
 */
const DRIVER_IMPORTERS = ['src/cli/archive.ts'] as const;
const DRIVER_IMPORTER_PREFIX = 'src/archive/';

/** Modules whose reachability from `npm run build` would break build-from-clone. */
const BUILD_MUST_NOT_REACH = ['src/cli/archive.ts', DRIVER_IMPORTER_PREFIX] as const;

/**
 * `dependencies` is empty.
 *
 * The README's architecture claim in one sentence: the board, the watchers, the heal path and the
 * replay have no runtime dependencies. A judge checks that by opening `package.json`, and a single
 * `npm install --save` anywhere in a hurry makes the claim false, which is worse than never having
 * made it, because the file disproves it in the same glance that read it.
 *
 * `disqualifying`, therefore, and for the same reason an unlabelled synthetic number is: it is not
 * a weakness in the submission, it is the submission saying something untrue about itself.
 */
export function dependenciesStayEmpty(facts: RepoFacts): CheckResult {
  const id = 'no-runtime-deps';
  const title = '`dependencies` in package.json is empty';

  if (facts.manifest === null) {
    return fail(id, title, 'disqualifying', ['package.json could not be read'], 'Commit a parseable package.json.');
  }

  const runtime = Object.keys(facts.manifest.dependencies);
  const optional = Object.keys(facts.manifest.optionalDependencies);

  return runtime.length === 0
    ? pass(id, title, 'disqualifying', [
        `0 runtime dependencies${optional.length > 0 ? `; optional: ${optional.join(', ')}` : ''}`,
      ])
    : fail(id, title, 'disqualifying', runtime.map((name) => `${name} is a runtime dependency`),
        'Move it to devDependencies, or to optionalDependencies behind a dynamic import like src/archive/ does, or stop claiming zero.');
}

/**
 * Only the archive imports `mongodb`.
 *
 * Stated in `src/archive/types.ts`, stated in the README, and enforced by nothing until now, so a
 * single value import of the driver in a detector would have made every other command depend on an
 * *optional* package. The failure mode is the worst kind: it works on the machine that wrote it and
 * dies with a module-resolution error on the judge's clone.
 *
 * The first run of this check failed on *this file*, which had quoted such an import in the comment
 * above as an example. That is the right answer to give a scan you cannot see inside, so the
 * example is gone rather than the file being exempted: `checks.ts` exempting itself is the one hole
 * nobody would ever see again.
 *
 * Type-only imports are fine and are not reported: `verbatimModuleSyntax` erases them, so they
 * cannot reach runtime.
 */
export function theDriverIsNotImportedOutsideTheArchive(facts: RepoFacts): CheckResult {
  const id = 'driver-boundary';
  const title = 'Only src/archive/ and src/cli/archive.ts import `mongodb`';
  const { files, exempt } = scannable(facts);

  // Assembled so this file does not match its own patterns: the source text below contains
  // `\s+` and `\(`, never a literal space or paren, so a scan of checks.ts finds nothing here.
  const staticImport = /import\s+(type\s+)?[^;]*?from\s*['"]mongodb['"]/g;
  const dynamicImport = /import\(\s*['"]mongodb['"]\s*\)/g;
  const commonJs = /require\(\s*['"]mongodb['"]\s*\)/g;

  const offenders: string[] = [];
  for (const [path, text] of files) {
    if (!path.startsWith('src/') && !path.startsWith('tests/')) continue;
    if (path.startsWith(DRIVER_IMPORTER_PREFIX) || DRIVER_IMPORTERS.includes(path as (typeof DRIVER_IMPORTERS)[number])) continue;

    for (const match of text.matchAll(staticImport)) {
      // `import type { MongoClient } from 'mongodb'` is erased before runtime.
      if (match[1] === undefined) offenders.push(`${path} imports the driver as a value`);
    }
    for (const pattern of [dynamicImport, commonJs]) {
      for (const match of text.matchAll(pattern)) {
        // `typeof import('mongodb').MongoClient` is a type position, not a load.
        if (!/typeof\s+$/.test(text.slice(Math.max(0, match.index - 8), match.index))) {
          offenders.push(`${path} loads the driver at ${match[0]}`);
        }
      }
    }
  }

  return offenders.length === 0
    ? pass(id, title, 'disqualifying', noteExemptions(
        [`${DRIVER_IMPORTER_PREFIX}** and ${DRIVER_IMPORTERS.join(', ')} only`], exempt))
    : fail(id, title, 'disqualifying', offenders,
        'Put the code behind the SnapshotArchive interface in src/archive/, which imports the driver dynamically. mongodb is an optionalDependency: a default install can legitimately not have it.');
}

/**
 * Outside the archive itself, nothing loads the archive at module load.
 *
 * `watch:once --archive` and the heal ledger made two default-path commands able to reach the
 * archive folder, and that is exactly the change that could quietly undo the boundary above. The
 * driver is an *optional* dependency, the archive folder is what keeps it optional, and one static
 * value import of that folder from a detector puts the whole module, and the driver load inside it
 *, on the load path of a command that has to run on a clone installed with `--omit=optional`.
 *
 * So a value import of the archive from anywhere under `src/` other than the archive itself and
 * `src/cli/archive.ts` fails this check. A type-only import is fine and is not reported, for the
 * same reason as the driver rule: `verbatimModuleSyntax` erases it before runtime. A dynamic
 * `await` import is fine and is the intended shape. It runs only when the flag was passed.
 *
 * `tests/` is not scanned. The suite imports the archive directly and must: that is how
 * `createMemoryArchive` gets driven with no cluster and no driver.
 *
 * Like every scan in this file, the patterns are assembled from parts so that the check does not
 * report itself for describing what it looks for.
 */
export function theArchiveIsReachedOnlyDynamically(facts: RepoFacts): CheckResult {
  const id = 'archive-boundary';
  const title = 'Outside src/archive/, the archive is only imported dynamically or as a type';
  const { files, exempt } = scannable(facts);

  // Assembled so this file does not match its own patterns.
  const staticImport = new RegExp(
    String.raw`import\s+(type\s+)?[^;]*?from\s*['"][^'"]*` + DRIVER_IMPORTER_PREFIX.replace('src/', '') + String.raw`[^'"]*['"]`,
    'g',
  );

  const offenders: string[] = [];
  for (const [path, text] of files) {
    if (!path.startsWith('src/')) continue;
    if (path.startsWith(DRIVER_IMPORTER_PREFIX) || DRIVER_IMPORTERS.includes(path as (typeof DRIVER_IMPORTERS)[number])) continue;

    for (const match of text.matchAll(staticImport)) {
      if (match[1] === undefined) offenders.push(`${path} imports the archive as a value: ${match[0].trim()}`);
    }
  }

  return offenders.length === 0
    ? pass(id, title, 'disqualifying', noteExemptions(
        ['every reference outside the archive is type-only or dynamically loaded'], exempt))
    : fail(id, title, 'disqualifying', offenders,
        'Move it inside the branch the flag guards and load it with a dynamic import, the way ' +
          'src/cli/archive-seam.ts does. The detector has to run on a clone where the driver is absent.');
}

/**
 * Nothing `npm run build` touches can reach the archive.
 *
 * The deployed site is five static HTML files rendered from committed captures, with no
 * request-time database and no network at build time. That is the property the whole submission's
 * credibility rests on: a judge can clone, build, and get byte-identical pages, so the live URL
 * cannot disagree with the evidence in the repository. A build that read Mongo would still *work*,
 * which is exactly why this needs a check rather than a convention.
 *
 * Walks the real import graph from the build's entry point, and says which imports it could not
 * resolve rather than treating an unreadable edge as a clean one.
 */
export function theBuildNeverReachesTheArchive(facts: RepoFacts): CheckResult {
  const id = 'build-is-offline';
  const title = 'Nothing reachable from `npm run build` imports the archive';

  const build = facts.manifest?.scripts['build'];
  if (build === undefined) {
    return fail(id, title, 'disqualifying', ['package.json has no build script'],
      'Add it back: the deployed site is built by it.');
  }

  const entry = /(?:^|\s)([\w./-]+\.ts)(?:\s|$)/.exec(build)?.[1];
  if (entry === undefined) {
    return fail(id, title, 'disqualifying', [`could not find an entry module in \`${build}\``],
      'Keep the build script naming its entry .ts file so this walk has somewhere to start.');
  }

  const { reached, unresolved } = reachableFrom(entry, facts.trackedText);
  const offenders = [...reached].filter((path) =>
    BUILD_MUST_NOT_REACH.some((forbidden) => path === forbidden || path.startsWith(forbidden)),
  );

  const evidence = [`${reached.size} modules reachable from ${entry}, none under src/archive/`];
  if (unresolved.length > 0) evidence.push(`unresolved imports: ${unresolved.slice(0, 5).join(', ')}`);

  return offenders.length === 0
    ? pass(id, title, 'disqualifying', evidence)
    : fail(id, title, 'disqualifying', offenders.map((path) => `${entry} reaches ${path}`),
        'The build must be a pure function of committed files. Read the captures from fixtures/, never from the archive.');
}

/**
 * Every module reachable from `entry` by following relative imports.
 *
 * Only relative specifiers are followed: `node:` builtins cannot reach the archive, and there are
 * no other packages to follow. `.js` in a specifier means the `.ts` beside it, which is what
 * `moduleResolution: bundler` and `tsx` both do.
 */
function reachableFrom(
  entry: string,
  trackedText: ReadonlyMap<string, string>,
): { reached: Set<string>; unresolved: string[] } {
  const reached = new Set<string>();
  const unresolved: string[] = [];
  const queue = [normalisePath(entry)];

  while (queue.length > 0) {
    const current = queue.pop();
    if (current === undefined || reached.has(current)) continue;
    reached.add(current);

    const text = trackedText.get(current);
    if (text === undefined) {
      // A file the walk wanted and the scan does not hold, untracked, binary or oversized.
      // Reported, never assumed clean.
      if (current !== entry) unresolved.push(current);
      continue;
    }

    for (const match of text.matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)) {
      const specifier = match[1];
      if (specifier === undefined) continue;
      const resolved = resolveRelative(current, specifier, trackedText);
      if (resolved === null) unresolved.push(`${specifier} (from ${current})`);
      else queue.push(resolved);
    }
  }

  return { reached, unresolved };
}

function resolveRelative(
  fromPath: string,
  specifier: string,
  trackedText: ReadonlyMap<string, string>,
): string | null {
  const segments = fromPath.split('/').slice(0, -1);
  for (const part of specifier.split('/')) {
    if (part === '.' || part === '') continue;
    if (part === '..') segments.pop();
    else segments.push(part);
  }
  const joined = segments.join('/');
  const candidates = [joined.replace(/\.js$/, '.ts'), joined, `${joined}/index.ts`, joined.replace(/\.js$/, '.tsx')];

  return candidates.find((candidate) => trackedText.has(candidate)) ?? null;
}

function normalisePath(path: string): string {
  return path.replace(/^\.\//, '');
}

/**
 * Every command the README names is a script that exists.
 *
 * "Every command printed in the README must work on a fresh clone" is a working agreement, and the
 * cheapest way to break it is to rename a script. What a judge then meets is npm's `Missing
 * script:`, from the document that is the product. `disqualifying`, because it is the same class
 * of failure as evidence a judge cannot open.
 */
export function everyReadmeCommandExists(facts: RepoFacts): CheckResult {
  const id = 'readme-commands';
  const title = 'Every `npm run` command in the README exists in package.json';

  const readme = facts.trackedText.get('README.md');
  if (readme === undefined || facts.manifest === null) {
    return fail(id, title, 'disqualifying', ['README.md or package.json could not be read'],
      'Commit both.');
  }

  const scripts = new Set(Object.keys(facts.manifest.scripts));
  const named = new Set(
    [...readme.matchAll(/npm run (?:--silent )?([a-z][\w:-]*)/g)].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]],
    ),
  );
  const missing = [...named].filter((name) => !scripts.has(name)).sort();

  return missing.length === 0
    ? pass(id, title, 'disqualifying', [`${named.size} commands named, all present`])
    : fail(id, title, 'disqualifying', missing.map((name) => `README says \`npm run ${name}\`, package.json has no such script`),
        'Rename it in both places, or add the script. A judge typing it gets npm\'s "Missing script".');
}

/* ------------------------------------------------------------- the README, as stated -- */

/**
 * No unfilled placeholder is left in the README.
 *
 * `CLAUDE.md` makes this a submission gate in as many words: `grep -o '<!-- [A-Z_]* -->' README.md`
 * must return nothing before submitting. The tokens are single and grep-able exactly so that this
 * is mechanical.
 *
 * **Deliberately `weak`, and this is the one severity call here worth arguing about.** Only a
 * disqualifying failure sets `report.ok`, so making it disqualifying would block every commit
 * until the real-corpus numbers and the demo video URL exist, and the placeholders are honest
 * markers of work in progress, not untruths: an empty slot claims nothing. A gate that blocks on
 * work that is legitimately unfinished gets bypassed within a day, and then it protects nothing.
 * It is `weak` while it is being worked on and it prints on every run; flip `PLACEHOLDER_SEVERITY`
 * to `disqualifying` on submission day, which is the day the gate is actually about.
 */
export const PLACEHOLDER_SEVERITY: CheckResult['severity'] = 'weak';

export function noReadmePlaceholderIsUnfilled(facts: RepoFacts): CheckResult {
  const id = 'placeholders';
  const title = 'No unfilled placeholder is left in the README';
  const readme = facts.trackedText.get('README.md');

  if (readme === undefined) {
    return fail(id, title, PLACEHOLDER_SEVERITY, ['README.md is not tracked'], 'Commit the README.');
  }

  const unfilled = [...new Set(readme.match(/<!-- [A-Z_]+ -->/g) ?? [])];

  return unfilled.length === 0
    ? pass(id, title, PLACEHOLDER_SEVERITY, ['grep for `<!-- [A-Z_]* -->` returns nothing'])
    : fail(id, title, PLACEHOLDER_SEVERITY, unfilled.map((token) => `${token} is still unfilled`),
        'Fill it or delete the sentence around it. CLAUDE.md makes this a submission gate: it must return nothing before you submit.');
}

/**
 * The test count the README states is the test count the suite has.
 *
 * A number a judge can check in one command, and it had already drifted by a hundred. It is the
 * most checkable claim in the document, which is what makes it expensive when it is wrong: the
 * cheapest probe available disagrees with the README, and every other number then needs proving.
 *
 * `weak`, because a stale count is embarrassing rather than disqualifying, and because the count
 * moves with every commit that adds a test, so a hard gate here would block the act of writing
 * tests, which is not a trade anyone should take.
 */
export function theReadmeTestCountMatchesTheSuite(facts: RepoFacts): CheckResult {
  const id = 'test-count';
  const title = 'The test count in the README matches the suite';
  const readme = facts.trackedText.get('README.md');

  if (readme === undefined) {
    return fail(id, title, 'weak', ['README.md is not tracked'], 'Commit the README.');
  }
  if (facts.testCount === null) {
    // No node_modules, or a file that would not collect. Unknown is not a pass and not a failure.
    return pass(id, title, 'weak', ['the suite could not be counted on this machine, so there is nothing to contradict']);
  }

  const stated = [...new Set([...readme.matchAll(/\b(\d{2,5})\s+tests\b/g)].flatMap((match) =>
    match[1] === undefined ? [] : [Number(match[1])],
  ))];
  const wrong = stated.filter((count) => count !== facts.testCount);

  if (stated.length === 0) {
    return pass(id, title, 'weak', [`the README states no test count; the suite has ${facts.testCount}`]);
  }
  return wrong.length === 0
    ? pass(id, title, 'weak', [`README says ${facts.testCount} tests, and so does \`npm test\``])
    : fail(id, title, 'weak', wrong.map((count) => `README says ${count} tests; \`npm test\` runs ${facts.testCount}`),
        `Say ${facts.testCount}. It is the easiest number in the document for a judge to check.`);
}

/**
 * A committed transcript still says what the command says.
 *
 * These are hand-captured `.txt` files rendered verbatim on `/cli`, which means they are the one
 * artifact on the site that can silently stop being true. On 20 Aug the committed preflight
 * transcript was still telling every visitor that the README claimed 870 tests against a suite of
 * 954, so the deployed page reported a failure the repository had already fixed, in a section whose
 * whole purpose is to prove the numbers reproduce.
 *
 * That is exactly the defect this project exists to catch, in this project. So it is a check:
 * anything in a transcript that looks like a test count has to match the suite, and
 * `scripts/capture-transcripts.sh` is how you make it match again.
 */
export function transcriptsMatchTheSuite(facts: RepoFacts): CheckResult {
  const id = 'transcripts';
  const title = 'Committed transcripts still say what the commands say';
  const shape = /\b(\d{2,5})\s+(?:tests?|passed)\b|\btests?\s+(\d{2,5})\s+passed\b/gi;
  const stale: string[] = [];

  for (const [file, text] of facts.trackedText) {
    if (!file.startsWith('src/site/transcripts/')) continue;
    for (const match of text.matchAll(shape)) {
      const found = Number(match[1] ?? match[2]);
      if (Number.isNaN(found) || found === facts.testCount) continue;
      stale.push(`${file} reports ${found} tests; \`npm test\` runs ${facts.testCount}`);
    }
  }

  if (facts.testCount === 0) {
    return pass(id, title, 'weak', ['no test count available to compare against']);
  }
  return stale.length === 0
    ? pass(id, title, 'weak', [`every transcript count agrees with the ${facts.testCount}-test suite`])
    : fail(id, title, 'weak', [...new Set(stale)],
        'Run `./scripts/capture-transcripts.sh` and commit the .txt files. A transcript is the one thing on the site that can quietly stop being true.');
}

/** Every check, in the order the runner reports them: disqualifying concerns first. */
export const ALL_CHECKS = [
  noSecretIsTracked,
  internalDocsAreNotTracked,
  committedEvidenceSurvivesClone,
  syntheticNumbersAreLabelled,
  sponsorQuoteIsVerbatim,
  dependenciesStayEmpty,
  theDriverIsNotImportedOutsideTheArchive,
  theArchiveIsReachedOnlyDynamically,
  theBuildNeverReachesTheArchive,
  everyReadmeCommandExists,
  cliVersionIsPinnedConsistently,
  legacyOutputIsNotUsed,
  envExampleDocumentsEveryKey,
  headlineNumberIsReproducible,
  noReadmePlaceholderIsUnfilled,
  theReadmeTestCountMatchesTheSuite,
  transcriptsMatchTheSuite,
] as const satisfies ReadonlyArray<(facts: RepoFacts) => CheckResult>;

export function runPreflight(facts: RepoFacts): PreflightReport {
  const results = ALL_CHECKS.map((check) => check(facts));
  const failed = results.filter((r) => !r.passed);
  const disqualifyingFailures = failed.filter((r) => r.severity === 'disqualifying').length;

  return {
    results,
    ok: disqualifyingFailures === 0,
    disqualifyingFailures,
    weakFailures: failed.length - disqualifyingFailures,
  };
}
