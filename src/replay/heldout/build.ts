#!/usr/bin/env node
/**
 * Builds the held-out corpus: archived Croma pages -> marker counts -> pseudo-runs on disk.
 *
 * Run once, output committed. It is here rather than in a scratch directory so that the corpus
 * is *re-derivable* — the sampling rule, the fetch, the extraction and the labelling are all in
 * the repository, and re-running this over a warm cache must reproduce the committed files byte
 * for byte.
 *
 *   npm run heldout:build -- --cache <dir>          # fetch what is missing, then build
 *   npm run heldout:build -- --cache <dir> --offline # build from the cache only
 *
 * Costs zero Bright Data credits: the only network calls are to the Internet Archive, and the
 * CDX inventories are committed so nothing here touches the CDX API, which is brutally
 * rate-limited.
 */

import { gunzipSync } from 'node:zlib';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import path from 'node:path';

import type { ProductRow, Snapshot } from '../../core/types.js';
import { SnapshotStore } from '../../store/snapshot-store.js';
import { extractWithOldTemplate, skuFromUrl } from './extract.js';
import { classifyBucket, countMarkers, expectBreak } from './markers.js';
import type { BucketClassification, PageMarkers } from './markers.js';
import {
  bucketCapturedAt,
  bucketSnapshotId,
  CANDIDATES_PER_MONTH,
  CENSUS_MONTHS,
  CENSUS_PER_MONTH,
  HELDOUT_COLLECTOR_ID,
  HELDOUT_ROOT,
  INVENTORIES,
  NEW_MONTHS,
  OLD_MONTHS,
  ROWS_PER_BUCKET,
} from './plan.js';

/** One line of a committed CDX inventory: `[timestamp, original url]`. */
type InventoryEntry = [string, string];

const INVENTORY_DIR = path.join(HELDOUT_ROOT, 'inventory');
const MARKERS_FILE = path.join(HELDOUT_ROOT, 'markers.json');

interface BucketRecord {
  snapshotId: string;
  month: string;
  capturedAt: string;
  /** Real Wayback timestamps this bucket spans — the irregularity, stated as data. */
  firstCapture: string;
  lastCapture: string;
  classification: BucketClassification;
  /** Re-derived from `pages` on every read. Stored only so the file is readable on its own. */
  expectBreak: boolean;
  pages: PageMarkers[];
}

export interface MarkersFile {
  collectorId: string;
  generatedAt: string;
  note: string;
  scored: BucketRecord[];
  /** Months sampled to locate the boundary. Never scored, committed as evidence. */
  census: Array<{ month: string; classification: BucketClassification; pages: PageMarkers[] }>;
}

async function loadInventory(root: string, file: string): Promise<InventoryEntry[]> {
  const raw = await readFile(path.join(root, INVENTORY_DIR, file), 'utf8');
  return JSON.parse(raw) as InventoryEntry[];
}

/** The month's candidates: every capture in it, sorted, truncated. Deterministic. */
function candidatesFor(inventory: readonly InventoryEntry[], month: string, limit: number): InventoryEntry[] {
  return inventory
    .filter(([timestamp]) => timestamp.slice(0, 6) === month)
    .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))
    .slice(0, limit);
}

/**
 * One archived page, from the cache or from the Internet Archive.
 *
 * The `id_` form returns the **original** bytes, and Croma served them gzipped while Wayback
 * drops the `Content-Encoding` header — so the gzip magic number is what decides, never the
 * header. Trusting the header is how an earlier attempt at this concluded, wrongly, that the
 * archived pages were empty.
 */
async function loadPage(
  cacheDir: string,
  timestamp: string,
  url: string,
  offline: boolean,
): Promise<string | null> {
  const cachePath = path.join(cacheDir, `${timestamp}.html`);
  try {
    return await readFile(cachePath, 'utf8');
  } catch {
    if (offline) return null;
  }

  const archived = `http://web.archive.org/web/${timestamp}id_/${url}`;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      const response = await fetch(archived, { headers: { 'user-agent': 'priceguard-heldout' } });
      if (!response.ok) return null;
      let bytes = Buffer.from(await response.arrayBuffer());
      if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
      const html = bytes.toString('utf8');
      await mkdir(cacheDir, { recursive: true });
      await writeFile(cachePath, html, 'utf8');
      return html;
    } catch {
      // `Connection refused` and read timeouts both show up against web.archive.org and both
      // clear on retry; a page that is genuinely missing returns a 404 above instead.
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  return null;
}

interface BuiltBucket {
  record: BucketRecord;
  rows: ProductRow[];
}

async function buildBucket(
  cacheRoot: string,
  month: string,
  candidates: readonly InventoryEntry[],
  size: number,
  offline: boolean,
): Promise<BuiltBucket | { month: string; reason: string }> {
  const cacheDir = path.join(cacheRoot, month);
  const pages: PageMarkers[] = [];
  const rows: ProductRow[] = [];
  const seenSkus = new Set<string>();

  for (const [timestamp, url] of candidates) {
    if (rows.length >= size) break;
    const sku = skuFromUrl(url);
    if (sku === null || seenSkus.has(sku)) continue;

    const html = await loadPage(cacheDir, timestamp, url, offline);
    if (html === null || html.length === 0) continue;

    seenSkus.add(sku);
    pages.push(countMarkers(html, { timestamp, url }));
    rows.push(extractWithOldTemplate(html, url, sku));
  }

  if (rows.length < size) {
    return { month, reason: `only ${rows.length} of ${size} pages could be fetched` };
  }

  const timestamps = pages.map((page) => page.timestamp).sort();
  const classification = classifyBucket(pages);
  return {
    rows,
    record: {
      snapshotId: bucketSnapshotId(month),
      month,
      capturedAt: bucketCapturedAt(month),
      firstCapture: timestamps[0] ?? '',
      lastCapture: timestamps[timestamps.length - 1] ?? '',
      classification,
      expectBreak: expectBreak(classification.template),
      pages,
    },
  };
}

const USAGE = `npm run heldout:build — re-derive the held-out corpus from the Internet Archive

  Reads the committed CDX inventories under fixtures/heldout/inventory/, takes the first 30
  captures of each planned month in sorted order, fetches them from web.archive.org, keeps the
  first 18 that retrieve with a distinct product id, and writes one pseudo-run per month plus
  markers.json. A month that cannot reach 18 is dropped and printed.

  Costs zero Bright Data credits — the only network calls are to the Internet Archive, and the
  inventories are committed so nothing here touches the rate-limited CDX API. Fetches are
  sequential; be a polite client and leave them that way.

Options
  --cache <dir>   page cache, fetched once and reused (default .wayback-cache)
  --root <dir>    repository root to read inventories from and write the corpus into
  --offline       build from the cache only, fetch nothing
  --help          print this and exit

  The raw HTML is deliberately not committed. Each page's sha256 goes into markers.json beside
  its marker counts instead, so a verifier can refetch one page and check it.
`;

const NOTE =
  'Marker counts over archived Croma HTML. The label is derived from these counts by ' +
  'classifyBucket/expectBreak in src/replay/heldout/markers.ts and is re-derived on every read; ' +
  'the stored `expectBreak` is a readability copy and is asserted against the derivation. ' +
  'Each page carries the sha256 of exactly the bytes its counts were taken over — gunzip if the ' +
  'gzip magic number is present, then UTF-8 — so refetching one page from the Internet Archive ' +
  'proves the counts came from that page rather than from an edit. The raw HTML is not committed.';

async function main(): Promise<number> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      cache: { type: 'string' },
      root: { type: 'string' },
      offline: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  });
  if (values.help === true) {
    process.stdout.write(USAGE);
    return 0;
  }

  const repoRoot = values.root ?? process.cwd();
  const cacheRoot = values.cache ?? path.join(repoRoot, '.wayback-cache');
  const offline = values.offline === true;

  const inventories = {
    old: await loadInventory(repoRoot, INVENTORIES.old),
    new: await loadInventory(repoRoot, INVENTORIES.new),
  };

  const store = new SnapshotStore(path.join(repoRoot, HELDOUT_ROOT));
  const scored: BucketRecord[] = [];
  const skipped: Array<{ month: string; reason: string }> = [];

  for (const [era, months] of [['old', OLD_MONTHS], ['new', NEW_MONTHS]] as const) {
    const inventory = era === 'old' ? inventories.old : inventories.new;
    for (const month of months) {
      const built = await buildBucket(
        cacheRoot,
        month,
        candidatesFor(inventory, month, CANDIDATES_PER_MONTH),
        ROWS_PER_BUCKET,
        offline,
      );
      if ('reason' in built) {
        skipped.push(built);
        process.stderr.write(`skip ${month}: ${built.reason}\n`);
        continue;
      }

      // A `mixed` bucket is a month whose pages disagree about which template they are on. The
      // migration ran for years, so this is a real finding rather than a data error — and a
      // bucket with no unambiguous label must not be scored.
      if (built.record.classification.template === 'mixed') {
        skipped.push({ month, reason: `mixed templates (${JSON.stringify(built.record.classification)})` });
        process.stderr.write(`skip ${month}: mixed templates\n`);
        continue;
      }

      const snapshot: Snapshot = {
        snapshotId: built.record.snapshotId,
        collectorId: HELDOUT_COLLECTOR_ID,
        capturedAt: built.record.capturedAt,
        status: 'ready',
        rows: built.rows,
        // Nothing ran on Bright Data, so there are no billed page loads to report. Inventing a
        // number here would be the one dishonest field in the file.
        job: { pageLoads: null, errorCode: null, errorMessage: null },
        // `provenance` is ABSENT on purpose: it is the marker for a capture we manufactured, and
        // it is what bars a snapshot from every baseline. These pages are not ours.
      };
      await store.save(snapshot);
      scored.push(built.record);
      process.stdout.write(
        `${built.record.snapshotId}  ${built.record.classification.template.padEnd(14)}` +
          `expectBreak=${String(built.record.expectBreak).padEnd(5)} rows=${built.rows.length}\n`,
      );
    }
  }

  const census: MarkersFile['census'] = [];
  for (const month of CENSUS_MONTHS) {
    const pages: PageMarkers[] = [];
    const cacheDir = path.join(cacheRoot, month);
    for (const [timestamp, url] of candidatesFor(inventories.old, month, CENSUS_PER_MONTH)) {
      const html = await loadPage(cacheDir, timestamp, url, offline);
      if (html === null || html.length === 0) continue;
      pages.push(countMarkers(html, { timestamp, url }));
    }
    if (pages.length === 0) continue;
    census.push({ month, classification: classifyBucket(pages), pages });
  }

  const markers: MarkersFile = {
    collectorId: HELDOUT_COLLECTOR_ID,
    generatedAt: new Date().toISOString(),
    note: NOTE,
    scored,
    census,
  };
  await writeFile(path.join(repoRoot, MARKERS_FILE), `${JSON.stringify(markers, null, 1)}\n`, 'utf8');

  process.stdout.write(
    `\n${scored.length} buckets written, ${skipped.length} skipped, ` +
      `${census.length} census months, markers -> ${MARKERS_FILE}\n`,
  );
  return scored.length === 0 ? 1 : 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`heldout:build failed: ${(error as Error).message}\n`);
    process.exitCode = 2;
  });
