import type { ExtractedField, ProductRow } from '../core/types.js';

/** How many rows had `field` extracted as nothing. */
export function countNulls(rows: readonly ProductRow[], field: ExtractedField): number {
  let nulls = 0;
  for (const row of rows) {
    const value = row[field];
    // `undefined` is off-contract but arrives from hand-edited or truncated JSON; treat it as
    // the same failure rather than silently scoring it as a successful extraction.
    if (value === null || value === undefined) nulls += 1;
  }
  return nulls;
}

/**
 * The row count below which we call a collapse.
 *
 * Two rules, and we take the **lower** of the two, so both have to agree before the watcher
 * speaks:
 *
 * - *proportional* — `mean * (1 - maxDropRatio)`. Survives a degenerate baseline. A nightly run
 *   that returns exactly 48 rows every night has stdDev ~0, which makes any z-score rule fire on
 *   a single discontinued SKU.
 * - *statistical* — `mean - z * stdDev`. Survives a genuinely noisy collector, where a fixed 40%
 *   band would fire every other week.
 *
 * Taking the minimum is the conservative choice on purpose: the false-alarm rate is reported
 * next to the catch rate, and a real layout break drives this number to zero, not to 39.
 */
export function rowCountFloor(
  mean: number,
  stdDev: number,
  maxDropRatio: number,
  zScore: number,
): number {
  const proportional = mean * (1 - maxDropRatio);
  const statistical = mean - zScore * stdDev;
  return Math.min(proportional, statistical);
}

/** `0.025` -> `"2.5%"`. Reasons are read by a human in a terminal, so keep them short. */
export function formatRate(rate: number): string {
  return `${roundTo(rate * 100, 1)}%`;
}

/** Keep evidence numbers printable instead of `0.30000000000000004`. */
export function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
