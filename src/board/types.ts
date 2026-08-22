/**
 * The view model the board renders, and the only thing its tests assert on.
 *
 * The projection is deliberately total: every SKU seen in the window gets a row, and every
 * row gets one cell per retailer, present in the data or not. A buyer scanning twenty rows
 * before a 09:00 call must never have to work out whether a gap means "same price as
 * yesterday", "we stopped tracking it" or "the scraper broke last night", so each of those
 * is a distinct, named state carrying the timestamp that justifies it.
 */

import type { Retailer, SnapshotStatus } from '../core/types.js';

/**
 * What a cell is worth trusting.
 *
 * - `fresh`, confirmed by the most recent capture, and that capture is recent enough.
 * - `stale`, a real price we saw once, but nothing since confirmed it. Shown, never hidden,
 *   because yesterday's number with its date beats a blank the buyer fills in from memory.
 * - `missing`, no capture in the window produced a price here. There is no number to show,
 *   and inventing one is the failure this product exists to prevent. `tracked` says whether
 *   that is a blank we should worry about or a retailer that simply does not stock the SKU.
 */
export type CellState = 'fresh' | 'stale' | 'missing';

/**
 * Why a cell is stale. The two causes need different reactions, so they are not merged:
 * one retailer going quiet is a selector problem, the whole run being old is a scheduler
 * problem.
 */
export type StaleReason = 'unconfirmed-in-latest-run' | 'latest-run-too-old';

/** A competitor price measured against yours. `pct` is rounded; `amount` and `fraction` are not. */
export interface PriceDelta {
  /** Competitor minus yours, in whole units of the currency. Negative means they undercut you. */
  amount: number;
  /** The same difference as a signed fraction of your price, unrounded. */
  fraction: number;
  /** Absolute difference in whole percent, rounded. The number the board prints. */
  pct: number;
  /**
   * `level` when the difference rounds to under one percent.
   *
   * A board that flags ₹200 on a ₹1.6 lakh laptop as a price move teaches the buyer to
   * ignore the flag, and then it is not there for the move that matters.
   */
  direction: 'below' | 'above' | 'level';
}

/** One retailer's price for one SKU. */
export interface BoardCell {
  retailer: Retailer;
  state: CellState;
  /**
   * Whether this retailer is in the basket for this SKU at all.
   *
   * An untracked cell has no URL in any capture: nobody ever asked for that price, so there
   * is nothing wrong. A *tracked* cell with no price is the opposite, a page we load every
   * night that has never yielded a number. Collapsing the two would hide the second inside
   * the first, which is the whole class of failure this board is watching for.
   */
  tracked: boolean;
  /** The last confirmed price, whatever its age. `null` only when `state` is `missing`. */
  price: number | null;
  currency: string | null;
  /** Formatted for the grid: `₹84,990`, or an em dash when there is nothing to show. */
  priceLabel: string;
  /** ISO 8601 UTC of the capture that last returned a price here. */
  confirmedAt: string | null;
  /** `confirmed 02:14 today`, `confirmed 02:14 Sun 16 Aug`, `never confirmed`. */
  confirmedLabel: string;
  stampLabel: string;
  /** Hours between `confirmedAt` and the board's as-of time. */
  ageHours: number | null;
  staleReason: StaleReason | null;
  /** True when the confirmed price differs from the one confirmed before it. */
  changed: boolean;
  /** The confirmed price before this one, within the window. */
  previousPrice: number | null;
  /** Against your price. `null` when either side is unknown or the currencies differ. */
  delta: PriceDelta | null;
  inStock: boolean | null;
  url: string | null;
  /** The capture that confirmed this price, the audit trail back to a file on disk. */
  snapshotId: string | null;
}

/** Your own price for a SKU, supplied rather than scraped. */
export interface OwnPrice {
  price: number;
  currency: string;
}

/** One SKU: your price, then one cell per retailer in `ALL_RETAILERS` order. */
export interface BoardRow {
  sku: string;
  /** Most recent non-null title across the window; `null` if no capture ever read one. */
  title: string | null;
  /** What the grid prints: the title, falling back to the SKU code. */
  titleLabel: string;
  own: OwnPrice | null;
  ownPriceLabel: string;
  cells: BoardCell[];
  /** True when at least one retailer is a full percent or more below your price. */
  undercut: boolean;
}

/** Counts for the header. `fresh + stale + neverConfirmed + untracked` is always `cells`. */
export interface BoardTotals {
  cells: number;
  fresh: number;
  stale: number;
  /**
   * Priced cells whose price is the retailer's own latest word, whatever its age.
   *
   * `fresh` folds two unrelated facts together: "this is the shop's current number" and
   * "that number is young". Only the second decays overnight, so on a board whose captures
   * are a day old `fresh` reads 0 of 63 and a healthy board tells every visitor it is broken.
   * `reconfirmed` keeps the first fact separately, because it is the one that says whether
   * extraction worked.
   */
  reconfirmed: number;
  /** Priced cells whose value differs from the capture before it. Ordinary motion, counted once. */
  moved: number;
  /** Tracked cells nothing in the window ever priced. The blank worth investigating. */
  neverConfirmed: number;
  /** Cells no capture ever carried a URL for. Not in the basket, not a failure. */
  untracked: number;
  /** Rows where at least one retailer undercuts you. */
  undercutRows: number;
}

/** Where your own prices came from. Printed, because a made-up column must say so. */
export type OwnPriceSource = 'none' | 'file' | 'synthetic';

/** Everything one screen of the board needs. Pure data, the renderer adds no facts. */
export interface BoardView {
  /**
   * Every collector behind this board, sorted.
   *
   * Plural because there is one collector per retailer: `scraper create` builds a template
   * from a single page, so three retailers means three collectors and each one owns exactly
   * one column.
   */
  collectorIds: string[];
  /**
   * True when the captures behind this board were generated rather than scraped.
   *
   * Carried on the view model rather than decided in the renderer so that the banner cannot
   * be lost by rendering the board some other way.
   */
  synthetic: boolean;
  /**
   * Retailers whose `in_stock` never once came back `true` in the window.
   *
   * A boolean that only ever takes one value is not reporting stock; it is reporting that the
   * selector resolved to its default. Printing "out of stock" under every price on the strength
   * of it asserts something we do not know, and it makes a working board look broken, which is
   * how we found it. The flag is on the view model rather than in the renderer so the same
   * judgement reaches the JSON output and anything else that reads a board.
   *
   * Note this is exactly the project's own thesis pointed at itself: the value is complete,
   * plausible and null-free, so the null-rate rule cannot see it.
   */
  stockUnreliableRetailers: string[];
  /** ISO 8601 UTC. The moment the board claims to describe. */
  asOf: string;
  /** ISO 8601 UTC of the most recent capture consulted. */
  latestCapturedAt: string;
  latestSnapshotId: string;
  latestStatus: SnapshotStatus;
  /** Age of the most recent capture at `asOf`. */
  runAgeHours: number;
  /** True when even the newest capture is older than the freshness window. */
  runIsStale: boolean;
  /** How many captures the last-confirmed search walked back through. */
  historyDepth: number;
  freshWithinHours: number;
  retailers: readonly Retailer[];
  rows: BoardRow[];
  totals: BoardTotals;
  ownPriceSource: OwnPriceSource;
}
