/**
 * Your own price — the column the scraper cannot supply.
 *
 * Every other number on the board is a capture. This one comes from the buyer's own systems,
 * so it is an input: a JSON file, named on the command line, swapped for a real export the
 * day there is one. Nothing here reaches for the network.
 *
 * There is also a generated book for the demo, because the committed corpus is synthetic and
 * a board with an empty `yours` column shows none of the comparison the product is for. It
 * refuses to run against a real collector — the guard is in the function rather than in the
 * caller, so no future caller can lose it.
 */

import { readFile } from 'node:fs/promises';

import type { Snapshot } from '../core/types.js';
import { createRng, isSyntheticCollectorId, mixSeed } from '../replay/index.js';
import { sortedByCapturedAt } from '../store/index.js';
import { BoardError } from './errors.js';
import { projectBoard } from './project.js';
import type { OwnPrice } from './types.js';

/** Assumed when a file gives a bare number instead of `{ price, currency }`. */
export const DEFAULT_CURRENCY = 'INR';

/** Seed for the generated demo book. Fixed, so the demo board is the same on every machine. */
export const SYNTHETIC_OWN_PRICE_SEED = 0x4d504c;

/** Your prices, by SKU. */
export type OwnPriceBook = ReadonlyMap<string, OwnPrice>;

/**
 * Reads an own-price file: `{ "LAP-011": 84990 }` or `{ "LAP-011": { "price": 84990,
 * "currency": "INR" } }`.
 *
 * @throws {BoardError} on anything else, naming the SKU. A mistyped price silently dropped
 * would show as a missing comparison rather than as a mistake.
 */
export async function loadOwnPriceBook(filePath: string): Promise<OwnPriceBook> {
  let contents: string;
  try {
    contents = await readFile(filePath, 'utf8');
  } catch (error) {
    throw new BoardError(`Cannot read own-price file ${filePath}: ${(error as Error).message}`);
  }

  try {
    return parseOwnPriceBook(JSON.parse(contents) as unknown);
  } catch (error) {
    throw new BoardError(`${filePath}: ${(error as Error).message}`);
  }
}

/** The parse, split out so it is testable without touching a disk. */
export function parseOwnPriceBook(value: unknown): OwnPriceBook {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new BoardError('own prices must be a JSON object keyed by SKU.');
  }

  const book = new Map<string, OwnPrice>();
  for (const [sku, entry] of Object.entries(value)) {
    book.set(sku, readEntry(sku, entry));
  }
  return book;
}

function readEntry(sku: string, entry: unknown): OwnPrice {
  if (typeof entry === 'number') {
    return { price: assertPrice(sku, entry), currency: DEFAULT_CURRENCY };
  }

  if (typeof entry === 'object' && entry !== null && !Array.isArray(entry)) {
    const record = entry as Record<string, unknown>;
    const currency = record['currency'] ?? DEFAULT_CURRENCY;
    if (typeof currency !== 'string' || currency === '') {
      throw new BoardError(`${sku}: currency must be a non-empty string.`);
    }
    return { price: assertPrice(sku, record['price']), currency };
  }

  throw new BoardError(`${sku}: expected a price or { price, currency }.`);
}

function assertPrice(sku: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new BoardError(`${sku}: price must be a positive number, received ${JSON.stringify(value)}.`);
  }
  return value;
}

/**
 * A generated own-price book for the synthetic demo corpus.
 *
 * Each SKU's price is the median of what the invented retailers were last seen charging,
 * nudged by a seeded amount and rounded to a retail-looking figure, so the demo board shows a
 * realistic spread of undercuts rather than three identical numbers. It is invented data, it
 * is labelled as such on screen, and it is replaced by `--own-prices` the moment a real
 * export exists.
 *
 * @throws {BoardError} if the captures are not from a synthetic collector.
 */
export function syntheticOwnPriceBook(snapshots: readonly Snapshot[]): OwnPriceBook {
  const ordered = sortedByCapturedAt(snapshots);
  const latest = ordered[ordered.length - 1];
  if (latest === undefined) throw new BoardError('No captures to derive demo prices from.');

  if (!isSyntheticCollectorId(latest.collectorId)) {
    throw new BoardError(
      `Refusing to invent your own prices for collector ${latest.collectorId}: it holds real captures. Pass --own-prices <file>.`,
    );
  }

  // Reusing the projection is what keeps "last confirmed price" defined in exactly one place.
  const view = projectBoard({ snapshots: ordered, asOf: new Date(latest.capturedAt) });
  const book = new Map<string, OwnPrice>();

  for (const row of view.rows) {
    const prices = row.cells
      .map((cell) => cell.price)
      .filter((price): price is number => price !== null)
      .sort((a, b) => a - b);
    if (prices.length === 0) continue;

    const currency = row.cells.find((cell) => cell.currency !== null)?.currency ?? DEFAULT_CURRENCY;
    const rng = createRng(mixSeed(SYNTHETIC_OWN_PRICE_SEED, row.sku));
    const nudged = median(prices) * (0.95 + rng() * 0.12);

    book.set(row.sku, { price: retailRound(nudged), currency });
  }

  return book;
}

function median(sorted: readonly number[]): number {
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  if (sorted.length % 2 === 1) return upper;
  return ((sorted[middle - 1] ?? upper) + upper) / 2;
}

/** `159,890` rather than `159,834` — the shape a price actually appears in on a shelf. */
function retailRound(amount: number): number {
  return Math.max(90, Math.round(amount / 100) * 100 - 10);
}
