/**
 * The value-plausibility signal — the second statistic, and the one the first is blind to.
 *
 * `drift-watcher.ts` measures whether data *arrived*: row count, and per-field null rate against
 * a rolling baseline. That statistic is structurally incapable of seeing a break where every row
 * arrives, every field is populated, the job reports `ready`, and the numbers are simply wrong.
 * Both of the first two live captures on 19 Aug 2026 were exactly that:
 *
 * 1. **Reliance Digital, every price 100x too large.** `13939900` on a page reading ₹1,39,399,
 *    because `offers.price` is the string `"139399.00"` and our collector description said
 *    "digits only", which ate the decimal point. Nineteen rows, nineteen wrong prices, zero
 *    nulls. (Healed the same night; `docs/notes/collectors.md` has the loop.)
 * 2. **Vijay Sales, one hard-coded price on every page.** ₹86,990 sits next to "Lorem ipsum" in
 *    a best-sellers widget on every PDP *and on the 404*, ahead of the real price in the DOM, so
 *    a positional selector returns it for all 20 SKUs. Stable, plausible, wrong, no nulls.
 *
 * `docs/notes/FINAL.md` §1 names value-plausibility drift as the sanctioned backup mechanism, so
 * this is the plan working rather than scope growing. It is added *beside* the null-rate
 * statistic and changes nothing about it: the two answer different questions and are reported
 * separately, because the pre-registered 60/80 belongs to the null-rate detector alone.
 *
 * ## What makes this checkable rather than a matter of opinion
 *
 * The board already joins the same laptop across three retailers on a committed key
 * (`src/seeds/join.ts`, `seeds/skus.json`), so most SKUs carry two or three **independent**
 * observations of one product's price. That is what turns "this looks wrong" into arithmetic: a
 * price is not judged against a model of what laptops cost, it is judged against what two other
 * retailers said about the same laptop on the same night. Nothing here needs a human opinion,
 * a threshold tuned per SKU, or a price history.
 *
 * ## Two rules, because there are two shapes
 *
 * - **Cross-retailer outlier** — one price a long way from the median of the same SKU elsewhere.
 *   Catches (1) at ~100x.
 * - **Repeated-price placeholder** — one retailer returning the same exact price for most of its
 *   distinct SKUs. Catches (2), which the outlier rule mostly cannot see: ₹86,990 is a real
 *   laptop price and sits inside 5x of most of the board. Only the repetition is impossible.
 *
 * Every threshold lives in `PlausibilityConfig`; see `config.ts` for the calibration against
 * real captures.
 *
 * Pure and deterministic, exactly like the other two watchers: no I/O, no filesystem, no clock,
 * no network. Everything it needs arrives as an argument, so the replay harness can push it
 * through hundreds of staged breaks in seconds for zero credits.
 */

import type { ProductRow, Retailer, Snapshot, Verdict, Watcher } from '../core/types.js';
import type { PlausibilityConfig } from './config.js';
import { resolvePlausibilityConfig } from './config.js';
import { toVerdict } from './platform-signals.js';
import { roundTo } from './stats.js';

const WATCHER_NAME = 'value-plausibility';

/** Evidence keys are strings the demo prints verbatim, so they are built in one place. */
type Evidence = Record<string, number | string | null>;

// ===========================================================================================
// The findings
// ===========================================================================================

/** One row whose price disagrees with the same product at other retailers. */
export interface PriceOutlier {
  sku: string;
  retailer: Retailer;
  /** The price this snapshot reported. */
  price: number;
  /** Median across every retailer quoting this SKU, this row included. */
  median: number;
  /** `max(price / median, median / price)` — always >= 1, so direction never hides size. */
  multiple: number;
  /** How many retailers quoted this SKU, this row included. */
  quoteCount: number;
}

/** One retailer returning the same exact price for an implausible share of its catalogue. */
export interface RepeatedPricePlaceholder {
  retailer: Retailer;
  /** The value repeated. On Vijay Sales, 86990. */
  price: number;
  /** Distinct SKUs carrying it. */
  skuCount: number;
  /** Distinct SKUs this retailer priced at all. */
  distinctSkus: number;
  /** `skuCount / distinctSkus`, in [0, 1]. */
  share: number;
}

/** Everything the rules found, before any of it is turned into a verdict. */
export interface PlausibilityAssessment {
  /** Rows with a non-null, positive price. The denominator for everything else. */
  pricedRows: number;
  /** Rows that had enough cross-retailer company to be judged at all. */
  comparableRows: number;
  /** Rows skipped because their SKU is quoted by too few retailers. */
  uncomparableRows: number;
  outliers: PriceOutlier[];
  placeholders: RepeatedPricePlaceholder[];
}

export interface PlausibilityInput {
  /** The rows under judgement — normally one snapshot's. */
  rows: readonly ProductRow[];
  /**
   * Rows from *other* collectors, supplying the cross-retailer company `rows` lacks.
   *
   * Needed because `bdata scraper create` builds a template from a single page, so PriceGuard
   * runs one collector per retailer and a real snapshot holds one retailer's rows only. The
   * peers are context and are never themselves judged: a peer cannot produce a finding, it can
   * only vote on the median. That keeps a verdict about `c_...igif` about `c_...igif`.
   */
  peerRows?: readonly ProductRow[];
  config?: PlausibilityConfig;
}

// ===========================================================================================
// The watcher
// ===========================================================================================

export interface PlausibilityWatcherOptions {
  /** See `PlausibilityInput.peerRows`. Defaults to none, which limits the outlier rule to
   *  snapshots that already span retailers (the synthetic corpus does; real captures do not). */
  peerRows?: readonly ProductRow[];
  config?: Partial<PlausibilityConfig>;
}

/**
 * The watcher that reads the *values*, not their presence.
 *
 * Deliberately **not** a superset of the other two, which is the opposite of the relationship
 * `row-drift` has with `status-polling`. It never reports platform trouble and never reports a
 * missing field: those are already covered, reporting them again would double-count the same
 * break in the demo, and — more importantly — every verdict it returns is classed
 * `value-implausible`, so a class it folded a platform error into would be mislabelled. It is a
 * complementary signal, and the replay report presents it as one.
 */
export function createPlausibilityWatcher(options?: PlausibilityWatcherOptions): Watcher {
  const config = resolvePlausibilityConfig(options?.config);
  const peerRows = options?.peerRows ?? [];

  return {
    name: WATCHER_NAME,
    evaluate: (snapshot) => evaluatePlausibility(snapshot, peerRows, config),
  };
}

function evaluatePlausibility(
  snapshot: Snapshot,
  peerRows: readonly ProductRow[],
  config: PlausibilityConfig,
): Verdict {
  const evidence: Evidence = { status: snapshot.status, rowCount: snapshot.rows.length };

  // Values are only worth judging once the run has finished producing them. On `running` the
  // extraction is in flight; on `failed` / `expired` / `unknown` the rows mean nothing and the
  // status watcher has already spoken. Judging any of those would manufacture false alarms.
  if (snapshot.status !== 'ready') {
    evidence['valuesMeasured'] = 'no — status is not ready';
    return toVerdict(WATCHER_NAME, snapshot, [], evidence, 'value-implausible');
  }

  const assessment = assessPlausibility({ rows: snapshot.rows, peerRows, config });
  evidence['valuesMeasured'] = 'yes';
  evidence['pricedRows'] = assessment.pricedRows;
  evidence['comparableRows'] = assessment.comparableRows;
  evidence['uncomparableRows'] = assessment.uncomparableRows;

  const reasons = [
    ...describeOutliers(assessment.outliers, assessment.comparableRows, config, evidence),
    ...describePlaceholders(assessment.placeholders, config, evidence),
  ];

  return toVerdict(WATCHER_NAME, snapshot, reasons, evidence, 'value-implausible');
}

// ===========================================================================================
// The rules
// ===========================================================================================

/**
 * Run both rules over a set of rows. Pure; the caller owns all I/O and all defaults.
 *
 * Split out from the watcher so the board and the heal gate can ask the same question of the
 * same code without going through a `Snapshot`, and so tests can assert on findings rather than
 * on prose.
 */
export function assessPlausibility(input: PlausibilityInput): PlausibilityAssessment {
  const config = input.config ?? resolvePlausibilityConfig();
  const quotes = collectQuotes(input.rows, input.peerRows ?? []);

  const outliers: PriceOutlier[] = [];
  let pricedRows = 0;
  let comparableRows = 0;

  for (const row of input.rows) {
    const price = usablePrice(row);
    if (price === null) continue;
    pricedRows += 1;

    const group = quotes.get(row.sku);
    // A SKU nobody else stocks has no independent opinion to disagree with. Stated as its own
    // counter rather than silently dropped — "we could not check 4 of 21 rows" is information.
    if (group === undefined || group.prices.length < config.minCrossRetailerPrices) continue;
    // Comparing rupees against dollars is not a small inaccuracy, it is a fabricated multiple.
    // A null currency is treated as compatible: it is an extraction gap the null-rate watcher
    // already owns, and letting it silence this one would hand a break to neither watcher.
    if (group.currencies.size > 1) continue;

    comparableRows += 1;

    const median = medianOf(group.prices);
    if (median <= 0) continue;

    const multiple = Math.max(price / median, median / price);
    if (multiple < config.implausibleMultiple) continue;

    outliers.push({
      sku: row.sku,
      retailer: row.retailer,
      price,
      median,
      multiple,
      quoteCount: group.prices.length,
    });
  }

  return {
    pricedRows,
    comparableRows,
    uncomparableRows: pricedRows - comparableRows,
    outliers,
    placeholders: findRepeatedPricePlaceholders(input.rows, config),
  };
}

/**
 * One retailer, one price, most of the catalogue.
 *
 * Scoped to `rows` — the snapshot under judgement — and never to the peers, because a
 * placeholder is a property of one collector's extraction and the verdict has to name the
 * collector that owns it.
 *
 * Counted over **distinct SKUs**, not rows, so a retailer listing one SKU under several URLs
 * cannot manufacture a share on its own.
 */
export function findRepeatedPricePlaceholders(
  rows: readonly ProductRow[],
  config: PlausibilityConfig,
): RepeatedPricePlaceholder[] {
  const byRetailer = new Map<Retailer, Map<string, number>>();

  for (const row of rows) {
    const price = usablePrice(row);
    if (price === null) continue;

    const seen = byRetailer.get(row.retailer) ?? new Map<string, number>();
    // First price wins, so the result cannot depend on row order beyond what the capture is.
    if (!seen.has(row.sku)) seen.set(row.sku, price);
    byRetailer.set(row.retailer, seen);
  }

  const found: RepeatedPricePlaceholder[] = [];

  for (const [retailer, skuPrices] of byRetailer) {
    const distinctSkus = skuPrices.size;
    // Below this a share is a statement about the sample size, not about the catalogue.
    if (distinctSkus < config.minDistinctSkusForRepeatCheck) continue;

    const modal = modalPrice(skuPrices);
    if (modal === null) continue;

    const share = modal.count / distinctSkus;
    if (share < config.maxRepeatedPriceShare) continue;

    found.push({ retailer, price: modal.price, skuCount: modal.count, distinctSkus, share });
  }

  return found.sort((a, b) => a.retailer.localeCompare(b.retailer));
}

// ===========================================================================================
// Turning findings into the lines a human reads
// ===========================================================================================

/**
 * One line per retailer, not per row.
 *
 * Nineteen near-identical lines saying the same collector is 100x out is not nineteen pieces of
 * evidence, it is one — and at demo speed it is a wall. The worst offender is named in full so
 * the reader has a concrete number to check against the page.
 */
function describeOutliers(
  outliers: readonly PriceOutlier[],
  comparableRows: number,
  config: PlausibilityConfig,
  evidence: Evidence,
): string[] {
  if (outliers.length === 0) return [];

  evidence['implausibleRows'] = outliers.length;

  const reasons: string[] = [];
  for (const [retailer, group] of groupByRetailer(outliers)) {
    const worst = group.reduce((a, b) => (b.multiple > a.multiple ? b : a));

    evidence[`implausibleRows.${retailer}`] = group.length;
    evidence[`worstMultiple.${retailer}`] = roundTo(worst.multiple, 1);
    evidence[`worstSku.${retailer}`] = worst.sku;
    evidence[`worstPrice.${retailer}`] = worst.price;
    evidence[`peerMedian.${retailer}`] = worst.median;

    reasons.push(
      `${retailer}: ${group.length} prices are ${config.implausibleMultiple}x or more from the ` +
        `same SKU at other retailers, of ${comparableRows} comparable rows in this capture ` +
        `(worst ${worst.sku}: ${worst.price} against a ${worst.quoteCount}-retailer median of ` +
        `${worst.median}, ${roundTo(worst.multiple, 1)}x)`,
    );
  }
  return reasons;
}

function describePlaceholders(
  placeholders: readonly RepeatedPricePlaceholder[],
  config: PlausibilityConfig,
  evidence: Evidence,
): string[] {
  return placeholders.map((found) => {
    evidence[`repeatedPrice.${found.retailer}`] = found.price;
    evidence[`repeatedPriceSkus.${found.retailer}`] = found.skuCount;
    evidence[`repeatedPriceShare.${found.retailer}`] = roundTo(found.share, 3);

    return (
      `${found.retailer}: the same price ${found.price} on ${found.skuCount} of ` +
      `${found.distinctSkus} distinct SKUs (${formatPercent(found.share)}, ceiling ` +
      `${formatPercent(config.maxRepeatedPriceShare)}) — a placeholder, not a catalogue`
    );
  });
}

// ===========================================================================================
// Helpers
// ===========================================================================================

/** Every retailer's price for one SKU, and the currencies they were quoted in. */
interface QuoteGroup {
  prices: number[];
  /** Normalised, non-null only. Empty means nothing said, which compares against anything. */
  currencies: Set<string>;
}

/**
 * One price per `(sku, retailer)`, drawn from the rows under judgement first and topped up from
 * the peers.
 *
 * Subject rows win a collision on purpose: if tonight's capture and a peer store both hold a
 * price for the same cell, the one being judged is the one that must appear in its own
 * comparison — otherwise a stale peer could quietly stand in for the value under test.
 */
function collectQuotes(
  rows: readonly ProductRow[],
  peerRows: readonly ProductRow[],
): Map<string, QuoteGroup> {
  const cells = new Map<string, ProductRow>();

  for (const row of [...rows, ...peerRows]) {
    if (usablePrice(row) === null) continue;
    const key = `${row.sku}\0${row.retailer}`;
    if (!cells.has(key)) cells.set(key, row);
  }

  const groups = new Map<string, QuoteGroup>();
  for (const row of cells.values()) {
    const price = usablePrice(row);
    if (price === null) continue;

    const group = groups.get(row.sku) ?? { prices: [], currencies: new Set<string>() };
    group.prices.push(price);
    if (row.currency !== null) group.currencies.add(row.currency.trim().toUpperCase());
    groups.set(row.sku, group);
  }
  return groups;
}

/**
 * The price if it is one, `null` otherwise.
 *
 * Zero and negatives are refused rather than reported: they are an extraction failure of a
 * different kind, they make every multiple either infinite or meaningless, and a rule that
 * divides by an untrusted number produces a confident nonsense.
 */
function usablePrice(row: ProductRow): number | null {
  return row.price !== null && Number.isFinite(row.price) && row.price > 0 ? row.price : null;
}

/**
 * The median, over a copy.
 *
 * The mean is the wrong statistic here and it is worth saying why: with three retailers quoting
 * `{139399, 139490, 13939900}` the mean is 4.7 million, further from every honest price than any
 * of them, and the two correct rows would be convicted along with the wrong one. The median is
 * 139490, and only the defect stands out.
 */
export function medianOf(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return 0;
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0;
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/**
 * The most repeated price and how many SKUs carry it.
 *
 * Ties break on the lower price purely so the output is deterministic — with two prices tied for
 * modal, neither is above the placeholder threshold anyway on any catalogue worth checking.
 */
function modalPrice(skuPrices: ReadonlyMap<string, number>): { price: number; count: number } | null {
  const counts = new Map<number, number>();
  for (const price of skuPrices.values()) {
    counts.set(price, (counts.get(price) ?? 0) + 1);
  }

  let best: { price: number; count: number } | null = null;
  for (const [price, count] of [...counts.entries()].sort((a, b) => a[0] - b[0])) {
    if (best === null || count > best.count) best = { price, count };
  }
  return best;
}

/** Outliers per retailer, in a stable order so the reasons never shuffle between runs. */
function groupByRetailer(outliers: readonly PriceOutlier[]): Map<Retailer, PriceOutlier[]> {
  const grouped = new Map<Retailer, PriceOutlier[]>();
  for (const outlier of outliers) {
    const bucket = grouped.get(outlier.retailer) ?? [];
    bucket.push(outlier);
    grouped.set(outlier.retailer, bucket);
  }
  return new Map([...grouped.entries()].sort((a, b) => a[0].localeCompare(b[0])));
}

/** `0.85` -> `"85%"`. Reasons are read by a human in a terminal, so keep them short. */
function formatPercent(share: number): string {
  return `${roundTo(share * 100, 1)}%`;
}
