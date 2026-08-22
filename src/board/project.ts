/**
 * Stored captures → one morning's grid.
 *
 * The whole product is in this file. Everything else is transport: the store hands over
 * snapshots, the renderer turns this view model into HTML, and neither of them is allowed to
 * decide what a price means.
 *
 * The rule the projection is built around: **a cell is only as good as the capture that last
 * confirmed it.** So the projection never reads just the newest snapshot. It walks the window
 * oldest to newest, remembering for every `(sku, retailer)` the last capture that actually
 * returned a price, and carries that timestamp all the way to the screen. A retailer that
 * dropped out of last night's run keeps its last real number *and* the date that number came
 * from, which is the only presentation of it that cannot be misread.
 */

import type { ProductRow, Retailer, Snapshot } from '../core/types.js';
import { isSyntheticCollectorId } from '../replay/index.js';
import { ALL_RETAILERS, sortedByCapturedAt } from '../store/index.js';
import { BoardError } from './errors.js';
import { formatMoney, NO_VALUE } from './money.js';
import { formatConfirmed, formatStamp, hoursBetween } from './time.js';
import type {
  BoardCell,
  BoardRow,
  BoardTotals,
  BoardView,
  OwnPrice,
  OwnPriceSource,
  PriceDelta,
} from './types.js';

/**
 * How far back the last-confirmed search looks, in captures.
 *
 * Two weeks of nightly runs. Past that a price is not stale, it is historical: showing a
 * three-month-old number with a three-month-old date is clutter, and `missing`, no number at
 * all: is the more useful answer.
 */
export const DEFAULT_HISTORY_DEPTH = 14;

/**
 * How recent the newest capture must be for its cells to count as fresh, in hours.
 *
 * The collector runs overnight and the board is read the next morning, so 24 hours is one
 * scheduled run: miss a night and the whole board says so.
 */
export const DEFAULT_FRESH_WITHIN_HOURS = 24;

export interface BoardProjectionInput {
  /** Captures for one collector, in any order. */
  snapshots: readonly Snapshot[];
  /** The moment the board describes. Injected so the demo and the tests are deterministic. */
  asOf: Date;
  /** Your own prices, by SKU. Absent means the `yours` column and every delta stay empty. */
  ownPrices?: ReadonlyMap<string, OwnPrice>;
  /** Where those prices came from. Printed on the board, so it is never inferred. */
  ownPriceSource?: OwnPriceSource;
  /**
   * Short human names by SKU, from the committed `seeds/skus.json` join table.
   *
   * Retailer titles are catalogue strings written for search engines, 221 characters of
   * processor, panel and bundled-Office detail. Three retailers write three different ones for
   * the same laptop, so the grid was printing a different paragraph per row for products a
   * buyer knows by four words. The extracted title is still kept on the row: it is what the
   * null-rate rule measures, and replacing it here would hide an extraction failure behind a
   * name that came from our own file.
   */
  displayNames?: ReadonlyMap<string, string>;
  freshWithinHours?: number;
  historyDepth?: number;
}

/** The last capture that returned a price for one `(sku, retailer)` pair. */
interface Confirmation {
  price: number;
  currency: string | null;
  capturedAt: string;
  snapshotId: string;
  inStock: boolean | null;
  /** The confirmation immediately before this one, within the window. */
  previousPrice: number | null;
}

/**
 * Projects stored captures into the board's view model.
 *
 * @throws {BoardError} when there are no captures, or when two collectors both claim the
 * same retailer.
 *
 * Several collectors on one grid is the normal case, not an error: `scraper create` takes a
 * single URL and builds a template from that one page, so each retailer has its own
 * collector and therefore owns exactly one column. What must never happen is two collectors
 * producing rows for the *same* retailer. That would put prices of different provenance in
 * one column with nothing on screen to tell them apart, which is the thing the original
 * single-collector rule was really protecting against.
 */
export function projectBoard(input: BoardProjectionInput): BoardView {
  const freshWithinHours = input.freshWithinHours ?? DEFAULT_FRESH_WITHIN_HOURS;
  const historyDepth = input.historyDepth ?? DEFAULT_HISTORY_DEPTH;
  const ownPrices = input.ownPrices ?? new Map<string, OwnPrice>();
  const ownPriceSource = input.ownPriceSource ?? (ownPrices.size > 0 ? 'file' : 'none');

  const window = sortedByCapturedAt(input.snapshots).slice(-Math.max(1, historyDepth));
  const latest = window[window.length - 1];
  if (latest === undefined) {
    throw new BoardError('No captures to project. Run the collector, or point --root at a store that has one.');
  }

  const collectorIds = [...new Set(window.map((snapshot) => snapshot.collectorId))].sort();
  assertOneCollectorPerRetailer(window);

  const confirmations = collectConfirmations(window);
  const titles = collectTitles(window);
  const urls = collectUrls(window);
  const skus = [...titles.keys()].sort((a, b) => a.localeCompare(b));

  const stockUnreliableRetailers = findUnreliableStock(window);
  const retailerRuns = latestRunByRetailer(window, input.asOf, freshWithinHours);

  const runAgeHours = hoursBetween(new Date(latest.capturedAt), input.asOf);
  const runIsStale = runAgeHours > freshWithinHours;

  const displayNames = input.displayNames ?? new Map<string, string>();
  const rows = skus.map((sku) =>
    buildRow({
      sku,
      title: titles.get(sku) ?? null,
      displayName: displayNames.get(sku) ?? null,
      own: ownPrices.get(sku) ?? null,
      confirmations,
      urls,
      latestSnapshotId: latest.snapshotId,
      runIsStale,
      retailerRuns,
      asOf: input.asOf,
    }),
  );

  return {
    collectorIds,
    // Synthetic only when *every* collector is, so one real capture mixed in can never sit
    // under a banner claiming the whole board was generated.
    synthetic: collectorIds.every((id) => isSyntheticCollectorId(id)),
    stockUnreliableRetailers,
    asOf: input.asOf.toISOString(),
    latestCapturedAt: latest.capturedAt,
    latestSnapshotId: latest.snapshotId,
    latestStatus: latest.status,
    runAgeHours: round2(runAgeHours),
    runIsStale,
    historyDepth: window.length,
    freshWithinHours,
    retailers: ALL_RETAILERS,
    rows,
    totals: totalsFor(rows),
    ownPriceSource,
  };
}

// ---------------------------------------------------------------------------
// Walking the window
// ---------------------------------------------------------------------------

function cellKey(sku: string, retailer: Retailer): string {
  return `${sku}\0${retailer}`;
}

/**
 * The last price-bearing capture per `(sku, retailer)`, plus the one before it.
 *
 * A row whose `price` is `null` is not a confirmation. It is the platform reporting `ready`
 * with nothing in the field, which is the exact failure the drift watcher exists to catch.
 * Letting it overwrite a real price with a blank is how a board goes silently wrong.
 */
function collectConfirmations(window: readonly Snapshot[]): Map<string, Confirmation> {
  const confirmations = new Map<string, Confirmation>();

  for (const snapshot of window) {
    for (const row of snapshot.rows) {
      if (row.price === null) continue;

      const key = cellKey(row.sku, row.retailer);
      const previous = confirmations.get(key);
      confirmations.set(key, {
        price: row.price,
        currency: row.currency,
        capturedAt: snapshot.capturedAt,
        snapshotId: snapshot.snapshotId,
        inStock: row.inStock,
        previousPrice: previous?.price ?? null,
      });
    }
  }

  return confirmations;
}

/**
 * Every SKU seen in the window, with its most recent readable title.
 *
 * The key set is the union across the window, not just the newest capture: a SKU that
 * vanished from last night's run is precisely the row the buyer must still see. The title
 * falls back through earlier captures and across retailers because one retailer failing to
 * read a product name should not blank the row's label.
 */
function collectTitles(window: readonly Snapshot[]): Map<string, string | null> {
  const titles = new Map<string, string | null>();

  for (const snapshot of window) {
    for (const row of snapshot.rows) {
      const known = titles.get(row.sku) ?? null;
      titles.set(row.sku, row.title ?? known);
    }
  }

  return titles;
}

/** The most recent URL seen per cell, price or no price. It is an input, so it never goes null. */
function collectUrls(window: readonly Snapshot[]): Map<string, string> {
  const urls = new Map<string, string>();

  for (const snapshot of window) {
    for (const row of snapshot.rows) {
      urls.set(cellKey(row.sku, row.retailer), row.url);
    }
  }

  return urls;
}

/**
 * The newest capture that returned anything for each retailer, and whether it is itself old.
 *
 * There is one collector per retailer and they do not run in lockstep, on the live board the
 * three finished at 18:58, 19:00 and 19:10. Judging every cell against the newest snapshot
 * across *all* collectors therefore marked two whole columns stale for the crime of having
 * finished first, which is not a fact about the data and reads as two broken retailers.
 *
 * Freshness is a question about one retailer's own pipeline: did *its* last run confirm this
 * price? A retailer that has not run at all still gets caught, because its latest run stays old
 * and `runIsStale` fires on that; and a retailer whose run returned nothing for one SKU still
 * shows that cell as unconfirmed, because the confirmation will not match its newest snapshot.
 */
interface RetailerRun {
  snapshotId: string;
  isStale: boolean;
}

function latestRunByRetailer(
  window: readonly Snapshot[],
  asOf: Date,
  freshWithinHours: number,
): Map<string, RetailerRun> {
  // Which collector owns which retailer. There is exactly one per retailer, asserted by
  // `assertOneCollectorPerRetailer`: and it is learned from the rows, since a `Snapshot` does
  // not name its retailer.
  const ownerOf = new Map<string, string>();
  for (const snapshot of window) {
    for (const row of snapshot.rows) ownerOf.set(row.retailer, snapshot.collectorId);
  }

  // The newest capture per collector, whether or not it returned rows. This is the part that
  // matters: a run that came back empty for a retailer must still count as that retailer's
  // latest run, otherwise dropping every row would silently promote an older run and the cell
  // would read fresh, which is the exact failure this board exists to make visible.
  const newestPerCollector = new Map<string, Snapshot>();
  for (const snapshot of window) {
    const held = newestPerCollector.get(snapshot.collectorId);
    if (held === undefined || snapshot.capturedAt > held.capturedAt) {
      newestPerCollector.set(snapshot.collectorId, snapshot);
    }
  }

  const runs = new Map<string, RetailerRun>();
  for (const [retailer, collectorId] of ownerOf) {
    const snapshot = newestPerCollector.get(collectorId);
    if (snapshot === undefined) continue;
    runs.set(retailer, {
      snapshotId: snapshot.snapshotId,
      isStale: hoursBetween(new Date(snapshot.capturedAt), asOf) > freshWithinHours,
    });
  }
  return runs;
}

/**
 * Retailers whose `in_stock` never reported `true` across the whole window.
 *
 * Deliberately requires at least one observation before judging: a retailer that returned no
 * rows at all has an unreliable column for a different reason, and the drift watcher owns that.
 */
function findUnreliableStock(window: readonly Snapshot[]): string[] {
  const seen = new Map<string, { observed: number; anyTrue: boolean }>();
  for (const snapshot of window) {
    for (const row of snapshot.rows) {
      if (row.inStock === null) continue;
      const state = seen.get(row.retailer) ?? { observed: 0, anyTrue: false };
      state.observed += 1;
      state.anyTrue = state.anyTrue || row.inStock === true;
      seen.set(row.retailer, state);
    }
  }
  return [...seen.entries()]
    .filter(([, state]) => state.observed > 0 && !state.anyTrue)
    .map(([retailer]) => retailer)
    .sort();
}

// ---------------------------------------------------------------------------
// Building the grid
// ---------------------------------------------------------------------------

interface RowInput {
  sku: string;
  title: string | null;
  displayName: string | null;
  own: OwnPrice | null;
  confirmations: Map<string, Confirmation>;
  urls: Map<string, string>;
  latestSnapshotId: string;
  runIsStale: boolean;
  /** Per retailer, its own newest run. What freshness is actually judged against. */
  retailerRuns: Map<string, RetailerRun>;
  asOf: Date;
}

function buildRow(input: RowInput): BoardRow {
  const cells = ALL_RETAILERS.map((retailer) => buildCell(retailer, input));

  return {
    sku: input.sku,
    title: input.title,
    // Our short name wins for reading; the extracted title stays on the row for the statistic
    // and in the cell tooltip, so a judge can still see what the collector actually returned.
    titleLabel: input.displayName ?? input.title ?? input.sku,
    own: input.own,
    ownPriceLabel: input.own === null ? NO_VALUE : formatMoney(input.own.price, input.own.currency),
    cells,
    undercut: cells.some((cell) => cell.delta?.direction === 'below'),
  };
}

function buildCell(retailer: Retailer, input: RowInput): BoardCell {
  const key = cellKey(input.sku, retailer);
  const confirmation = input.confirmations.get(key) ?? null;
  const url = input.urls.get(key) ?? null;

  if (confirmation === null) {
    return {
      retailer,
      state: 'missing',
      tracked: url !== null,
      price: null,
      currency: null,
      priceLabel: NO_VALUE,
      confirmedAt: null,
      confirmedLabel: url === null ? 'not tracked here' : formatConfirmed(null, input.asOf),
      stampLabel: url === null ? 'not tracked here' : formatStamp(null, input.asOf),
      ageHours: null,
      staleReason: null,
      changed: false,
      previousPrice: null,
      delta: null,
      inStock: null,
      url,
      snapshotId: null,
    };
  }

  const confirmedAt = new Date(confirmation.capturedAt);
  // Against this retailer's own last run, not the newest run on the board, see
  // `latestRunByRetailer`. Falls back to the board-wide run when a retailer has never appeared,
  // which is the cold-start case and is stale by every reading anyway.
  const run = input.retailerRuns.get(retailer);
  const confirmedByLatestRun = confirmation.snapshotId === (run?.snapshotId ?? input.latestSnapshotId);
  const runIsStale = run?.isStale ?? input.runIsStale;
  const state = confirmedByLatestRun && !runIsStale ? 'fresh' : 'stale';

  return {
    retailer,
    state,
    tracked: true,
    price: confirmation.price,
    currency: confirmation.currency,
    priceLabel: formatMoney(confirmation.price, confirmation.currency),
    confirmedAt: confirmation.capturedAt,
    confirmedLabel: formatConfirmed(confirmedAt, input.asOf),
    stampLabel: formatStamp(confirmedAt, input.asOf),
    ageHours: round2(hoursBetween(confirmedAt, input.asOf)),
    staleReason: state === 'fresh' ? null : staleReasonFor(confirmedByLatestRun),
    changed: confirmation.previousPrice !== null && confirmation.previousPrice !== confirmation.price,
    previousPrice: confirmation.previousPrice,
    delta: deltaAgainst(input.own, confirmation.price, confirmation.currency),
    inStock: confirmation.inStock,
    url,
    snapshotId: confirmation.snapshotId,
  };
}

/**
 * A cell missing from the newest capture reports that, even when the run is also old.
 *
 * The cell-level cause is the actionable one, one retailer going quiet points at a selector,
 * while an old run points at the scheduler and is already stated once in the header.
 */
function staleReasonFor(confirmedByLatestRun: boolean): 'unconfirmed-in-latest-run' | 'latest-run-too-old' {
  return confirmedByLatestRun ? 'latest-run-too-old' : 'unconfirmed-in-latest-run';
}

/**
 * A competitor price measured against yours.
 *
 * Returns `null` unless both sides are known **and** denominated in the same currency. A
 * percentage across two currencies is not a small inaccuracy, it is a fabricated number, and
 * the extraction can legitimately return a null currency, so the comparison is skipped and
 * the raw prices are left to speak for themselves.
 */
function deltaAgainst(own: OwnPrice | null, price: number, currency: string | null): PriceDelta | null {
  if (own === null || own.price <= 0) return null;
  if (currency === null || currency.toUpperCase() !== own.currency.toUpperCase()) return null;

  const amount = price - own.price;
  const fraction = amount / own.price;
  const pct = Math.round(Math.abs(fraction) * 100);

  return {
    amount,
    fraction,
    pct,
    direction: pct === 0 ? 'level' : amount < 0 ? 'below' : 'above',
  };
}

function totalsFor(rows: readonly BoardRow[]): BoardTotals {
  const cells = rows.flatMap((row) => row.cells);

  return {
    cells: cells.length,
    fresh: cells.filter((cell) => cell.state === 'fresh').length,
    stale: cells.filter((cell) => cell.state === 'stale').length,
    reconfirmed: cells.filter(
      (cell) => cell.state !== 'missing' && cell.staleReason !== 'unconfirmed-in-latest-run',
    ).length,
    moved: cells.filter((cell) => cell.changed).length,
    neverConfirmed: cells.filter((cell) => cell.state === 'missing' && cell.tracked).length,
    untracked: cells.filter((cell) => !cell.tracked).length,
    undercutRows: rows.filter((row) => row.undercut).length,
  };
}

/** Hours are reported to two decimals: enough to order a demo, not enough to imply precision. */
function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Every retailer must come from exactly one collector.
 *
 * Two collectors feeding the same column is the provenance ambiguity worth refusing: the
 * cells would interleave by capture time with no way for a reader to tell which template
 * produced which price, and a heal applied to one of them would silently fix half a column.
 */
function assertOneCollectorPerRetailer(window: readonly Snapshot[]): void {
  const sources = new Map<Retailer, Set<string>>();

  for (const snapshot of window) {
    for (const row of snapshot.rows) {
      const seen = sources.get(row.retailer) ?? new Set<string>();
      seen.add(snapshot.collectorId);
      sources.set(row.retailer, seen);
    }
  }

  for (const [retailer, collectors] of sources) {
    if (collectors.size > 1) {
      throw new BoardError(
        `Retailer ${retailer} has rows from several collectors (${[...collectors].sort().join(', ')}). ` +
          'One column must come from one collector, or a price cannot be traced to the template that produced it.',
      );
    }
  }
}
