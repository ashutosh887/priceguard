/**
 * `npm run archive` — move captures between the local store and the durable archive.
 *
 * Why this exists: Bright Data deletes batch results after 16 days, judging runs into September,
 * and the drift watcher's baseline is only as long as the history we still hold. The local
 * `SnapshotStore` answers platform retention. It does not answer a laptop dying, and it does not
 * let the baseline grow past what is committed to the repository.
 *
 * Spends no Bright Data credits — it moves bytes we already paid for. It does need `MONGODB_URI`,
 * and it refuses with a sentence rather than a stack trace when that is absent, because every
 * other command in this repo works without it.
 *
 * Structured for testing the way `heal.ts` is: `parseOptions` and `run` are exported and pure with
 * respect to the archive, which arrives as `deps.openArchive`. The suite drives the whole flag
 * surface against `createMemoryArchive` — no cluster, no credentials, and it passes with the
 * `mongodb` driver uninstalled, which is the invariant this command must never be the one to break.
 */

import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { ArchiveUnavailableError, describeConflict, digestOf, openMongoArchive } from '../archive/index.js';
import type { ArchiveConflict, SnapshotArchive } from '../archive/index.js';
import { loadEnvValue } from '../config/index.js';
import { SnapshotStore } from '../store/index.js';
import { repoRoot } from './paths.js';

/** Where real captures live once collectors exist. */
const LIVE_STORE = 'snapshots';
/** The committed synthetic corpus, so `--root` can be omitted on a fresh clone. */
const FIXTURE_STORE = 'fixtures/snapshots';

/** Captures one `--pull` will materialise unless told otherwise. */
export const DEFAULT_PULL_LIMIT = 200;

export const USAGE = `
  npm run archive -- [--push | --pull] [options]

  Moves captures between the local snapshot store and the MongoDB archive. No Bright Data
  credits are spent: these are bytes already captured.

  --push              local store -> archive (default). Idempotent; re-running inserts nothing.
  --pull              archive -> local store. Skips captures already on disk.
  --root <dir>        local store (default: snapshots, falling back to fixtures/snapshots)
  --collector <id>    limit to one collector; checked against the ids that exist
  --limit <n>         captures one --pull may read per collector (default ${DEFAULT_PULL_LIMIT}).
                      Every read is bounded: this store is meant to outgrow platform retention.
  --help

  Needs MONGODB_URI in .env. Every other command in this repo works without it.

  Exit codes: 0 moved something · 1 nothing to move · 2 bad input or no archive configured ·
  3 the archive and this machine disagree (same capture id, different bytes) or a write was refused
`;

export class UsageError extends Error {}

export interface Options {
  direction: 'push' | 'pull';
  root: string | undefined;
  collector: string | undefined;
  limit: number;
}

export function parseOptions(argv: string[]): Options | 'help' {
  // Checked before parsing, the way `run.ts` and `watch.ts` do it: `--help` is what you reach for
  // when you have just been told a flag is wrong, and a strict parser that refuses to print the
  // usage block until the rest of the line is valid is the least helpful moment to be strict.
  if (argv.includes('--help')) return 'help';

  let values: {
    push?: boolean;
    pull?: boolean;
    root?: string;
    collector?: string;
    limit?: string;
    help?: boolean;
  };

  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        push: { type: 'boolean' },
        pull: { type: 'boolean' },
        root: { type: 'string' },
        collector: { type: 'string' },
        limit: { type: 'string' },
        help: { type: 'boolean' },
      },
      strict: true,
    }));
  } catch (error) {
    // `parseArgs` throws on an unknown flag. Left unwrapped it reached the top-level catch and
    // exited 1 — "nothing to move" — for what is a typo, which the usage block calls a 2.
    throw new UsageError(`${error instanceof Error ? error.message : String(error)}\n  See --help.`);
  }

  if (values.help === true) return 'help';
  if (values.push === true && values.pull === true) {
    throw new UsageError('pick one of --push or --pull, not both.');
  }

  return {
    direction: values.pull === true ? 'pull' : 'push',
    root: values.root,
    collector: values.collector,
    limit: parseLimit(values.limit),
  };
}

function parseLimit(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_PULL_LIMIT;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new UsageError(`--limit takes a positive whole number, not ${JSON.stringify(raw)}.`);
  }
  return limit;
}

/**
 * The store this command reads or writes.
 *
 * The same rule as `watch.ts` and `heal.ts`, which is what the previous comment here claimed and
 * only half did: a `--root` is honoured exactly as given (so `--root /tmp/x` stays outside the
 * tree), and with no `--root` the live store is used when it has anything in it, falling back to
 * the committed fixtures. Resolving against the working directory *without* the fallback meant
 * `npm run archive -- --push` from a fresh clone reported "nothing to archive" while the corpus
 * every other command reads sat two directories away.
 */
export async function chooseStore(root: string, requested: string | undefined): Promise<string> {
  if (requested !== undefined && requested !== '') return path.resolve(requested);

  const live = path.join(root, LIVE_STORE);
  return (await collectorDirectories(live)).length > 0 ? live : path.join(root, FIXTURE_STORE);
}

/** Collector directories in a local store. */
export async function collectorDirectories(storeRoot: string): Promise<string[]> {
  try {
    const entries = await readdir(storeRoot, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    // Only "there is no such directory" is an answer. Swallowing everything hid a permissions
    // problem as an empty store, and reported "nothing to archive" for a store full of captures.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

export interface ArchiveDeps {
  /** Repository root. Defaults to git's answer, or the working directory. */
  root?: string;
  /** Reads configuration. Injected so the suite never needs a `.env`. */
  env?: (key: string) => string | null;
  /** Opens the archive. Injected so the suite never needs a cluster or the driver. */
  openArchive?: (uri: string, dbName: string) => Promise<SnapshotArchive>;
  out?: (text: string) => void;
  err?: (text: string) => void;
}

/**
 * The command, as a number.
 *
 * The two refusals — a typo in the flags, and no usable archive — are handled here rather than
 * thrown at the process, so the suite asserts the documented exit code by calling this. Anything
 * else propagates: an unexpected failure should not be quietly turned into a tidy code.
 */
export async function run(argv: string[], deps: ArchiveDeps = {}): Promise<number> {
  const err = deps.err ?? ((text: string) => void process.stderr.write(text));
  try {
    return await execute(argv, deps);
  } catch (error) {
    if (error instanceof UsageError || error instanceof ArchiveUnavailableError) {
      err(`\n  ${error.message}\n\n`);
      return 2;
    }
    throw error;
  }
}

async function execute(argv: string[], deps: ArchiveDeps): Promise<number> {
  const out = deps.out ?? ((text: string) => void process.stdout.write(text));
  const err = deps.err ?? ((text: string) => void process.stderr.write(text));

  const parsed = parseOptions(argv);
  if (parsed === 'help') {
    out(`${USAGE}\n`);
    return 0;
  }

  const root = deps.root ?? repoRoot();
  const env = deps.env ?? ((key: string) => loadEnvValue(key, root));

  const uri = env('MONGODB_URI');
  if (uri === null) {
    err(
      '\n  no MONGODB_URI in .env, so there is no archive to talk to. This command is optional —\n' +
        '  the board, the watchers and the replay all work without it.\n\n',
    );
    return 2;
  }
  const dbName = env('MONGODB_DB') ?? 'priceguard';

  const storeRoot = await chooseStore(root, parsed.root);
  const store = new SnapshotStore(storeRoot);
  const openArchive = deps.openArchive ?? openMongoArchive;
  const archive = await openArchive(uri, dbName);

  try {
    return parsed.direction === 'push'
      ? await push(parsed, { archive, store, storeRoot, out, err })
      : await pull(parsed, { archive, store, storeRoot, out, err });
  } finally {
    // Always, on every path: the driver keeps a socket pool open and the process does not exit
    // while it is up.
    await archive.close();
  }
}

interface Context {
  archive: SnapshotArchive;
  store: SnapshotStore;
  storeRoot: string;
  out: (text: string) => void;
  err: (text: string) => void;
}

async function push(options: Options, context: Context): Promise<number> {
  const { archive, store, storeRoot, out, err } = context;
  const available = await collectorDirectories(storeRoot);

  if (options.collector !== undefined && !available.includes(options.collector)) {
    // Previously reported "0 new" for a collector that does not exist, which reads as "already
    // archived" — the most reassuring possible answer to a typo.
    err(
      `\n  no collector ${options.collector} under ${storeRoot}/.\n` +
        `  ${available.length === 0 ? 'That store is empty.' : `Found: ${available.join(', ')}`}\n\n`,
    );
    return 2;
  }

  const collectorIds = options.collector !== undefined ? [options.collector] : available;
  if (collectorIds.length === 0) {
    err(`\n  nothing under ${storeRoot}/ to archive.\n\n`);
    return 1;
  }

  let inserted = 0;
  let skipped = 0;
  const conflicts: ArchiveConflict[] = [];
  const failures: string[] = [];

  for (const collectorId of collectorIds) {
    const snapshots = await store.list(collectorId);
    const result = await archive.push(snapshots);
    inserted += result.inserted;
    skipped += result.skipped;
    conflicts.push(...result.conflicts);
    failures.push(...result.failures);
    out(
      `  ${collectorId.padEnd(24)} ${String(result.inserted).padStart(3)} new, ${result.skipped} already held` +
        `${result.conflicts.length > 0 ? `, ${result.conflicts.length} in conflict` : ''}` +
        `${result.failures.length > 0 ? `, ${result.failures.length} refused` : ''}\n`,
    );
  }

  out(`\n  archived ${inserted} new capture(s); ${skipped} were already there.\n`);
  reportTrouble({ conflicts, failures, err, side: 'the archive' });
  out('\n');

  if (conflicts.length > 0 || failures.length > 0) return 3;
  return inserted === 0 ? 1 : 0;
}

async function pull(options: Options, context: Context): Promise<number> {
  const { archive, store, storeRoot, out, err } = context;
  const available = await archive.collectorIds();

  if (options.collector !== undefined && !available.includes(options.collector)) {
    err(
      `\n  the archive holds nothing for ${options.collector}.\n` +
        `  ${available.length === 0 ? 'It is empty — run `npm run archive -- --push` first.' : `Found: ${available.join(', ')}`}\n\n`,
    );
    return 2;
  }

  const collectorIds = options.collector !== undefined ? [options.collector] : available;
  if (collectorIds.length === 0) {
    err('\n  the archive is empty. Run `npm run archive -- --push` first.\n\n');
    return 1;
  }

  let written = 0;
  const conflicts: ArchiveConflict[] = [];

  for (const collectorId of collectorIds) {
    const held = await archive.count(collectorId);
    // Bounded, and bounded to the *newest* captures: a store designed to outlive platform
    // retention will eventually hold more history for one collector than fits in memory with its
    // rows attached.
    const snapshots = await archive.recent(collectorId, options.limit);

    for (const snapshot of snapshots) {
      const existing = await store.load(snapshot.collectorId, snapshot.snapshotId);
      if (existing !== null) {
        // The same compare-and-report the archive does, on the disk side. `SnapshotStore.save`
        // keys on `snapshotId` and deletes a same-id file whose `capturedAt` changed, so an
        // overwrite here would silently replace committed evidence — and a pull can land inside
        // `fixtures/`, which is what the deployed site is built from.
        const heldDigest = digestOf(existing);
        const arriving = digestOf(snapshot);
        if (heldDigest !== arriving) {
          conflicts.push({
            collectorId: snapshot.collectorId,
            snapshotId: snapshot.snapshotId,
            held: heldDigest,
            arriving,
          });
        }
        continue;
      }
      await store.save(snapshot);
      written += 1;
    }

    out(
      `  ${collectorId.padEnd(24)} ${String(snapshots.length).padStart(3)} read of ${held} held\n`,
    );
  }

  out(`\n  wrote ${written} capture(s) into ${storeRoot}/.\n`);
  reportTrouble({ conflicts, failures: [], err, side: 'this machine' });
  out('\n');

  if (conflicts.length > 0) return 3;
  // Symmetry with --push, which the usage block always claimed and only push implemented: a pull
  // that moved nothing is "nothing to move", not success.
  return written === 0 ? 1 : 0;
}

function reportTrouble(options: {
  conflicts: readonly ArchiveConflict[];
  failures: readonly string[];
  err: (text: string) => void;
  side: string;
}): void {
  const { conflicts, failures, err, side } = options;
  if (conflicts.length > 0) {
    err(`\n  ${conflicts.length} capture id(s) hold different bytes on ${side}:\n`);
    for (const conflict of conflicts) err(`    ${describeConflict(conflict)}\n`);
    err(
      '  A snapshot is immutable evidence. Either the capture pipeline rewrote history, or two\n' +
        '  machines are writing the same --label. Nothing was overwritten.\n',
    );
  }
  if (failures.length > 0) {
    err(`\n  ${failures.length} write(s) refused:\n`);
    for (const failure of failures) err(`    ${failure}\n`);
  }
}

// Run only when invoked as a command, so the suite can drive `run` directly against an in-memory
// archive instead of spawning a process that would need a cluster.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      process.stderr.write(
        `\n  archive failed: ${error instanceof Error ? error.message : String(error)}\n\n`,
      );
      process.exitCode = 1;
    });
}
