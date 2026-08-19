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
 * 2. **Pure.** Facts come in as a `RepoFacts` value. That is what lets the nastiest cases —
 *    a live key inside a committed fixture, a fixture matched by a `.gitignore` pattern — be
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
 * `examples/README.md` reported row counts from live collectors — the check failed it for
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
const SECRET_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'bright data api token (uuid-shaped)', pattern: /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i },
  { label: 'long opaque hex token', pattern: /\b[0-9a-f]{40,}\b/i },
  { label: 'assigned api key', pattern: /BRIGHTDATA_API_KEY\s*[=:]\s*["']?[^\s"'<]{8,}/i },
  { label: 'bearer header', pattern: /Authorization\s*:\s*Bearer\s+[A-Za-z0-9._-]{16,}/i },
];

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
// Assembled from parts rather than written as one literal, so that this file — which has to
// name the marker in order to define it — does not thereby exempt itself from every scan it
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
 * verifies that `.env` itself is ignored rather than merely absent from the tracked list —
 * a file can be untracked today and staged tomorrow by a careless `git add -A`.
 */
export function noSecretIsTracked(facts: RepoFacts): CheckResult {
  const hits: string[] = [];
  const { files, exempt } = scannable(facts);

  for (const [path, text] of files) {
    if (SECRET_SCAN_EXEMPT.has(path)) continue;
    for (const { label, pattern } of SECRET_PATTERNS) {
      const match = pattern.exec(text);
      if (match) {
        const line = text.slice(0, match.index).split('\n').length;
        hits.push(`${path}:${line} — ${label}`);
      }
    }
  }

  if (!facts.ignoredPaths.has('.env')) {
    hits.push('.env is not matched by .gitignore — one `git add -A` away from being published');
  }

  return hits.length === 0
    ? pass('secrets', 'No credential is tracked by git', 'disqualifying',
        noteExemptions([`scanned ${files.length} tracked text files`], exempt))
    : fail('secrets', 'No credential is tracked by git', 'disqualifying', hits,
        'Remove the value, rotate the key at brightdata.com, and rewrite the commit that introduced it — deleting it in a later commit leaves it in history.');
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
  // swallowed trailing markup — `@0.3.5</code>,` inside the site's HTML captured as the version
  // and compared unequal to `0.3.5`, so the check failed on correctly pinned files and would
  // equally have missed a real mismatch that happened to sit inside a tag.
  const reference = /@brightdata\/cli@([0-9][0-9A-Za-z.+-]*)/g;
  const wrong: string[] = [];
  const { files, exempt } = scannable(facts);
  let seen = 0;

  for (const [path, text] of files) {
    for (const match of text.matchAll(reference)) {
      seen += 1;
      if (match[1] !== PINNED_CLI_VERSION) wrong.push(`${path} — pins @${match[1]}`);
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
 * Real counts need saying too, for the opposite reason — a live measurement that reads as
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
 * wrong** — one said "release notes" where it is the package README, the other ended "and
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

/** Every check, in the order the runner reports them: disqualifying concerns first. */
export const ALL_CHECKS = [
  noSecretIsTracked,
  internalDocsAreNotTracked,
  committedEvidenceSurvivesClone,
  syntheticNumbersAreLabelled,
  sponsorQuoteIsVerbatim,
  cliVersionIsPinnedConsistently,
  legacyOutputIsNotUsed,
  envExampleDocumentsEveryKey,
  headlineNumberIsReproducible,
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
