/**
 * Field normalisers: platform text in, domain values out.
 *
 * These are separated from envelope parsing on purpose. They are pure, total functions
 * with no knowledge of Bright Data, which makes them the cheapest thing in the repo to
 * test exhaustively — and price parsing is where a silent bug would do the most damage.
 */

import type { Retailer, SnapshotStatus } from '../core/types.js';
import { UnknownRetailerError } from './errors.js';

/* ------------------------------------------------------------------ prices -- */

/**
 * Currency ornamentation an Indian retailer wraps a price in.
 *
 * Everything here is *noise*: symbols, the `Rs.`/`INR` prefix, the `/-` suffix, digit
 * group separators and the non-breaking spaces Croma likes. Whatever survives must be a
 * bare number or we refuse to guess.
 */
const PRICE_NOISE = /(?:₹|₨|rs\.?|inr|\/-|,|\s)/gi;

/** A price is only a price if nothing but digits (and one decimal point) is left. */
const BARE_NUMBER = /^\d+(?:\.\d+)?$/;

/**
 * `"₹84,990"` / `"84,990.00"` / `"Rs. 1,04,990"` → `84990` / `84990` / `104990`.
 *
 * Indian lakh grouping (`1,04,990`) needs no special case: commas are separators
 * wherever they fall, so stripping all of them is both simpler and correct.
 *
 * Anything we cannot read — `""`, `"N/A"`, `"-"`, `"₹84,990 – ₹99,990"`, `null` — is
 * `null`. Never `0` and never `NaN`: a board cell that says "we don't know" is honest,
 * a cell that says "₹0" is a lie that a buyer would act on.
 */
export function parseRupees(input: unknown): number | null {
  if (typeof input === 'number') return wholeRupees(input);
  if (typeof input === 'string') return parseRupeeString(input);
  // Scraper Studio sometimes emits `{ value, currency }` (seen in a heal `preview_result`).
  const nested = readRecord(input)?.['value'];
  return nested === undefined ? null : parseRupees(nested);
}

function parseRupeeString(input: string): number | null {
  const stripped = input.replace(PRICE_NOISE, '');
  // A range ("84,990 – 99,990") or a stray label ("Save 5,000") leaves non-digits behind
  // and lands here. That is the point: two candidate prices means we do not know the price.
  if (!BARE_NUMBER.test(stripped)) return null;
  return wholeRupees(Number(stripped));
}

/** `ProductRow.price` is documented as whole rupees; paise are display noise on this board. */
function wholeRupees(value: number): number | null {
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

/** Currency code, when the row carries one alongside the amount. */
export function parseCurrency(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const code = input.trim().toUpperCase();
  return code.length === 0 ? null : code;
}

/* ------------------------------------------------------------------- stock -- */

/** Normalise "Out-of-Stock", "out_of_stock", "  Out Of Stock " to one comparable key. */
function stockKey(text: string): string {
  return text.toLowerCase().replace(/[_\-\s]+/g, ' ').trim();
}

const IN_STOCK_TEXT = new Set([
  'in stock',
  'instock',
  'available',
  'in stock online',
  'add to cart',
  'buy now',
  'yes',
  'true',
]);

const OUT_OF_STOCK_TEXT = new Set([
  'out of stock',
  'outofstock',
  'sold out',
  'soldout',
  'notify me',
  'notify me when available',
  'unavailable',
  'currently unavailable',
  'no',
  'false',
]);

/**
 * `"In stock"` → `true`, `"Sold Out"` / `"Notify Me"` → `false`, anything we do not
 * recognise → `null`.
 *
 * `null` rather than a guess, because availability text is the field most likely to be
 * rewritten by a redesign — and an unrecognised string is itself a drift signal the
 * watcher wants to see as a null, not as a confident `false`.
 */
export function parseStock(input: unknown): boolean | null {
  if (typeof input === 'boolean') return input;
  if (typeof input !== 'string') return null;
  const key = stockKey(input);
  if (IN_STOCK_TEXT.has(key)) return true;
  if (OUT_OF_STOCK_TEXT.has(key)) return false;
  return null;
}

/* ---------------------------------------------------------------- retailer -- */

/** The three retailers on the board, by registrable domain. */
const RETAILER_BY_DOMAIN: ReadonlyArray<readonly [string, Retailer]> = [
  ['croma.com', 'croma'],
  ['reliancedigital.in', 'reliance_digital'],
  ['vijaysales.com', 'vijay_sales'],
];

/**
 * Product URL → retailer. Throws on an unknown host.
 *
 * There is deliberately no default. Filing a row under the wrong retailer would put a
 * competitor's price in the wrong column and the board would look fine while being wrong.
 */
export function retailerFromUrl(url: unknown): Retailer {
  if (typeof url !== 'string' || url.trim().length === 0) {
    throw new UnknownRetailerError(String(url), '<no url>');
  }
  const host = hostOf(url);
  for (const [domain, retailer] of RETAILER_BY_DOMAIN) {
    if (host === domain || host.endsWith(`.${domain}`)) return retailer;
  }
  throw new UnknownRetailerError(url, host);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    throw new UnknownRetailerError(url, '<unparseable url>');
  }
}

/* ------------------------------------------------------------------ status -- */

/**
 * Platform status vocabulary → our `SnapshotStatus`.
 *
 * UNVERIFIED: the docs disagree with themselves — `docs/reference/failure-surface.md`
 * records `collecting/digesting/ready` on one page and `scheduled/building/ready/failed`
 * on another, overlapping only on `ready`. Verified from the pinned CLI's own source:
 * `status.js` treats `starting|building|running|pending|queued` as still-running, and
 * `scraper.js` treats `done` as success and `failed|error|cancelled` as terminal failures.
 * Everything else here is a superset guess. This table is the single place to correct it.
 */
const STATUS_BY_PLATFORM_VALUE: Readonly<Record<string, SnapshotStatus>> = {
  // running — verified against the CLI's RUNNING_STATUSES
  starting: 'running',
  building: 'running',
  running: 'running',
  pending: 'running',
  queued: 'running',
  // running — UNVERIFIED, from the docs' other status vocabulary
  scheduled: 'running',
  collecting: 'running',
  digesting: 'running',
  in_progress: 'running',
  // ready — `done` verified from the CLI, the rest UNVERIFIED
  ready: 'ready',
  done: 'ready',
  collected: 'ready',
  finished: 'ready',
  success: 'ready',
  // failed — `failed|error|cancelled` verified; the AI-flow variants come from the docs
  failed: 'failed',
  error: 'failed',
  cancelled: 'failed',
  canceled: 'failed',
  ai_trigger_failed: 'failed',
  poll_failed: 'failed',
  // expired — UNVERIFIED. Batch results are dropped after 16 days, realtime after 7,
  // but we have never seen what the API calls that state (see the `[]` ambiguity).
  expired: 'expired',
  deleted: 'expired',
};

/**
 * Map a platform status onto our union, falling back to `'unknown'`.
 *
 * Never throws. An unrecognised status is a Tuesday-night surprise, not a reason to kill
 * the nightly run — and the drift watcher reads the rows anyway, not this field.
 */
export function mapSnapshotStatus(raw: unknown): SnapshotStatus {
  if (typeof raw !== 'string') return 'unknown';
  return STATUS_BY_PLATFORM_VALUE[raw.trim().toLowerCase()] ?? 'unknown';
}

/* ------------------------------------------------------------------ shared -- */

/** Narrow `unknown` to a plain object. Arrays are excluded — they are handled separately. */
export function readRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
