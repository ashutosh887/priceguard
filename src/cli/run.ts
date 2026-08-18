/**
 * `npm run capture` — run all three collectors and store what comes back.
 *
 * One credit per page load, 59 of them, so this is the expensive command and it says so
 * before it does anything. Everything downstream — the baseline, the watchers, the board,
 * the replay corpus — reads the snapshots this writes, and never Bright Data's history API:
 * they delete batch results after 16 days and this is judged in September.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { BrightDataCli } from '../brightdata/index.js';
import { SnapshotStore } from '../store/index.js';
import type { Retailer, Snapshot } from '../core/types.js';

const LIVE_STORE = 'snapshots';
const DIM = '[2m';
const BOLD = '[1m';
const RED = '[31m';
const GREEN = '[32m';
const RESET = '[0m';

interface CollectorRecord {
  collectorId: string;
  name: string;
  seedFile: string;
}

function repoRoot(): string {
  return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
}

function readCollectors(root: string): Array<{ retailer: Retailer; record: CollectorRecord }> {
  const doc = JSON.parse(readFileSync(join(root, 'collectors.json'), 'utf8')) as {
    collectors: Record<string, CollectorRecord>;
  };
  return Object.entries(doc.collectors).map(([retailer, record]) => ({
    retailer: retailer as Retailer,
    record,
  }));
}

function countUrls(root: string, seedFile: string): number {
  return readFileSync(join(root, seedFile), 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0 && !line.startsWith('#')).length;
}

/**
 * A one-line reading of what came back, printed per collector.
 *
 * Deliberately more than "N rows": a run that returns the right number of rows with every
 * price null is the exact failure this project exists to catch, and it should be visible
 * here without waiting for the watcher.
 */
function summarise(snapshot: Snapshot): string {
  const rows = snapshot.rows.length;
  const priced = snapshot.rows.filter((row) => row.price !== null).length;
  const colour = rows === 0 || priced === 0 ? RED : priced < rows ? '[33m' : GREEN;

  return `${colour}${rows} rows, ${priced} with a price${RESET}${DIM} · status ${snapshot.status}${RESET}`;
}

async function main(): Promise<void> {
  const root = repoRoot();
  const go = process.argv.includes('--go');
  const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
  const label = process.argv.includes('--label') ? process.argv[process.argv.indexOf('--label') + 1] : null;

  const targets = readCollectors(root).filter(({ retailer }) => only === null || retailer === only);
  if (targets.length === 0) {
    console.error(`\nno collector matches --only ${only}. Known: ${readCollectors(root).map((t) => t.retailer).join(', ')}\n`);
    process.exit(1);
  }

  const pageLoads = targets.reduce((sum, t) => sum + countUrls(root, t.record.seedFile), 0);

  console.log(`\n${BOLD}capture${RESET} ${DIM}— ${targets.length} collector(s), ${pageLoads} page loads, 1 credit each${RESET}\n`);
  for (const { retailer, record } of targets) {
    console.log(`  ${retailer.padEnd(18)} ${record.collectorId}  ${DIM}${countUrls(root, record.seedFile)} URLs${RESET}`);
  }

  if (!go) {
    console.log(`\n  dry run. Re-run with --go to spend ${pageLoads} credits.\n`);
    return;
  }

  const cli = new BrightDataCli({});
  const store = new SnapshotStore(join(root, LIVE_STORE));
  console.log('');

  // Sequential, not parallel. Three batches of ~20 URLs is well inside the concurrency
  // ceiling, but a partial failure is far easier to reason about when only one collector
  // was in flight — and nothing here is latency-sensitive.
  for (const { retailer, record } of targets) {
    process.stdout.write(`  ${retailer.padEnd(18)} running… `);
    try {
      const { value: snapshot, envelopePath } = await cli.scraperRun({
        collectorId: record.collectorId,
        inputFile: record.seedFile,
        timeoutSeconds: 3600,
        ...(label === null ? {} : { snapshotId: `${label}-${retailer}` }),
      });

      const path = await store.save(snapshot);
      console.log(`${summarise(snapshot)}`);
      console.log(`  ${' '.repeat(18)} ${DIM}${path}${RESET}`);
      console.log(`  ${' '.repeat(18)} ${DIM}envelope ${envelopePath}${RESET}`);
    } catch (error) {
      console.log(`${RED}failed${RESET}`);
      console.error(`  ${' '.repeat(18)} ${(error as Error).message}`);
    }
  }

  console.log(`\n  done. ${BOLD}npm run watch:once${RESET} to read it, ${BOLD}npm run board${RESET} to look at it.\n`);
}

void main();
