/**
 * Collecting the facts the checks reason over.
 *
 * This is the only file in the module that touches git or the filesystem. Keeping the
 * impure half here and the rules in `checks.ts` is what makes a rule like "a live key is
 * inside a committed fixture" testable as a value rather than as a staged repository.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { PINNED_CLI_VERSION } from './checks.js';
import type { PackageManifest, RepoFacts } from './types.js';

/**
 * Skip anything larger than this rather than scanning it.
 *
 * The secret patterns are line-oriented and nothing legitimate in this repo is close to the
 * limit; a file that is means something has gone wrong upstream of the scan.
 */
const MAX_SCANNED_BYTES = 2_000_000;

const BINARY_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.mp4', '.mov', '.pdf', '.ico', '.woff', '.woff2']);

function git(repoRoot: string, args: string[]): string {
  return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

/** Parses `KEY=value` lines, keeping only the key. Values are never read into memory. */
function readEnvKeys(path: string): string[] {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return [];
  }
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((line) => line.split('=', 1)[0]?.trim() ?? '')
    .filter((key) => /^[A-Z][A-Z0-9_]*$/.test(key));
}

/**
 * Asks git which of `candidates` its ignore rules match.
 *
 * `--no-index` is the point: without it git skips paths that are already tracked, which
 * hides exactly the bug this is here to catch — a fixture that is tracked *today* but sits
 * under a pattern that will exclude it from the next clean clone.
 */
function ignoredAmong(repoRoot: string, candidates: string[]): Set<string> {
  if (candidates.length === 0) return new Set();
  try {
    const out = execFileSync('git', ['check-ignore', '--no-index', '--stdin'], {
      cwd: repoRoot,
      input: candidates.join('\n'),
      encoding: 'utf8',
    });
    return new Set(out.split('\n').map((l) => l.trim()).filter(Boolean));
  } catch (error) {
    // git check-ignore exits 1 when it matched nothing at all. That is a clean answer, not
    // a failure, and it is the common case once .gitignore is correct.
    const status = (error as { status?: number }).status;
    if (status === 1) return new Set();
    throw error;
  }
}

export function gatherRepoFacts(repoRoot: string): RepoFacts {
  const trackedFiles = git(repoRoot, ['ls-files'])
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const trackedText = new Map<string, string>();
  for (const relative of trackedFiles) {
    const dot = relative.lastIndexOf('.');
    if (dot !== -1 && BINARY_EXTENSIONS.has(relative.slice(dot).toLowerCase())) continue;

    const absolute = join(repoRoot, relative);
    try {
      if (statSync(absolute).size > MAX_SCANNED_BYTES) continue;
      trackedText.set(relative, readFileSync(absolute, 'utf8'));
    } catch {
      // Tracked but unreadable — a deleted-not-committed path, or a permissions problem.
      // Absence from the map means "not scanned", which the checks treat as unknown rather
      // than as clean.
    }
  }

  const fixtureJson = trackedFiles.filter((p) => p.startsWith('fixtures/') && p.endsWith('.json'));

  return {
    trackedFiles,
    trackedText,
    ignoredPaths: ignoredAmong(repoRoot, ['.env', ...fixtureJson]),
    envKeys: readEnvKeys(join(repoRoot, '.env')),
    envExampleKeys: readEnvKeys(join(repoRoot, '.env.example')),
    manifest: readManifest(repoRoot),
    testCount: countTests(repoRoot),
    resolvedCliVersion: resolveCliVersion(),
    cliReadme: readCliReadme(),
  };
}

/**
 * `package.json`, with the three fields the checks reason about defaulted to empty.
 *
 * Read from disk rather than from `trackedText`, because the claim being checked is about the file
 * `npm` will actually run, not about the file git happens to hold.
 */
function readManifest(repoRoot: string): PackageManifest | null {
  try {
    const parsed = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
      scripts?: Record<string, string>;
    };
    return {
      dependencies: parsed.dependencies ?? {},
      optionalDependencies: parsed.optionalDependencies ?? {},
      scripts: parsed.scripts ?? {},
    };
  } catch {
    return null;
  }
}

/**
 * How many test cases the suite contains, from vitest's own collector.
 *
 * `vitest list` rather than counting `it(` calls: four files build their cases from `.each`
 * tables, so the static count is fifty short and would have to be maintained by hand — a check
 * whose own number needs maintaining is a check nobody trusts.
 *
 * Runs the local binary, never `npx`, so this cannot reach the network. `null` on any failure:
 * no `node_modules` on a fresh clone, or a file that does not collect. The check treats unknown as
 * "nothing to contradict" rather than as a pass.
 */
function countTests(repoRoot: string): number | null {
  const vitest = join(repoRoot, 'node_modules', '.bin', 'vitest');
  try {
    const out = execFileSync(vitest, ['list', '--json'], {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const parsed: unknown = JSON.parse(out.slice(out.indexOf('[')));
    return Array.isArray(parsed) ? parsed.length : null;
  } catch {
    return null;
  }
}

/**
 * The `@brightdata/cli` version npx would actually run, read out of its cache.
 *
 * Returns `null` when the package has never been fetched on this machine — a fresh clone is
 * not a pin violation, so the check treats an unknown version as "nothing to contradict".
 */
function resolveCliVersion(): string | null {
  const home = process.env.HOME;
  if (!home) return null;

  const npxRoot = join(home, '.npm', '_npx');
  let entries: string[];
  try {
    entries = readdirSync(npxRoot);
  } catch {
    return null;
  }

  const versions = new Set<string>();
  for (const entry of entries) {
    try {
      const manifest = readFileSync(join(npxRoot, entry, 'node_modules', '@brightdata', 'cli', 'package.json'), 'utf8');
      const version = (JSON.parse(manifest) as { version?: string }).version;
      if (version) versions.add(version);
    } catch {
      // Not a @brightdata/cli cache entry.
    }
  }

  // More than one cached version is itself the drift the check is looking for; report the
  // one that is not the pin so the mismatch surfaces rather than being averaged away.
  if (versions.size === 0) return null;
  const list = [...versions];
  return list.find((v) => v !== PINNED_CLI_VERSION) ?? list[0] ?? null;
}

/** The pinned CLI package's own README, out of the npx cache. `null` if it is not here. */
function readCliReadme(): string | null {
  const home = process.env.HOME;
  if (!home) return null;

  const npxRoot = join(home, '.npm', '_npx');
  let entries: string[];
  try {
    entries = readdirSync(npxRoot);
  } catch {
    return null;
  }

  for (const entry of entries) {
    const base = join(npxRoot, entry, 'node_modules', '@brightdata', 'cli');
    try {
      const version = (JSON.parse(readFileSync(join(base, 'package.json'), 'utf8')) as { version?: string }).version;
      if (version !== PINNED_CLI_VERSION) continue;
      return readFileSync(join(base, 'README.md'), 'utf8');
    } catch {
      // Not the pinned version, or no README shipped with it.
    }
  }
  return null;
}
