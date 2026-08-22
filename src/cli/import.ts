#!/usr/bin/env node
/**
 * `npm run import`, rebuild snapshots from captures already on disk.
 *
 * Every `bdata` invocation writes its raw envelope to `docs/runs/` before a byte of it is
 * parsed. This is the command that makes that rule worth something: when the parser is
 * wrong: and on the first live capture it was, the URL turned out to be nested under
 * `input` and all 59 rows failed. The fix costs a re-parse instead of another 59 credits.
 *
 * It spends nothing and can be run as often as you like.
 *
 * ## Two sources, because `docs/` is gitignored
 *
 * `docs/runs/` only exists on the maintainer's machine, so on a fresh clone this command
 * used to die with a raw `ENOENT` stack out of `readdirSync`. The committed
 * `examples/*.json` hold the same bytes, so they are the default source when `docs/runs/`
 * is absent, and `--from <dir>` points the importer anywhere.
 *
 * The example files are **bare row arrays**. `bdata scraper run -o` writes rows and
 * nothing else, no snapshot id, no collector id, no timestamp (see `SnapshotContext` in
 * `src/brightdata/snapshot.ts`, which exists precisely because identity comes from the
 * caller). For run envelopes the identity is recoverable from the filename; for the
 * examples it is read from the table in `examples/README.md`, which is the same table a
 * human reads, so the two cannot drift apart silently.
 *
 * ## Job boards, the second vertical
 *
 * `collectors.json` carries a second map, `jobCollectors`, alongside the retail one. A
 * capture whose rows name none of the retail domains is matched against those instead: the
 * board is resolved from the row URL's host, checked against the hosts in each job
 * collector's own `seedFile`, so the mapping is the same mechanical fact everywhere else
 * in this repo relies on, one collector runs exactly one site's seed list. Rows land in
 * the store keyed by the job collector id, byte-for-byte as captured except for one added
 * `board` key, which is what `schemas/job-board.json` projects the group from. They are
 * not passed through the product parser or the SKU join: a posting has no price and no
 * cross-retailer SKU, and inventing either would be quieter than leaving them out.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { parseSnapshotEnvelope, retailerFromUrl } from '../brightdata/index.js';
import { applySkuJoin, parseJoinTable } from '../seeds/index.js';
import { SnapshotStore, validateOpaqueRow } from '../store/index.js';
import type { Retailer, Snapshot } from '../core/types.js';

/** Where `bdata` writes its envelopes. Gitignored, so present only for the maintainer. */
export const RUNS_DIR = 'docs/runs';
/** The committed copies of the same captures. Present in every clone. */
export const EXAMPLES_DIR = 'examples';
export const LIVE_STORE = 'snapshots';
const JOIN_TABLE = 'seeds/skus.json';
const COLLECTORS_FILE = 'collectors.json';
/** The second map inside `collectors.json`: the job boards, keyed by board name. */
export const JOB_COLLECTORS_KEY = 'jobCollectors';

const DIM = '\u001b[2m';
const BOLD = '\u001b[1m';
const RED = '\u001b[31m';
const RESET = '\u001b[0m';

const USAGE = `
Usage: npm run import -- [options]

  --from <dir>   captures to read (default: ${RUNS_DIR} when it exists, else ${EXAMPLES_DIR})
  --to <dir>     snapshot store to write (default: ${LIVE_STORE})
  --help

Any *.json in the directory is read. Spends no credits.

Exit codes: 0 ok · 2 bad input.
`.trim();

/** A usage problem the caller can fix, printed as one line, never as a stack. */
export class ImportUsageError extends Error {}

export interface ImportOptions {
  /** Repository root. Everything else is resolved against it. */
  root: string;
  /** Source directory, absolute or relative to `root`. */
  from?: string | undefined;
  /** Destination store, absolute or relative to `root`. */
  to?: string | undefined;
}

export interface ImportedCapture {
  file: string;
  /**
   * The retail domain, or the board name when the capture came from a job collector.
   * One string either way: every consumer of this record only ever prints it.
   */
  retailer: Retailer | string;
  collectorId: string;
  snapshotId: string;
  capturedAt: string;
  rows: number;
  /** Rows carrying a price, or a stated salary floor on a job board. */
  priced: number;
  path: string;
  unmatched: string[];
  /** Set when this capture came from a job collector: the board name, which is also every row's group. */
  board?: string;
}

export interface SkippedCapture {
  file: string;
  reason: string;
}

export interface ImportOutcome {
  sourceDir: string;
  storeDir: string;
  imported: ImportedCapture[];
  skipped: SkippedCapture[];
}

function repoRoot(): string {
  return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function under(root: string, path: string): string {
  return isAbsolute(path) ? path : join(root, path);
}

/**
 * Where the captures come from.
 *
 * `docs/runs/` wins when it exists so the maintainer's `npm run import` keeps doing exactly
 * what it did, re-parsing the envelopes `bdata` just wrote. On a clone that directory is
 * gitignored and absent, and the committed examples take over, which is the whole point:
 * the board has to be reproducible without it.
 */
export function resolveSourceDir(root: string, requested?: string | undefined): string {
  if (requested !== undefined && requested !== '') {
    const dir = under(root, requested);
    if (!isDirectory(dir)) {
      throw new ImportUsageError(
        `No such directory: ${dir}\n  --from expects a directory of capture JSON files.`,
      );
    }
    return dir;
  }

  const runs = under(root, RUNS_DIR);
  if (isDirectory(runs)) return runs;

  const examples = under(root, EXAMPLES_DIR);
  if (isDirectory(examples)) return examples;

  throw new ImportUsageError(
    `Nothing to import: neither ${RUNS_DIR}/ nor ${EXAMPLES_DIR}/ exists under ${root}.\n` +
      `  ${RUNS_DIR}/ is gitignored, so a clone only has ${EXAMPLES_DIR}/. Pass --from <dir> to point somewhere else.`,
  );
}

/** Every `*.json` in the directory, sorted, with the directory's own README excluded. */
export function captureFileNames(dir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    throw new ImportUsageError(
      `Cannot read ${dir}.\n  --from expects a readable directory of capture JSON files.`,
    );
  }
  return entries.filter((f) => f.endsWith('.json') && !f.startsWith('.')).sort();
}

/**
 * The shape `collectors.json` is read as. The retail map is required, the job map arrived
 * later and is optional so an older file still imports the retail captures. A job entry's
 * id reads as possibly-absent because the file is data, not code: a board can be seeded
 * before its collector exists, and that state must reach the skip reason, not a crash.
 */
interface CollectorsDoc {
  collectors: Record<string, { collectorId: string }>;
  jobCollectors?: Record<string, { collectorId?: string; seedFile?: string }>;
}

function readCollectorsFile(root: string): CollectorsDoc {
  const file = under(root, COLLECTORS_FILE);
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as CollectorsDoc;
  } catch {
    throw new ImportUsageError(
      `Cannot read ${COLLECTORS_FILE} at ${file}.\n  It maps each retailer to its collector id; run \`npm run collectors:create\` or restore the file.`,
    );
  }
}

function collectorIdByRetailer(root: string): Record<string, string> {
  const doc = readCollectorsFile(root);
  return Object.fromEntries(Object.entries(doc.collectors).map(([r, c]) => [r, c.collectorId]));
}

/**
 * Host → board name, from each job collector's own seed file.
 *
 * The seed file is what the collector was built from, so it is the authority on which site
 * its captures can come from; reading hosts from it rather than hard-coding `dice.com`
 * keeps this table and the collectors honest together. A missing or unreadable seed file
 * contributes nothing rather than failing the whole import: that board's captures then skip
 * with the ordinary "no recognisable retailer" reason instead of a half-broken guess.
 */
export function jobBoardHosts(root: string, doc: CollectorsDoc): Map<string, string> {
  const hosts = new Map<string, string>();
  for (const [board, entry] of Object.entries(doc.jobCollectors ?? {})) {
    if (entry.seedFile === undefined) continue;
    let lines: string[];
    try {
      lines = readFileSync(under(root, entry.seedFile), 'utf8').split('\n');
    } catch {
      continue;
    }
    for (const raw of lines) {
      const line = raw.trim();
      if (line.length === 0 || line.startsWith('#')) continue;
      try {
        const host = new URL(line).host.replace(/^www\./, '');
        if (host.length > 0) hosts.set(host, board);
      } catch {
        // A seed line that is not a URL cannot name a host; the URLs around it still can.
      }
    }
  }
  return hosts;
}

/** The first row that carries a URL decides, exactly like `retailerOf` beside it. */
export function boardOf(rows: readonly unknown[], hosts: ReadonlyMap<string, string>): string | null {
  for (const row of rows) {
    const record = row as { url?: unknown; input?: { url?: unknown } };
    const url = typeof record.url === 'string' ? record.url : record.input?.url;
    if (typeof url !== 'string') continue;
    try {
      const host = new URL(url).host.replace(/^www\./, '');
      return hosts.get(host) ?? null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * A capture time for envelopes whose name carries no stamp and whose directory has no
 * manifest: the moment the bytes landed on disk. `null` when even that is unavailable.
 *
 * This is the job envelopes' normal path under `docs/runs/`, which holds no README: without
 * it every re-import would re-stamp tonight's date onto last night's capture, and a
 * baseline window full of identical instants is a lie the staleness rule would inherit.
 */
export function capturedAtFromStat(filePath: string): string | null {
  try {
    return new Date(statSync(filePath).mtime).toISOString();
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ identity -- */

export interface CaptureIdentity {
  collectorId: string;
  /** ISO 8601, UTC. */
  capturedAt: string;
}

/**
 * The identity table a human already reads.
 *
 * `examples/README.md` documents which collector produced each file and when, in a markdown
 * table. Parsing that table rather than duplicating it into a manifest means the file a
 * judge reads and the file the importer reads are the same file. A wrong date is then a
 * visible wrong date, not a silent one.
 *
 * Rows that do not name a `.json` file, a `c_…` collector id and a parseable instant are
 * ignored, so prose tables elsewhere in the README cost nothing.
 */
export function parseCaptureManifest(markdown: string): Map<string, CaptureIdentity> {
  const table = new Map<string, CaptureIdentity>();
  const row = /^\s*\|([^|]+)\|([^|]+)\|([^|]*)\|([^|]+)\|/;

  for (const line of markdown.split('\n')) {
    const match = row.exec(line);
    if (match === null) continue;

    const file = cell(match[1]);
    const collectorId = cell(match[2]);
    const capturedAt = cell(match[4]);
    if (!file.endsWith('.json') || !/^c_[A-Za-z0-9_]+$/.test(collectorId)) continue;
    if (Number.isNaN(Date.parse(capturedAt))) continue;

    table.set(file, { collectorId, capturedAt: new Date(capturedAt).toISOString() });
  }
  return table;
}

function cell(raw: string | undefined): string {
  return (raw ?? '').replaceAll('`', '').trim();
}

/** The manifest beside the captures, or an empty table when there is none. */
export function readCaptureManifest(dir: string): Map<string, CaptureIdentity> {
  try {
    return parseCaptureManifest(readFileSync(join(dir, 'README.md'), 'utf8'));
  } catch {
    return new Map();
  }
}

/**
 * Which collector produced a capture.
 *
 * The filename does not say. `scraper run -o` writes a bare row array with no collector id
 * in it, so it is read off the first row's URL instead. That is reliable precisely because
 * one collector only ever runs one retailer's seed file.
 */
export function retailerOf(rows: unknown[]): Retailer | null {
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

/**
 * `scraper-run-2026-08-18T18-58-49-643Z.json` back to an ISO instant.
 *
 * `null` when the name carries no timestamp, which is the normal case for a committed
 * example: those get their instant from the manifest instead.
 */
export function capturedAtFromFileName(fileName: string): string | null {
  const stamp = basename(fileName, '.json').replace(/^scraper-run-/, '');
  const iso = stamp.replace(
    /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/,
    '$1T$2:$3:$4.$5Z',
  );
  return Number.isNaN(Date.parse(iso)) ? null : new Date(iso).toISOString();
}

/**
 * A snapshot id that is safe as a path segment (`SnapshotStore` rejects anything else) and
 * stable across re-imports, so re-running this command overwrites rather than accumulates.
 */
export function snapshotIdFor(fileName: string): string {
  const stem = basename(fileName, '.json');
  const id = stem.startsWith('scraper-run-')
    ? stem.replace('scraper-run-', 'run-')
    : stem.replace(/[^A-Za-z0-9._-]/g, '-');
  return id.length === 0 ? 'capture' : id;
}

/* -------------------------------------------------------------------- import -- */

export async function importCaptures(options: ImportOptions): Promise<ImportOutcome> {
  const { root } = options;
  const sourceDir = resolveSourceDir(root, options.from);
  const storeDir = under(root, options.to ?? LIVE_STORE);

  const doc = readCollectorsFile(root);
  const ids = collectorIdByRetailer(root);
  const jobIds: Record<string, string | undefined> = Object.fromEntries(
    Object.entries(doc.jobCollectors ?? {}).map(([b, c]) => [b, c.collectorId]),
  );
  const jobHosts = jobBoardHosts(root, doc);
  // One store, two row contracts: the price board's rows are checked as `ProductRow` exactly
  // as always, the job boards' rows only have to be objects. Same directory, same layout.
  const store = new SnapshotStore(storeDir);
  const opaqueStore = new SnapshotStore<Record<string, unknown>>(storeDir, validateOpaqueRow);
  const joinTable = parseJoinTable(JSON.parse(readFileSync(under(root, JOIN_TABLE), 'utf8')));
  const manifest = readCaptureManifest(sourceDir);

  const imported: ImportedCapture[] = [];
  const skipped: SkippedCapture[] = [];

  for (const file of captureFileNames(sourceDir)) {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(join(sourceDir, file), 'utf8'));
    } catch (error) {
      skipped.push({ file, reason: `not readable JSON, ${(error as Error).message}` });
      continue;
    }

    const rows = Array.isArray(raw) ? raw : [];
    const retailer = retailerOf(rows);
    // A capture that names no retail site is offered to the job boards before it is
    // skipped, so the second vertical rides the same command and the same rules.
    const board = retailer === null ? boardOf(rows, jobHosts) : null;
    if (retailer === null && board === null) {
      skipped.push({ file, reason: 'no recognisable retailer in its rows' });
      continue;
    }

    const stated = manifest.get(file);
    const collectorId =
      stated?.collectorId ??
      (retailer !== null ? ids[retailer] : board !== null ? jobIds[board] : undefined);
    if (collectorId === undefined) {
      skipped.push({
        file,
        reason:
          board !== null
            ? `no collector id for board ${board} under ${JOB_COLLECTORS_KEY} in ${COLLECTORS_FILE}`
            : `no collector id for ${retailer} in ${COLLECTORS_FILE}`,
      });
      continue;
    }

    const capturedAt =
      stated?.capturedAt ??
      capturedAtFromFileName(file) ??
      (await capturedAtFromStat(join(sourceDir, file))) ??
      new Date().toISOString();

    if (board !== null) {
      // Rows go into the store exactly as captured, plus one `board` key: the schema's
      // project.group reads it, and identity comes from the caller, not the payload. No
      // product parser, no SKU join; a posting has neither a price nor a cross-retailer key.
      const filePath = join(sourceDir, file);
      const snapshot: Snapshot<Record<string, unknown>> = {
        snapshotId: snapshotIdFor(file),
        collectorId,
        capturedAt,
        // Same rule as the bare-array branch of `parseSnapshotEnvelope`: rows in hand are
        // proof the run finished, whatever nobody told us about its status.
        status: 'ready',
        rows: rows.map((row, index) => {
          const opaque = validateOpaqueRow(row, filePath, index);
          return { ...opaque, board };
        }),
        job: { pageLoads: null, errorCode: null, errorMessage: null },
      };

      const path = await opaqueStore.save(snapshot);
      imported.push({
        file,
        retailer: board,
        collectorId,
        snapshotId: snapshot.snapshotId,
        capturedAt: snapshot.capturedAt,
        rows: snapshot.rows.length,
        priced: snapshot.rows.filter((r) => r['salary_min'] !== undefined && r['salary_min'] !== null).length,
        path,
        unmatched: [],
        board,
      });
      continue;
    }

    const parsed = parseSnapshotEnvelope(raw, {
      snapshotId: snapshotIdFor(file),
      collectorId,
      capturedAt,
    });

    // The cross-retailer key is ours, not the platform's, see src/seeds/join.ts. Applied
    // here so everything downstream (baseline, watchers, board) speaks one SKU vocabulary.
    const { snapshot, unmatched } = applySkuJoin(parsed, joinTable);

    const path = await store.save(snapshot);
    imported.push({
      file,
      retailer: retailer as Retailer,
      collectorId,
      snapshotId: snapshot.snapshotId,
      capturedAt: snapshot.capturedAt,
      rows: snapshot.rows.length,
      priced: snapshot.rows.filter((r) => r.price !== null).length,
      path,
      unmatched,
    });
  }

  return { sourceDir, storeDir, imported, skipped };
}

/* ----------------------------------------------------------------------- cli -- */

type CliOptions = { from?: string | undefined; to?: string | undefined };

function parseOptions(argv: string[]): CliOptions | 'help' {
  const { values } = parseArgs({
    args: argv,
    options: {
      from: { type: 'string' },
      to: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  });
  if (values.help === true) return 'help';
  return { from: values.from, to: values.to };
}

async function main(): Promise<number> {
  let parsed: CliOptions | 'help';
  try {
    parsed = parseOptions(process.argv.slice(2));
  } catch (error) {
    console.error(`${RED}${(error as Error).message}${RESET}\n\n${USAGE}`);
    return 2;
  }
  if (parsed === 'help') {
    console.log(USAGE);
    return 0;
  }

  const root = repoRoot();
  let outcome: ImportOutcome;
  try {
    outcome = await importCaptures({ root, from: parsed.from, to: parsed.to });
  } catch (error) {
    if (error instanceof ImportUsageError) {
      console.error(`\n${RED}import failed${RESET}, ${error.message}\n`);
      return 2;
    }
    throw error;
  }

  const from = relative(root, outcome.sourceDir) || outcome.sourceDir;
  const to = relative(root, outcome.storeDir) || outcome.storeDir;
  const total = outcome.imported.length + outcome.skipped.length;
  console.log(
    `\n${BOLD}import${RESET} ${DIM}, ${total} capture file(s) from ${from} → ${to}, no credits spent${RESET}\n`,
  );

  for (const skip of outcome.skipped) {
    console.log(`  ${RED}skip${RESET} ${skip.file} ${DIM}, ${skip.reason}${RESET}`);
  }

  for (const capture of outcome.imported) {
    const label = capture.board ?? capture.retailer;
    const counts =
      capture.board === undefined
        ? `${capture.rows} rows, ${capture.priced} priced`
        : `${capture.rows} rows, ${capture.priced} with pay stated`;
    console.log(
      `  ${label.padEnd(18)} ${counts} ${DIM}→ ${relative(root, capture.path) || capture.path}${RESET}`,
    );
    if (capture.unmatched.length > 0) {
      console.log(
        `  ${' '.repeat(18)} ${RED}${capture.unmatched.length} URL(s) not in ${JOIN_TABLE}${RESET}${DIM}. They stay as their own board rows${RESET}`,
      );
      for (const url of capture.unmatched.slice(0, 3)) console.log(`  ${' '.repeat(20)} ${DIM}${url}${RESET}`);
    }
  }

  if (outcome.imported.length === 0) {
    console.log(`  ${RED}nothing imported${RESET} ${DIM}, no capture in ${from} named a retailer we know${RESET}`);
    console.log('');
    return 2;
  }

  console.log(`\n  ${BOLD}npm run watch:once${RESET} to read them, ${BOLD}npm run board -- --root ${to}${RESET} to look at them.\n`);
  return 0;
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  void main().then((code) => {
    process.exitCode = code;
  });
}
