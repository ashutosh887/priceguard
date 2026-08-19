/**
 * The shape of a precaution.
 *
 * Every rule in `checks.ts` is a pure function from a repository snapshot to one of these.
 * Nothing in this module touches the filesystem or shells out; the runner in
 * `src/cli/preflight.ts` gathers the facts once and hands them in, the same way
 * `src/brightdata/` injects its child-process boundary so tests stay hermetic.
 */

/**
 * How badly a failed check hurts.
 *
 * `disqualifying` is reserved for the three things that end the submission rather than
 * weaken it: a leaked credential, a rules violation, or evidence a judge cannot open.
 * Everything else is `weak` — worth fixing, never worth blocking a commit over.
 */
export type Severity = 'disqualifying' | 'weak';

export interface CheckResult {
  /** Stable id, safe to grep for in CI output. */
  id: string;
  /** One line, written for someone reading a failing run at 02:00 on submission day. */
  title: string;
  severity: Severity;
  passed: boolean;
  /**
   * What was actually observed. Never a restatement of the title — a failing check has to
   * hand over the evidence, because the next thing anyone does is ask "says who?".
   */
  evidence: string[];
  /** What to do about it, when it fails. Empty on a pass. */
  remedy?: string;
}

/**
 * Everything the checks are allowed to know about the repository.
 *
 * Gathered once by the runner. Keeping it a plain value is what makes the interesting
 * failures — a secret in a tracked file, a fixture swallowed by `.gitignore` — testable
 * without staging a real git repository per case.
 */
export interface RepoFacts {
  /** Output of `git ls-files`: every path git would hand a judge on clone. */
  trackedFiles: string[];
  /**
   * Contents of tracked text files, keyed by path. Binary and oversized files are omitted
   * by the runner rather than read, so absence here means "not scanned", not "empty".
   */
  trackedText: Map<string, string>;
  /** Paths `.gitignore` currently excludes, of those the runner asked about. */
  ignoredPaths: Set<string>;
  /** Keys present in `.env`, values deliberately never read. */
  envKeys: string[];
  /** Keys documented in the committed `.env.example`. */
  envExampleKeys: string[];
  /**
   * `package.json`, parsed, or `null` when it could not be read.
   *
   * Carried because two of this repo's load-bearing claims are statements about this one file:
   * `dependencies` is empty, and every command the README names exists as a script. Both were
   * prose until now, and both had already drifted.
   */
  manifest: PackageManifest | null;
  /**
   * Test cases the suite actually contains, from `vitest list`, or `null` when it could not be
   * counted (no `node_modules`, or a file that fails to collect).
   *
   * Counted rather than guessed: `.each` tables mean the number of `it(` calls in the files is
   * not the number of tests, and the README quotes the number in two places.
   */
  testCount: number | null;
  /** Version of `@brightdata/cli` actually resolved on this machine, if it could be read. */
  resolvedCliVersion: string | null;
  /**
   * The pinned CLI package's own `README.md`, when it is on this machine.
   *
   * Carried so the sponsor's words can be checked against the sponsor's file rather than
   * against a transcription of it. `null` on a fresh clone, which the check treats as
   * "nothing to compare", never as a pass.
   */
  cliReadme: string | null;
}

/** The fields of `package.json` any check reasons about. */
export interface PackageManifest {
  dependencies: Record<string, string>;
  optionalDependencies: Record<string, string>;
  scripts: Record<string, string>;
}

export interface PreflightReport {
  results: CheckResult[];
  /** True when nothing `disqualifying` failed. Weak failures do not sink a run. */
  ok: boolean;
  disqualifyingFailures: number;
  weakFailures: number;
}
