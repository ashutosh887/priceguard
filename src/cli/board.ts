#!/usr/bin/env node
/**
 * `npm run board` — F1, served on localhost.
 *
 * Reads captures out of the local snapshot store, projects one morning's grid, and serves it
 * as a single self-contained page. No network, no credits, no build step: the store is a
 * directory of JSON and the board is a pure function of it.
 *
 * The data source is a parameter throughout — `--root`, `--collector`, `--own-prices`. The
 * committed synthetic corpus is only the default because it is the only corpus that exists
 * yet; pointing the same command at a real collector needs no code change and turns the
 * synthetic banner off by itself.
 */

import { parseArgs } from 'node:util';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

import {
  BoardError,
  DEFAULT_FRESH_WITHIN_HOURS,
  DEFAULT_HISTORY_DEPTH,
  loadOwnPriceBook,
  projectBoard,
  renderBoard,
  startBoardServer,
  syntheticOwnPriceBook,
} from '../board/index.js';
import type { OwnPriceBook, OwnPriceSource } from '../board/index.js';
import { compileStylesheet } from '../site/index.js';
import type { Snapshot } from '../core/types.js';
import { isSyntheticCollectorId } from '../replay/index.js';
import { SnapshotStore } from '../store/index.js';
import { repoRoot } from './paths.js';

const DEFAULT_ROOT = 'fixtures/snapshots';
const DEFAULT_PORT = 4173;
const DEFAULT_HOST = '127.0.0.1';

/** Banner box, sized to sit inside an 80-column terminal like the replay harness's. */
const BANNER_WIDTH = 76;
const BANNER_TEXT_WIDTH = BANNER_WIDTH - 8;

/**
 * 03:10 UTC is 08:40 in Delhi — twenty minutes before the 09:00 pricing call, which is the
 * moment this board is built for. The synthetic corpus was generated with fixed capture times
 * and will not age, so a demo run pins its clock to the morning after the last invented
 * capture. Real captures use the real clock, because a real board that lies about the time is
 * the failure this product is about.
 */
const DEMO_HOUR_UTC = 3;
const DEMO_MINUTE_UTC = 10;

const USAGE = `
Usage: npm run board -- [options]

  --root <dir>          snapshot store root (default: ${DEFAULT_ROOT})
  --collector <id>      collector to show (default: BRIGHTDATA_COLLECTOR_ID,
                        or the only collector in the store)
  --own-prices <file>   your own prices as JSON, { "LAP-011": 84990 } or
                        { "LAP-011": { "price": 84990, "currency": "INR" } }
  --as-of <iso>         the moment the board describes (default: now; for a synthetic
                        collector, the morning after its last capture)
  --fresh-hours <n>     how long a capture keeps its cells fresh (default: ${DEFAULT_FRESH_WITHIN_HOURS})
  --history <n>         captures to search back through for a last-confirmed price
                        (default: ${DEFAULT_HISTORY_DEPTH})
  --port <n>            (default: ${DEFAULT_PORT})
  --host <addr>         (default: ${DEFAULT_HOST})
  --html                print the page to stdout and exit
  --json                print the view model to stdout and exit
  --help

Exit codes: 0 ok · 2 bad input.
`.trim();

class UsageError extends Error {}

interface Options {
  root: string;
  collector: string | undefined;
  ownPrices: string | undefined;
  asOf: Date | undefined;
  freshHours: number;
  history: number;
  port: number;
  host: string;
  html: boolean;
  json: boolean;
}

function parseOptions(argv: string[]): Options | 'help' {
  const { values } = parseArgs({
    args: argv,
    options: {
      root: { type: 'string' },
      collector: { type: 'string' },
      'own-prices': { type: 'string' },
      'as-of': { type: 'string' },
      'fresh-hours': { type: 'string' },
      history: { type: 'string' },
      port: { type: 'string' },
      host: { type: 'string' },
      html: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  });

  if (values.help === true) return 'help';

  return {
    root: values.root ?? DEFAULT_ROOT,
    collector: values.collector ?? process.env['BRIGHTDATA_COLLECTOR_ID'] ?? undefined,
    ownPrices: values['own-prices'],
    asOf: instant('--as-of', values['as-of']),
    freshHours: numeric('--fresh-hours', values['fresh-hours'], DEFAULT_FRESH_WITHIN_HOURS),
    history: numeric('--history', values.history, DEFAULT_HISTORY_DEPTH),
    port: numeric('--port', values.port, DEFAULT_PORT),
    host: values.host ?? DEFAULT_HOST,
    html: values.html === true,
    json: values.json === true,
  };
}

function numeric(flag: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) throw new UsageError(`${flag} expects a number, got "${raw}"`);
  return parsed;
}

function instant(flag: string, raw: string | undefined): Date | undefined {
  if (raw === undefined) return undefined;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) throw new UsageError(`${flag} expects an ISO timestamp, got "${raw}"`);
  return parsed;
}

/**
 * Which collectors feed the board.
 *
 * The store is `<root>/<collectorId>/*.json`, and there is **one collector per retailer** —
 * `scraper create` takes a single URL and builds a template from that one page, so three
 * retailers means three collectors. The board is a comparison across retailers, so by
 * default it reads all of them and merges. `--collector` narrows it to one, which is what
 * you want while checking a single retailer after a heal.
 *
 * Merging is safe because the projection buckets rows by `(sku, retailer)` and never looks
 * at which collector a row arrived in — the retailer is derived from the row's own URL.
 */
async function resolveCollectorIds(root: string, requested: string | undefined): Promise<string[]> {
  if (requested !== undefined && requested !== '') return [requested];

  let entries: string[];
  try {
    entries = (await readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    throw new UsageError(`No snapshot store at ${path.resolve(root)}. Pass --root.`);
  }

  if (entries.length === 0) throw new UsageError(`No collectors found under ${path.resolve(root)}.`);
  return entries;
}

/** The morning after a capture, at 08:40 IST. Rolls to the next day if the capture is later. */
function morningAfter(capturedAt: string): Date {
  const captured = new Date(capturedAt);
  const morning = new Date(
    Date.UTC(
      captured.getUTCFullYear(),
      captured.getUTCMonth(),
      captured.getUTCDate(),
      DEMO_HOUR_UTC,
      DEMO_MINUTE_UTC,
    ),
  );
  if (morning.getTime() < captured.getTime()) morning.setUTCDate(morning.getUTCDate() + 1);
  return morning;
}

interface Source {
  collectorIds: string[];
  snapshots: Snapshot[];
  ownPrices: OwnPriceBook;
  ownPriceSource: OwnPriceSource;
  asOf: Date;
}

/**
 * Everything the projection needs, resolved once at startup so a bad flag fails before the
 * server binds — and re-read per request so the board picks up new captures.
 */
async function readSource(options: Options, collectorIds: string[]): Promise<Source> {
  const store = new SnapshotStore(options.root);
  const perCollector = await Promise.all(collectorIds.map((id) => store.list(id)));
  const snapshots = perCollector
    .flat()
    .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));

  const latest = snapshots[snapshots.length - 1];
  if (latest === undefined) {
    throw new UsageError(`No captures for ${collectorIds.join(', ')} under ${options.root}.`);
  }

  // Synthetic only if *every* collector on the board is synthetic. A single real capture
  // mixed in means the banner would be lying about the rest.
  const synthetic = collectorIds.every((id) => isSyntheticCollectorId(id));

  let ownPrices: OwnPriceBook = new Map();
  let ownPriceSource: OwnPriceSource = 'none';
  if (options.ownPrices !== undefined) {
    ownPrices = await loadOwnPriceBook(options.ownPrices);
    ownPriceSource = 'file';
  } else if (synthetic) {
    // Guarded inside `syntheticOwnPriceBook`: it refuses any collector holding real captures.
    ownPrices = syntheticOwnPriceBook(snapshots);
    ownPriceSource = 'synthetic';
  }

  return {
    collectorIds,
    snapshots,
    ownPrices,
    ownPriceSource,
    asOf: options.asOf ?? (synthetic ? morningAfter(latest.capturedAt) : new Date()),
  };
}

/**
 * Short SKU names from the committed join table.
 *
 * Absent is not an error: the file lives beside the seeds and a store assembled by hand may not
 * have one, in which case the grid falls back to the extracted title exactly as before.
 */
async function readDisplayNames(root: string): Promise<Map<string, string>> {
  const { readFile } = await import('node:fs/promises');
  const names = new Map<string, string>();
  let raw: string;
  try {
    raw = await readFile(path.join(root, 'seeds', 'skus.json'), 'utf8');
  } catch {
    return names;
  }
  const table = JSON.parse(raw) as Record<string, { skuId?: unknown; displayName?: unknown }>;
  for (const entry of Object.values(table)) {
    if (typeof entry?.skuId === 'string' && typeof entry?.displayName === 'string') {
      names.set(entry.skuId, entry.displayName);
    }
  }
  return names;
}

async function buildView(options: Options, collectorIds: string[]) {
  const source = await readSource(options, collectorIds);
  return projectBoard({
    displayNames: await readDisplayNames(repoRoot()),
    snapshots: source.snapshots,
    asOf: source.asOf,
    ownPrices: source.ownPrices,
    ownPriceSource: source.ownPriceSource,
    freshWithinHours: options.freshHours,
    historyDepth: options.history,
  });
}

async function main(): Promise<number> {
  const parsed = parseOptions(process.argv.slice(2));
  if (parsed === 'help') {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  const collectorIds = await resolveCollectorIds(parsed.root, parsed.collector);
  const view = await buildView(parsed, collectorIds);

  if (parsed.json) {
    process.stdout.write(`${JSON.stringify(view, null, 2)}\n`);
    return 0;
  }
  if (parsed.html) {
    process.stdout.write(renderBoard(view, { stylesheet: { css: await compileStylesheet() } }));
    return 0;
  }

  const { url } = await startBoardServer({
    host: parsed.host,
    port: parsed.port,
    page: async () =>
      renderBoard(await buildView(parsed, collectorIds), {
        stylesheet: { css: await compileStylesheet() },
      }),
  });

  process.stdout.write(`${banner(view.synthetic, collectorIds.join(', '))}PriceGuard — ${url}\n`);
  process.stdout.write(
    // "by its retailer's own last run", not by the newest run on the board: the three
    // collectors do not finish together, and judging a column against another column's clock
    // marked two of them stale for finishing first.
    `  ${view.rows.length} SKUs · ${view.totals.fresh}/${view.totals.cells} cells confirmed by ` +
      `their retailer's last run · ${view.totals.stale} stale · ` +
      `${view.totals.neverConfirmed} never confirmed · newest capture ${view.latestCapturedAt}\n`,
  );
  process.stdout.write('  Ctrl-C to stop. Refresh the page after a new capture lands.\n');

  return 0;
}

/** The same warning the replay harness prints, in the same shape, for the same reason. */
function banner(synthetic: boolean, collectorId: string): string {
  if (!synthetic) return '';

  const rule = '#'.repeat(BANNER_WIDTH);
  const body = [
    'SYNTHETIC DATA — THIS IS NOT A REAL PRICE BOARD',
    '',
    ...wrap(
      `Every price and timestamp on this board was generated by seeded code (collector ${collectorId}). ` +
        'No retailer page was loaded to produce it. Your own prices are generated too.',
    ),
    '',
    ...wrap(
      'Point --root/--collector at a real collector, and --own-prices at a real price list, to replace all of it.',
    ),
  ];

  return `${rule}\n${body.map((line) => `##  ${line.padEnd(BANNER_TEXT_WIDTH)}  ##`).join('\n')}\n${rule}\n\n`;
}

/** Greedy wrap. A collector id long enough to overflow a line is left to overflow it. */
function wrap(text: string): string[] {
  const lines: string[] = [];
  let line = '';

  for (const word of text.split(' ')) {
    if (line === '') line = word;
    else if (`${line} ${word}`.length <= BANNER_TEXT_WIDTH) line = `${line} ${word}`;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line !== '') lines.push(line);

  return lines;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    const known = error instanceof UsageError || error instanceof BoardError;
    process.stderr.write(`${known ? '' : 'board failed: '}${(error as Error).message}\n`);
    if (error instanceof UsageError) process.stderr.write(`\n${USAGE}\n`);
    process.exitCode = 2;
  });
