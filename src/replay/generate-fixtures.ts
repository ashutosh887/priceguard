#!/usr/bin/env node
/**
 * `npm run fixtures:generate` — writes the committed synthetic corpus to disk.
 *
 * Two things this deliberately does NOT do:
 *
 * 1. It does not hand-write JSON. Snapshots go through `SnapshotStore.save`, so the fixtures
 *    are produced by the same code path that will store real captures — a fixture the reader
 *    cannot load is worse than no fixture.
 * 2. It does not let the data land without its disclaimer. The README that labels the corpus as
 *    invented is written by this script, next to the files, every single run. You cannot
 *    generate the numbers without generating the warning that they are not evidence.
 */

import { readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

import type { Retailer, Snapshot } from '../core/types.js';
import { SnapshotStore } from '../store/index.js';
import { SYNTHETIC_COLLECTOR_ID } from './corpus.js';
import { generateSyntheticCorpus, SYNTHETIC_NIGHTS, SYNTHETIC_SEED } from './synthetic.js';

const DEFAULT_ROOT = 'fixtures/snapshots';

const README = `# fixtures/snapshots — SYNTHETIC captures

**Everything in this directory is invented.**

The files under \`${SYNTHETIC_COLLECTOR_ID}/\` were produced by seeded code
(\`src/replay/synthetic.ts\`). No web page was ever loaded to create them, no retailer was
contacted, and no Bright Data credit was spent. The product names, prices, and URLs are made up;
the hostnames end in \`.example\` so they cannot resolve.

## Why they exist

The replay harness reads *stored rows*, so it can be exercised end to end without a live
scraper. Committing a synthetic corpus means anyone who clones this repository can run:

    npm run replay

and watch both watchers score every staged break, before any real capture exists. Regenerate
them at any time with:

    npm run fixtures:generate

The output is byte-identical on every machine — the generator is fully seeded — so
\`git diff\` after regenerating is a real check that the committed files match the code.

## What they are NOT

They are **not evidence**. Any catch rate or false-alarm rate computed from this corpus
describes invented data and says nothing about how the detector behaves on real retailer pages.
\`formatReport\` prints a banner to that effect over every table built on them, and that banner
must never be removed to make a screenshot look cleaner.

They are also **not a benchmark to tune against**. The corpus models ordinary variation on
purpose — nightly price movement, stock churn, discount campaigns starting and ending, the odd
unreadable product page — precisely so the non-breaking mutations are not landing on
impossibly clean data. Tuning thresholds until this corpus scores well would be fitting the
detector to a fixture.

## What replaces them

Real captures from Bright Data, stored under their own collector id. Once those exist, the
reported numbers come from them, and this directory is either deleted or kept only as a
runnable smoke test for a clean clone.
`;

interface Options {
  root: string;
  collector: string;
  seed: number;
  nights: number;
}

function parseOptions(argv: string[]): Options {
  const { values } = parseArgs({
    args: argv,
    options: {
      root: { type: 'string' },
      collector: { type: 'string' },
      seed: { type: 'string' },
      nights: { type: 'string' },
    },
    strict: true,
  });

  return {
    root: values.root ?? DEFAULT_ROOT,
    collector: values.collector ?? SYNTHETIC_COLLECTOR_ID,
    seed: Number(values.seed ?? SYNTHETIC_SEED),
    nights: Number(values.nights ?? SYNTHETIC_NIGHTS),
  };
}

/**
 * Regeneration replaces the corpus rather than merging into it, so shrinking `--nights` cannot
 * leave an orphaned capture behind to quietly skew the next baseline.
 */
async function clearExisting(dir: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  await Promise.all(
    names.filter((name) => name.endsWith('.json')).map((name) => unlink(path.join(dir, name))),
  );
}

function countByRetailer(snapshot: Snapshot): string {
  const counts = new Map<Retailer, number>();
  for (const row of snapshot.rows) counts.set(row.retailer, (counts.get(row.retailer) ?? 0) + 1);
  return [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([retailer, count]) => `${retailer} ${count}`)
    .join(', ');
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  const store = new SnapshotStore(options.root);

  await clearExisting(path.join(options.root, options.collector));

  const corpus = generateSyntheticCorpus({
    seed: options.seed,
    nights: options.nights,
    collectorId: options.collector,
  });
  for (const snapshot of corpus) await store.save(snapshot);

  await writeFile(path.join(options.root, 'README.md'), README, 'utf8');

  process.stdout.write(
    `Wrote ${corpus.length} SYNTHETIC captures to ${path.join(options.root, options.collector)}/ ` +
      `(seed ${options.seed})\n`,
  );
  for (const snapshot of corpus) {
    process.stdout.write(
      `  ${snapshot.capturedAt}  ${snapshot.snapshotId}  ${String(snapshot.rows.length).padStart(2)} rows  ` +
        `(${countByRetailer(snapshot)})\n`,
    );
  }
  process.stdout.write(
    '\nThese captures are INVENTED. They make the harness runnable; they are not evidence.\n' +
      `See ${path.join(options.root, 'README.md')}.\n`,
  );
}

main().catch((error: unknown) => {
  process.stderr.write(`fixtures:generate failed: ${(error as Error).message}\n`);
  process.exitCode = 1;
});
