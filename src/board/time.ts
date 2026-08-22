/**
 * Timestamps, in UTC, phrased the way the buyer would say them out loud.
 *
 * Everything on the board is UTC and the header says so. Two reasons, both deliberate:
 * captures are stamped in UTC by the platform, and a label that reads differently depending
 * on the laptop it is opened on is exactly the kind of quiet wrongness this board exists to
 * refuse. The overnight run lands at 02:14 UTC and the board is read a few hours later, so
 * `today` and `yesterday` mean what they appear to mean.
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

/** Signed hours from `from` to `to`. Positive means `to` is later. */
export function hoursBetween(from: Date, to: Date): number {
  return (to.getTime() - from.getTime()) / HOUR_MS;
}

/** `02:14`, UTC, zero-padded. */
export function formatClock(at: Date): string {
  return `${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}`;
}

/** `Sun 16 Aug 2026`, UTC. The header's dateline. */
export function formatDateline(at: Date): string {
  return `${WEEKDAYS[at.getUTCDay()] ?? ''} ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()] ?? ''} ${at.getUTCFullYear()}`;
}

/**
 * The line that sits under every price: `confirmed 02:14 today`.
 *
 * The day gets progressively more explicit as it recedes, `today`, `yesterday`, a weekday
 * inside the week, then a full date, because "how long ago" is the question being asked,
 * and a bare date makes the reader do arithmetic to answer it.
 */
export function formatConfirmed(confirmedAt: Date | null, asOf: Date): string {
  if (confirmedAt === null) return 'never confirmed';
  return `confirmed ${formatClock(confirmedAt)} ${describeDay(confirmedAt, asOf)}`;
}

export function formatStamp(confirmedAt: Date | null, asOf: Date): string {
  if (confirmedAt === null) return 'never';
  return `${formatClock(confirmedAt)} ${describeDay(confirmedAt, asOf)}`;
}

/** The day part of a confirmation label, relative to the board's as-of time. */
export function describeDay(at: Date, asOf: Date): string {
  const days = calendarDaysBetween(at, asOf);

  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days > 1 && days < 7) return `${WEEKDAYS[at.getUTCDay()] ?? ''} ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()] ?? ''}`;
  if (at.getUTCFullYear() === asOf.getUTCFullYear()) {
    return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()] ?? ''}`;
  }
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()] ?? ''} ${at.getUTCFullYear()}`;
}

/**
 * Whole UTC calendar days from `at` to `asOf`.
 *
 * Calendar days, not elapsed hours: a capture at 23:50 and a board read at 00:10 are twenty
 * minutes apart but the buyer calls that yesterday, and the board should agree. A capture in
 * the future, a clock skew, or a board pinned to an earlier as-of, yields a negative count
 * and falls through to an explicit date rather than claiming `today`.
 */
function calendarDaysBetween(at: Date, asOf: Date): number {
  return Math.round((utcMidnight(asOf) - utcMidnight(at)) / DAY_MS);
}

function utcMidnight(at: Date): number {
  return Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}
