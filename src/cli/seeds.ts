/**
 * `npm run seeds` — harvest file in, committed collector input out.
 *
 * Reads `docs/data/skus.json` (internal, gitignored) and writes `seeds/*.txt` (committed,
 * one URL per line, the format `scraper run --input-file` reads). Prints what one run of
 * every collector will cost in page loads *before* anything is spent.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  costOfOneRun,
  joinTableFromHarvest,
  parseHarvest,
  renderSeedFile,
  splitIntoSeedFiles,
  validateHarvest,
} from '../seeds/index.js';
import { repoRoot } from './paths.js';

const HARVEST = 'docs/data/skus.json';
const JOIN_TABLE = 'seeds/skus.json';

const USAGE = `
Usage: npm run seeds

  Reads ${HARVEST} (internal, gitignored) and rewrites the committed seed files
  plus ${JOIN_TABLE}. Takes no options, touches no network, spends nothing.

  --help

Exit codes: 0 ok · 1 the harvest file is missing or unreadable.
`.trim();

function main(): void {
  if (process.argv.includes('--help')) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }

  const root = repoRoot();

  let skus;
  try {
    skus = parseHarvest(JSON.parse(readFileSync(join(root, HARVEST), 'utf8')));
  } catch (error) {
    console.error(`\ncannot read ${HARVEST}: ${(error as Error).message}\n`);
    process.exit(1);
  }

  const problems = validateHarvest(skus);
  for (const problem of problems) console.warn(`  warn  ${problem}`);

  const seeds = splitIntoSeedFiles(skus);
  for (const seed of seeds) {
    const path = join(root, seed.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, renderSeedFile(seed));
  }

  // The cross-retailer join, committed beside the seeds. Without it the board cannot put one
  // laptop's three prices on one line — see src/seeds/join.ts.
  const joinPath = join(root, JOIN_TABLE);
  writeFileSync(joinPath, `${JSON.stringify(joinTableFromHarvest(skus), null, 2)}\n`);

  const cost = costOfOneRun(seeds);
  console.log(`\n${skus.length} SKUs → ${seeds.length} seed files\n`);
  for (const seed of seeds) console.log(`  ${seed.path.padEnd(30)} ${String(seed.urls.length).padStart(3)} URLs`);
  console.log(`  ${JOIN_TABLE.padEnd(30)} the cross-retailer SKU join`);
  console.log(`\n  one run of every collector costs ${cost.pageLoads} page loads (1 credit each).`);
  console.log(`  the run/heal/verify loop bills three times over, so budget ~${cost.pageLoads * 3} for one full repair.\n`);
}

main();
