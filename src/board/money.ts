/**
 * Money, printed the way the buyer reads it.
 *
 * Hand-rolled rather than `Intl.NumberFormat`: the grouping the board needs is the Indian
 * one (`₹1,59,890`, not `₹159,890`), the output has to be byte-identical in a test on any
 * machine regardless of the ICU build Node was compiled with, and this project ships with
 * zero runtime dependencies.
 */

/** What the grid shows where there is no number. Never a zero, never an empty cell. */
export const NO_VALUE = '—';

/** Symbols we print instead of a code. Anything else is prefixed with its code verbatim. */
const SYMBOLS: Readonly<Record<string, string>> = {
  INR: '₹',
  USD: '$',
  EUR: '€',
  GBP: '£',
};

/**
 * Indian digit grouping: the last three digits, then pairs.
 *
 * `84990` → `84,990` and `1234567` → `12,34,567`. Laptop prices straddle a lakh, so the
 * board would otherwise switch grouping conventions half way down the column.
 */
export function groupIndian(whole: string): string {
  if (whole.length <= 3) return whole;
  const head = whole.slice(0, -3);
  const tail = whole.slice(-3);
  return `${head.replace(/\B(?=(?:\d{2})+$)/g, ',')},${tail}`;
}

/**
 * A bare amount, grouped. Whole numbers print without decimals; anything else prints two,
 * so a column of prices aligns on the decimal point rather than drifting.
 */
export function formatAmount(amount: number): string {
  if (!Number.isFinite(amount)) return NO_VALUE;

  const negative = amount < 0;
  const absolute = Math.abs(amount);
  const whole = Math.trunc(absolute);
  const fraction = Number.isInteger(absolute) ? '' : (absolute - whole).toFixed(2).slice(1);

  return `${negative ? '-' : ''}${groupIndian(String(whole))}${fraction}`;
}

/**
 * A price with its currency.
 *
 * A missing amount is `—`. A missing *currency* still prints the number: the amount is the
 * part the buyer needs, and the board flags the incomplete extraction elsewhere rather than
 * withholding the price.
 */
export function formatMoney(amount: number | null, currency: string | null): string {
  if (amount === null) return NO_VALUE;

  const digits = formatAmount(amount);
  if (currency === null || currency === '') return digits;

  const symbol = SYMBOLS[currency.toUpperCase()];
  return symbol === undefined ? `${currency} ${digits}` : `${symbol}${digits}`;
}
