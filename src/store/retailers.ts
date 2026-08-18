/**
 * The one place the `Retailer` union is bridged to runtime.
 *
 * `Retailer` is a type, so nothing can enumerate it at runtime without a hand-written list.
 * Keeping that list here — once — means a retailer added to the board cannot half-appear:
 * validation, per-retailer statistics and the fixture grid all widen together.
 */

import type { Retailer } from '../core/types.js';

/**
 * Typing the table as `Record<Retailer, true>` makes the compiler reject it the moment the
 * union gains or loses a member, so the runtime mirror cannot silently drift from the type.
 */
const RETAILER_TABLE: Record<Retailer, true> = {
  croma: true,
  reliance_digital: true,
  vijay_sales: true,
};

/** Every retailer, in a stable order. Keys of a `Record<Retailer, _>` are exactly `Retailer`. */
export const ALL_RETAILERS: readonly Retailer[] = Object.keys(RETAILER_TABLE) as Retailer[];

export function isRetailer(value: unknown): value is Retailer {
  return typeof value === 'string' && Object.hasOwn(RETAILER_TABLE, value);
}

/**
 * Builds a record holding an entry for **every** retailer, including ones absent from the
 * data at hand.
 *
 * Callers index these records under `noUncheckedIndexedAccess`; a missing key would read as
 * `undefined` and quietly disable whatever rule depended on it, so the complete record is
 * built up front rather than accumulated from whatever happened to appear.
 */
export function byRetailer<T>(make: (retailer: Retailer) => T): Record<Retailer, T> {
  const entries = ALL_RETAILERS.map((retailer) => [retailer, make(retailer)] as const);
  return Object.fromEntries(entries) as Record<Retailer, T>;
}
