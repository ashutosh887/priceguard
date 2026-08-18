/**
 * `npm run import` — rebuild snapshots from envelopes already on disk.
 *
 * Every `bdata` invocation writes its raw envelope to `docs/runs/` before a byte of it is
 * parsed. This is the command that makes that rule worth something: when the parser is
 * wrong — and on the first live capture it was, the URL turned out to be nested under
 * `input` and all 59 rows failed — the fix costs a re-parse instead of another 59 credits.
 *
 * It spends nothing and can be run as often as you like.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';

import { parseSnapshotEnvelope, retailerFromUrl } from '../brightdata/index.js';
import { applySkuJoin, parseJoinTable } from '../seeds/index.js';
import { SnapshotStore } from '../store/index.js';
import type { Retailer } from '../core/types.js';

const RUNS_DIR = 'docs/runs';
const LIVE_STORE = 'snapshots';
const JOIN_TABLE = 'seeds/skus.json';

const DIM = '\u001b[2m';
const BOLD = '\u001b[1m';
const RED = '\u001b[31m';
const RESET = '\u001b[0m';

function repoRoot(): string {
  return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
}

function collectorIdByRetailer(root: string): Record<string, string> {
  const doc = JSON.parse(readFileSync(join(root, 'collectors.json'), 'utf8')) as {
    collectors: Record<string, { collectorId: string }>;
  };
  return Object.fromEntries(Object.entries(doc.collectors).map(([r, c]) => [r, c.collectorId]));
}

/**
 * Which collector produced an envelope.
 *
 * The filename does not say — `scraper run -o` writes a bare row array with no collector id
 * in it — so it is read off the first row's URL instead. That is reliable precisely because
 * one collector only ever runs one retailer's seed file.
 */
function retailerOf(rows: unknown[]): Retailer | null {
  for (const row of rows) {
    const record = row as { url?: unknown; input?: { url?: unknown } };
    const url = typeof record.url === 'string' ? record.url : record.input?.url;
    if (typeof url !== 'string') continue;
    try {
      return retailerFromUrl(url);
    } catch {
      return null;
    }
  }
  return null;
}

/** `2026-08-18T18-58-49-643Z` back to an ISO instant. */
function capturedAtFrom(fileName: string): string {
  const stamp = fileName.replace(/^scraper-run-/, '').replace(/\.json$/, '');
  const iso = stamp.replace(
    /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/,
    '$1T$2:$3:$4.$5Z',
  );
  return Number.isNaN(Date.parse(iso)) ? new Date().toISOString() : iso;
}

async function main(): Promise<void> {
  const root = repoRoot();
  const ids = collectorIdByRetailer(root);
  const store = new SnapshotStore(join(root, LIVE_STORE));
  const joinTable = parseJoinTable(JSON.parse(readFileSync(join(root, JOIN_TABLE), 'utf8')));

  const files = readdirSync(join(root, RUNS_DIR))
    .filter((f) => f.startsWith('scraper-run-') && f.endsWith('.json'))
    .sort();

  console.log(`\n${BOLD}import${RESET} ${DIM}— ${files.length} run envelope(s) from ${RUNS_DIR}, no credits spent${RESET}\n`);

  for (const file of files) {
    const raw = JSON.parse(readFileSync(join(root, RUNS_DIR, file), 'utf8')) as unknown;
    const rows = Array.isArray(raw) ? raw : [];
    const retailer = retailerOf(rows);

    if (retailer === null || ids[retailer] === undefined) {
      console.log(`  ${RED}skip${RESET} ${file} ${DIM}— no recognisable retailer in its rows${RESET}`);
      continue;
    }

    const parsed = parseSnapshotEnvelope(raw, {
      snapshotId: basename(file, '.json').replace('scraper-run-', 'run-'),
      collectorId: ids[retailer],
      capturedAt: capturedAtFrom(file),
    });

    // The cross-retailer key is ours, not the platform's — see src/seeds/join.ts. Applied
    // here so everything downstream (baseline, watchers, board) speaks one SKU vocabulary.
    const { snapshot, unmatched } = applySkuJoin(parsed, joinTable);

    const path = await store.save(snapshot);
    const priced = snapshot.rows.filter((r) => r.price !== null).length;
    console.log(`  ${retailer.padEnd(18)} ${String(snapshot.rows.length).padStart(3)} rows, ${priced} priced ${DIM}→ ${path}${RESET}`);
    if (unmatched.length > 0) {
      console.log(`  ${' '.repeat(18)} ${RED}${unmatched.length} URL(s) not in ${JOIN_TABLE}${RESET}${DIM} — they stay as their own board rows${RESET}`);
      for (const url of unmatched.slice(0, 3)) console.log(`  ${' '.repeat(20)} ${DIM}${url}${RESET}`);
    }
  }

  console.log(`\n  ${BOLD}npm run watch:once${RESET} to read them.\n`);
}

void main();
