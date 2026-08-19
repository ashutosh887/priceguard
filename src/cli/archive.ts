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
 */

import { parseArgs } from 'node:util';

import { ArchiveUnavailableError, openMongoArchive } from '../archive/index.js';
import { loadEnvValue } from '../config/index.js';
import { SnapshotStore } from '../store/index.js';
import { repoRoot } from './paths.js';

const USAGE = `
  npm run archive -- [--push | --pull] [options]

  Moves captures between the local snapshot store and the MongoDB archive. No Bright Data
  credits are spent: these are bytes already captured.

  --push              local store -> archive (default). Idempotent; re-running inserts nothing.
  --pull              archive -> local store. Skips captures already on disk.
  --root <dir>        local store (default: snapshots)
  --collector <id>    limit to one collector
  --help

  Needs MONGODB_URI in .env. Every other command in this repo works without it.

  Exit codes: 0 done · 1 nothing to move · 2 bad input or no archive configured
`;

class UsageError extends Error {}

interface Options {
  direction: 'push' | 'pull';
  root: string;
  collector: string | undefined;
}

function parseOptions(argv: string[]): Options | 'help' {
  const { values } = parseArgs({
    args: argv,
    options: {
      push: { type: 'boolean' },
      pull: { type: 'boolean' },
      root: { type: 'string' },
      collector: { type: 'string' },
      help: { type: 'boolean' },
    },
    strict: true,
  });

  if (values.help === true) return 'help';
  if (values.push === true && values.pull === true) {
    throw new UsageError('pick one of --push or --pull, not both.');
  }

  return {
    direction: values.pull === true ? 'pull' : 'push',
    root: values.root ?? 'snapshots',
    collector: values.collector,
  };
}

async function main(): Promise<number> {
  const parsed = parseOptions(process.argv.slice(2));
  if (parsed === 'help') {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  const root = repoRoot();
  const uri = loadEnvValue('MONGODB_URI', root);
  if (uri === null) {
    process.stderr.write(
      '\n  no MONGODB_URI in .env, so there is no archive to talk to. This command is optional —\n' +
        '  the board, the watchers and the replay all work without it.\n\n',
    );
    return 2;
  }
  const dbName = loadEnvValue('MONGODB_DB', root) ?? 'priceguard';

  // Used as given, matching `board.ts` and `watch.ts`: a relative root resolves against the
  // working directory and an absolute one is honoured. Joining it to the repo root instead put
  // a `--root /tmp/...` pull silently outside the tree it named.
  const store = new SnapshotStore(parsed.root);
  const archive = await openMongoArchive(uri, dbName);

  try {
    if (parsed.direction === 'push') {
      const collectorIds = parsed.collector !== undefined ? [parsed.collector] : await localCollectorIds(parsed.root);
      if (collectorIds.length === 0) {
        process.stderr.write(`\n  nothing under ${parsed.root}/ to archive.\n\n`);
        return 1;
      }

      let inserted = 0;
      let skipped = 0;
      for (const collectorId of collectorIds) {
        const snapshots = await store.list(collectorId);
        const result = await archive.push(snapshots);
        inserted += result.inserted;
        skipped += result.skipped;
        process.stdout.write(
          `  ${collectorId.padEnd(24)} ${String(result.inserted).padStart(3)} new, ${result.skipped} already held\n`,
        );
      }
      process.stdout.write(`\n  archived ${inserted} new capture(s); ${skipped} were already there.\n\n`);
      return inserted === 0 && skipped === 0 ? 1 : 0;
    }

    const collectorIds = parsed.collector !== undefined ? [parsed.collector] : await archive.collectorIds();
    if (collectorIds.length === 0) {
      process.stderr.write('\n  the archive is empty. Run `npm run archive -- --push` first.\n\n');
      return 1;
    }

    let written = 0;
    for (const collectorId of collectorIds) {
      const snapshots = await archive.pull(collectorId);
      for (const snapshot of snapshots) {
        // The store writes atomically and one file per capture, so re-writing an identical
        // capture is harmless — but counting what actually landed keeps the report honest.
        const existing = await store.load(snapshot.collectorId, snapshot.snapshotId);
        if (existing !== null) continue;
        await store.save(snapshot);
        written += 1;
      }
      process.stdout.write(`  ${collectorId.padEnd(24)} ${snapshots.length} in archive\n`);
    }
    process.stdout.write(`\n  wrote ${written} capture(s) into ${parsed.root}/.\n\n`);
    return 0;
  } finally {
    await archive.close();
  }
}

/** Collector directories in the local store. */
async function localCollectorIds(storeRoot: string): Promise<string[]> {
  const { readdir } = await import('node:fs/promises');
  try {
    const entries = await readdir(storeRoot, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch {
    return [];
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    if (error instanceof UsageError || error instanceof ArchiveUnavailableError) {
      process.stderr.write(`\n  ${error.message}\n\n`);
      process.exitCode = 2;
      return;
    }
    process.stderr.write(`\n  archive failed: ${error instanceof Error ? error.message : String(error)}\n\n`);
    process.exitCode = 1;
  });
