/**
 * Bright Data CLI v0.3 output → our `Snapshot`.
 *
 * This is the riskiest parsing in the project. The v0.3 envelope shape changed and we
 * never pass `--legacy-output`, so this file is the only thing standing between a
 * platform-side change and a price board that quietly reports nothing.
 *
 * Two payload shapes reach us, both handled here:
 *
 *   1. A **bare JSON array of rows**. This is what `bdata scraper run -o out.json`
 *      actually writes — verified by reading the pinned CLI's own `commands/scraper.js`,
 *      which calls `print(parse_result_body(body))` with the raw `/dca/get_result` or
 *      `/dca/dataset` body. There is *no* wrapper, no snapshot id and no status field.
 *      That is why `SnapshotContext` exists: the identity comes from the caller.
 *   2. An **object envelope** carrying a `status` (a poll body such as
 *      `{"status":"building"}`, a `bdata status` progress body, or a job record).
 */

import type { JobMeta, ProductRow, Snapshot, SnapshotStatus } from '../core/types.js';
import { EnvelopeParseError } from './errors.js';
import {
  mapSnapshotStatus,
  parseCurrency,
  parseRupees,
  parseStock,
  readRecord,
  retailerFromUrl,
} from './normalize.js';

/**
 * Identity and timing the payload itself does not carry.
 *
 * `bdata scraper run` prints rows and nothing else, so the caller (normally
 * `BrightDataCli`) supplies the ids and the capture time.
 */
export interface SnapshotContext {
  snapshotId: string;
  collectorId: string;
  /** ISO 8601, UTC. Defaults to now — pass it from a `Clock` to keep replays deterministic. */
  capturedAt?: string;
  /**
   * Status from a companion source (`bdata status <id>`), used only when the payload has
   * none of its own. Never overrides a status the payload states itself.
   */
  platformStatus?: unknown;
}

/**
 * Keys we look for in a payload.
 *
 * **VERIFIED 2026-08-19** against the first real capture from all three collectors. The
 * shape Scraper Studio actually emits is:
 *
 * ```json
 * { "title": "…", "price": 172990, "list_price": 185900, "currency": "INR",
 *   "in_stock": true, "input": { "url": "https://…" } }
 * ```
 *
 * so `title`, `price`, `list_price`, `currency` and `in_stock` are confirmed, and the URL
 * arrives nested under `input` (see `withEchoedInput`). The remaining aliases stay because
 * a heal can rename a field — the whole point of this module is that a template change
 * should cost an edit here, not a rewrite.
 */
const KEYS = {
  rowContainers: ['data', 'rows', 'results', 'records'],
  url: ['url', 'input_url', 'product_url', 'page_url'],
  sku: ['sku', 'input_sku', 'product_id', 'model'],
  title: ['title', 'name', 'product_name'],
  price: ['price', 'selling_price', 'final_price', 'current_price', 'sale_price'],
  listPrice: ['list_price', 'listPrice', 'mrp', 'original_price', 'strike_price'],
  currency: ['currency', 'currency_code'],
  stock: ['in_stock', 'inStock', 'availability', 'stock', 'stock_status'],
  errorCode: ['error_code', 'errorCode'],
  errorMessage: ['error_message', 'errorMessage', 'error', 'message'],
  pageLoads: ['page_loads', 'pageLoads', 'pages_loaded'],
  status: ['status', 'state'],
} as const;

/**
 * The runtime error that means *rebuild*, not *heal*.
 *
 * Worker type is frozen when the collector is built; the cheap Code worker is raw HTTP and
 * throws this the moment the template needs a browser. No heal prompt can fix it, and
 * prompting one bills page loads three times over.
 */
export const REBUILD_ERROR_CODE = 'not_supported_in_code_worker';

/** Parse a v0.3 CLI output payload into a `Snapshot`. */
export function parseSnapshotEnvelope(raw: unknown, ctx: SnapshotContext): Snapshot {
  requireId(ctx.snapshotId, 'ctx.snapshotId');
  requireId(ctx.collectorId, 'ctx.collectorId');
  const capturedAt = ctx.capturedAt ?? new Date().toISOString();

  if (Array.isArray(raw)) return fromBareArray(raw, ctx, capturedAt);

  const envelope = readRecord(raw);
  if (envelope === null) {
    throw new EnvelopeParseError('<payload>', 'an array of rows or an envelope object', raw);
  }
  return fromEnvelope(envelope, ctx, capturedAt);
}

/* ------------------------------------------------------- shape 1: bare array -- */

function fromBareArray(raw: unknown[], ctx: SnapshotContext, capturedAt: string): Snapshot {
  const stated = mapSnapshotStatus(ctx.platformStatus);

  // BRANCH `bareEmptyArray` — the documented ambiguity.
  //
  // `[]` from the Scraper Studio API means *the snapshot has no rows* OR *the snapshot
  // expired* (batch results live 16 days, realtime 7). The payload cannot tell us which,
  // and nothing in it ever will, so we refuse to pick one: status stays whatever an
  // out-of-band source told us, and `'unknown'` when nothing did. The drift watcher does
  // not need this resolved — it reads `rows.length`, which is unambiguous.
  if (raw.length === 0) {
    return { snapshotId: ctx.snapshotId, collectorId: ctx.collectorId, capturedAt, status: stated, rows: [], job: emptyJob() };
  }

  // Rows in hand are proof the run finished, whatever nobody told us about its status.
  const status: SnapshotStatus = stated === 'unknown' ? 'ready' : stated;
  return {
    snapshotId: ctx.snapshotId,
    collectorId: ctx.collectorId,
    capturedAt,
    status,
    rows: parseRows(raw),
    job: emptyJob(),
  };
}

/* --------------------------------------------------- shape 2: object envelope -- */

function fromEnvelope(
  envelope: Record<string, unknown>,
  ctx: SnapshotContext,
  capturedAt: string,
): Snapshot {
  return {
    snapshotId: ctx.snapshotId,
    collectorId: ctx.collectorId,
    capturedAt,
    // BRANCH `readyWithEmptyRows` — the thesis of the whole submission, and the one
    // branch whose correct implementation is *no branch at all*.
    //
    // A layout change returns `ready` with zero rows. Every naive watcher polls the
    // status, sees `ready`, and sleeps through the break. So `ready` + `[]` flows
    // straight through here, faithfully, and is never coerced to `'failed'` or to an
    // exception: coercing it would destroy the exact signal this project exists to
    // detect. `isReadyButEmpty` below names the state for the watcher that acts on it.
    status: envelopeStatus(envelope, ctx),
    rows: parseRows(rowsContainer(envelope)),
    job: parseJob(envelope),
  };
}

/**
 * `ready` and yet empty — a break that no status poller can see.
 *
 * Exported so the drift watcher and the demo can name this state instead of re-deriving
 * it. Note it is *suspicious*, not proof: a genuinely empty category reads the same, which
 * is why the watcher weighs it against a rolling baseline rather than firing on it alone.
 */
export function isReadyButEmpty(snapshot: Snapshot): boolean {
  return snapshot.status === 'ready' && snapshot.rows.length === 0;
}

function envelopeStatus(envelope: Record<string, unknown>, ctx: SnapshotContext): SnapshotStatus {
  // `/dca/get_result` answers `{ "pending": true }` while a run is still going — verified
  // from the pinned CLI's `classify_result`.
  if (envelope['pending'] === true) return 'running';

  const stated = pick(envelope, KEYS.status);
  return stated === undefined ? mapSnapshotStatus(ctx.platformStatus) : mapSnapshotStatus(stated);
}

/** Find the rows inside an envelope. Absent container means "no rows stated", not an error. */
function rowsContainer(envelope: Record<string, unknown>): unknown[] {
  for (const key of KEYS.rowContainers) {
    const value = envelope[key];
    if (Array.isArray(value)) return value;
  }
  return [];
}

/* --------------------------------------------------------------------- job -- */

function emptyJob(): JobMeta {
  return { pageLoads: null, errorCode: null, errorMessage: null };
}

function parseJob(envelope: Record<string, unknown>): JobMeta {
  const message = firstString(envelope, KEYS.errorMessage);
  return {
    pageLoads: firstNumber(envelope, KEYS.pageLoads),
    errorCode: parseErrorCode(envelope, message),
    errorMessage: message,
  };
}

/**
 * BRANCH `notSupportedInCodeWorker` — a rebuild signal hiding in prose.
 *
 * The runtime error can arrive either as a real `error_code` field or buried in a free-text
 * message ("TypeError: … not_supported_in_code_worker"). We lift it into `job.errorCode`
 * either way, because `runHealLoop` and `statusWatcher` both read exactly that field, and
 * getting it wrong costs three billed page loads on a heal that cannot possibly succeed.
 */
function parseErrorCode(envelope: Record<string, unknown>, message: string | null): string | null {
  return firstString(envelope, KEYS.errorCode) ?? rebuildCodeFromMessage(message);
}

/**
 * Pull `not_supported_in_code_worker` out of free text, wherever it turns up.
 *
 * Shared with `BrightDataCli`, which sees the same token on stderr when a run dies inside
 * the Code worker rather than inside a JSON payload.
 */
export function rebuildCodeFromMessage(message: string | null): string | null {
  if (message === null || !message.includes(REBUILD_ERROR_CODE)) return null;
  return REBUILD_ERROR_CODE;
}

/* -------------------------------------------------------------------- rows -- */

function parseRows(raw: readonly unknown[]): ProductRow[] {
  return raw.map((row, index) => parseRow(row, `rows[${index}]`));
}

function parseRow(raw: unknown, path: string): ProductRow {
  const record = readRecord(raw);
  if (record === null) throw new EnvelopeParseError(path, 'a row object', raw);

  const row = withEchoedInput(record);

  // `url` is an *input* we supply, so it can never legitimately go null (see
  // EXTRACTED_FIELDS in core/types.ts). Missing means the payload is not what we think.
  const url = firstString(row, KEYS.url);
  if (url === null) throw new EnvelopeParseError(`${path}.url`, 'a product URL string', raw);
  const retailer = retailerFromUrl(url);

  const price = readPrice(row);

  // BRANCH `notFoundTemplate` — HTTP 200 is not proof of a live page.
  //
  // Many sites answer a dead product URL with 200 and a "not found" template, so the row
  // arrives with every extracted field empty. We parse it as a real row with null fields
  // and do NOT reject it: the row's existence keeps the row count steady while the null
  // rate climbs, which is precisely the pattern the drift watcher is built to see. Rejecting
  // it would hide the break by making the snapshot look merely smaller.
  return {
    sku: firstString(row, KEYS.sku) ?? skuFromUrl(url, retailer),
    retailer,
    url,
    title: firstString(row, KEYS.title),
    price: price.amount,
    listPrice: parseRupees(pick(row, KEYS.listPrice)),
    currency: parseCurrency(pick(row, KEYS.currency)) ?? price.currency,
    inStock: parseStock(pick(row, KEYS.stock)),
  };
}

/**
 * Flattens the `input` echo so the URL we supplied can be found.
 *
 * VERIFIED 2026-08-19, from the first real capture of all three collectors. Scraper Studio
 * does not put the input URL at the top level of a row — it echoes the whole input object
 * back under `input`:
 *
 * ```json
 * { "title": "…", "price": 172990, "currency": "INR", "input": { "url": "https://…" } }
 * ```
 *
 * The first live run failed on every one of the 59 rows because of this, which is a fair
 * argument for the rule that the raw envelope is written to disk before a byte of it is
 * parsed: the fix cost a re-parse, not another 59 credits.
 *
 * Top-level keys win over echoed ones. A template that starts emitting `url` directly is
 * then handled without another change here, and an echoed input can never shadow something
 * the scraper actually extracted.
 */
function withEchoedInput(row: Record<string, unknown>): Record<string, unknown> {
  const echoed = readRecord(row['input']);
  return echoed === null ? row : { ...echoed, ...row };
}

/** A price may be a scalar or a `{ value, currency }` pair; take the currency when it is there. */
function readPrice(row: Record<string, unknown>): { amount: number | null; currency: string | null } {
  const raw = pick(row, KEYS.price);
  const nested = readRecord(raw);
  return {
    amount: parseRupees(raw),
    currency: nested === null ? null : parseCurrency(nested['currency']),
  };
}

/**
 * Fallback key when the template does not echo our SKU back.
 *
 * `sku` is *our* join key across retailers, not the platform's, so deriving one from the
 * URL is bookkeeping rather than a guess about the page — and it keeps two rows for the
 * same URL landing on the same board cell.
 */
function skuFromUrl(url: string, retailer: string): string {
  const segments = new URL(url).pathname.split('/').filter((s) => s.length > 0);
  const last = segments[segments.length - 1];
  return `${retailer}:${last ?? 'unknown'}`;
}

/* ------------------------------------------------------------------ helpers -- */

function requireId(value: string, path: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new EnvelopeParseError(path, 'a non-empty id string', value);
  }
}

function pick(record: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    const value = record[key];
    if (value !== undefined) return value;
  }
  return undefined;
}

function firstString(record: Record<string, unknown>, keys: readonly string[]): string | null {
  const value = pick(record, keys);
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function firstNumber(record: Record<string, unknown>, keys: readonly string[]): number | null {
  const value = pick(record, keys);
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
