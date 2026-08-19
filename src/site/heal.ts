/**
 * `/heal` — the repair that actually ran, read out of the two captures either side of it.
 *
 * Both files are committed unedited under `examples/`: same collector, ten minutes apart, one
 * `bdata scraper heal` between them. Every number on this page is computed from those bytes at
 * build time — the row counts, the null counts, the price range, the factor on each row — so the
 * page cannot claim a repair the files do not show.
 *
 * This module is the projection only: two parsed captures in, one view model out, no clock and no
 * filesystem. `src/site/pages/heal.tsx` renders it.
 */

/** One PDP row as `bdata scraper run` returns it. `input.url` is the join key. */
export interface CaptureRow {
  title?: string | null;
  price?: number | null;
  list_price?: number | null;
  currency?: string | null;
  in_stock?: boolean | null;
  input?: { url?: string | null } | null;
}

export interface HealCaptureInput {
  /** ISO 8601 UTC, from `examples/README.md`'s table of the run envelopes. */
  capturedAt: string;
  /** Path as committed, printed so a reader can open the same bytes. */
  file: string;
  rows: readonly CaptureRow[];
}

export interface HealProjectionInput {
  collectorId: string;
  before: HealCaptureInput;
  after: HealCaptureInput;
  /** SKU display names from the committed `seeds/skus.json` join, keyed by URL. */
  displayNames: ReadonlyMap<string, string>;
}

export interface HealDiffRow {
  name: string;
  before: number | null;
  after: number | null;
  /** `before / after`, whole where it divides cleanly. `null` when either side is missing. */
  factor: number | null;
}

export interface CaptureFacts {
  capturedAt: string;
  file: string;
  rowCount: number;
  /** Rows whose `price` came back null. The signal a null-rate detector reads. */
  nullPrices: number;
  nullTitles: number;
  lowest: number | null;
  highest: number | null;
}

export interface HealView {
  collectorId: string;
  before: CaptureFacts;
  after: CaptureFacts;
  rows: HealDiffRow[];
  /** The single factor every row shares, or `null` when they disagree. */
  commonFactor: number | null;
  minutesApart: number;
}

/** Pure: two parsed captures in, one view model out. No clock, no filesystem. */
export function projectHeal(input: HealProjectionInput): HealView {
  const beforeByUrl = new Map<string, CaptureRow>();
  for (const row of input.before.rows) {
    const url = row.input?.url;
    if (typeof url === 'string') beforeByUrl.set(url, row);
  }

  const rows: HealDiffRow[] = input.after.rows.map((row) => {
    const url = row.input?.url ?? '';
    const priorPrice = numberOrNull(beforeByUrl.get(url)?.price);
    const price = numberOrNull(row.price);
    return {
      name: input.displayNames.get(url) ?? row.title ?? url,
      before: priorPrice,
      after: price,
      factor: priorPrice === null || price === null || price === 0 ? null : priorPrice / price,
    };
  });

  const factors = new Set(rows.map((row) => row.factor));

  return {
    collectorId: input.collectorId,
    before: facts(input.before),
    after: facts(input.after),
    rows,
    commonFactor: factors.size === 1 ? (rows[0]?.factor ?? null) : null,
    minutesApart: Math.round(
      (Date.parse(input.after.capturedAt) - Date.parse(input.before.capturedAt)) / 60_000,
    ),
  };
}

function facts(capture: HealCaptureInput): CaptureFacts {
  const prices = capture.rows
    .map((row) => numberOrNull(row.price))
    .filter((price): price is number => price !== null);

  return {
    capturedAt: capture.capturedAt,
    file: capture.file,
    rowCount: capture.rows.length,
    nullPrices: capture.rows.length - prices.length,
    nullTitles: capture.rows.filter((row) => row.title === null || row.title === undefined || row.title === '').length,
    lowest: prices.length === 0 ? null : Math.min(...prices),
    highest: prices.length === 0 ? null : Math.max(...prices),
  };
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
