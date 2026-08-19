/**
 * The one answer to "where is this repo?", for every command under `src/cli`.
 *
 * Each CLI here reads committed files — `seeds/`, `fixtures/snapshots/`, `collectors.json` —
 * by absolute path, so all of them need a root before they can do anything. Six of them used
 * to ask git for it directly and inherited git's failure mode with it: `rev-parse` exits
 * non-zero outside a work tree and `execFileSync` turns that into an uncaught exception, so a
 * `git archive` ZIP or a Docker `COPY` of this tree met its reader with a raw Node stack trace
 * instead of the board. Nothing about the repo is actually missing in those copies except
 * `.git`, and none of these commands need `.git` — so treating its absence as fatal was never
 * defensible, least of all on the submission's primary anchor (`watch.ts`).
 *
 * git is still asked first, because it is the only source that stays correct when the command
 * is invoked from a subdirectory. `process.cwd()` is the fallback, with the caveat stated
 * rather than hidden: in a copy with no `.git`, run from somewhere other than the root, the
 * paths built on this will not resolve — and the command then fails on the file it wanted, by
 * name, which is a better error than git's.
 */

import { execFileSync } from 'node:child_process';

/** Absolute path to the repository root: git's answer when there is one, `cwd` when there isn't. */
export function repoRoot(): string {
  try {
    // stderr is silenced deliberately. `execFileSync` forwards a child's stderr to ours by
    // default, so without this a perfectly recoverable miss prints "fatal: not a git
    // repository" above output that is about to be entirely fine.
    const root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (root.length > 0) return root;
  } catch {
    // Not a work tree, or git is not on PATH. Both mean the same thing here.
  }
  return process.cwd();
}
