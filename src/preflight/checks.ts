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

  for (const [path, text] of facts.trackedText) {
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
    ? pass('secrets', 'No credential is tracked by git', 'disqualifying', ['scanned ' + facts.trackedText.size + ' tracked text files'])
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
  const reference = /@brightdata\/cli@([0-9][^\s`'"]*)/g;
  const wrong: string[] = [];
  let seen = 0;

  for (const [path, text] of facts.trackedText) {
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
    ? pass('cli-pin', `Every reference pins @brightdata/cli@${PINNED_CLI_VERSION}`, 'weak', evidence)
    : fail('cli-pin', `Every reference pins @brightdata/cli@${PINNED_CLI_VERSION}`, 'weak', wrong,
        `Make them all @${PINNED_CLI_VERSION}. v0.3 changed the create envelope shape, so the version is load-bearing.`);
}

/**
 * `--legacy-output` is never actually passed.
 *
 * It emits the pre-v0.3 bare payload and is documented as temporary, scheduled for removal.
 * Anything built on it is built on a shape that is going away.
 *
 * The pattern matches the flag as a **string literal**, not as a mention. The first version
 * of this check matched any occurrence and immediately flagged the doc comment in
 * `src/brightdata/snapshot.ts` that says we never pass it — a rule that fires on the comment
 * warning against the thing is a rule people learn to ignore.
 */
const LEGACY_OUTPUT_ARGUMENT = /['"]--legacy-output['"]/;

export function legacyOutputIsNotUsed(facts: RepoFacts): CheckResult {
  const hits = [...facts.trackedText]
    .filter(([path]) => path.startsWith('src/') || path.startsWith('tests/'))
    .filter(([, text]) => LEGACY_OUTPUT_ARGUMENT.test(text))
    .map(([path]) => path);

  return hits.length === 0
    ? pass('no-legacy-output', 'No code path uses --legacy-output', 'weak', ['0 occurrences in src/ and tests/'])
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
 * Numbers produced by the synthetic corpus are labelled as such, everywhere they appear.
 *
 * The detection counts are currently generated from mutated synthetic snapshots. That is a
 * legitimate way to get a sample size for zero credits, and it is only legitimate while it
 * is stated. An unlabelled synthetic number read as a live measurement is the single
 * fastest way to lose a judge's trust, and it is unrecoverable once lost.
 */
export function syntheticNumbersAreLabelled(facts: RepoFacts): CheckResult {
  /** A detection count: "60/80", "60 of 80", "75%". */
  const countShape = /\b\d{1,4}\s*(?:\/|\bof\b)\s*\d{1,4}\b|\b\d{1,3}(?:\.\d+)?%/;
  const unlabelled: string[] = [];

  for (const [path, text] of facts.trackedText) {
    if (!path.endsWith('.md')) continue;
    if (!countShape.test(text)) continue;
    if (!text.includes(SYNTHETIC_MARKER)) unlabelled.push(`${path} reports counts with no ${SYNTHETIC_MARKER} label`);
  }

  return unlabelled.length === 0
    ? pass('synthetic-label', 'Synthetic numbers carry the SYNTHETIC label', 'disqualifying', ['every markdown file reporting counts is labelled'])
    : fail('synthetic-label', 'Synthetic numbers carry the SYNTHETIC label', 'disqualifying', unlabelled,
        'Label them, or replace them with real captures. An unlabelled synthetic number reads as a lie once found.');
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

/** Every check, in the order the runner reports them: disqualifying concerns first. */
export const ALL_CHECKS = [
  noSecretIsTracked,
  internalDocsAreNotTracked,
  committedEvidenceSurvivesClone,
  syntheticNumbersAreLabelled,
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
