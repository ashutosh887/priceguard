import type { ExtractedField } from '../core/types.js';

/**
 * Every number the drift watcher is allowed to make a decision with.
 *
 * Nothing in `drift-watcher.ts` compares against a literal. A threshold that lives inline is a
 * threshold nobody can tune, justify, or put in the README table — and this project reports its
 * false-alarm rate next to its catch rate, so each of these numbers is an argument we have to be
 * able to defend out loud.
 *
 * The bias throughout is **toward silence**. A detector that catches every break by shouting
 * every night is worse than the status poller it replaces.
 */
export interface DriftConfig {
  // ---------------------------------------------------------------------------------------
  // History
  // ---------------------------------------------------------------------------------------

  /**
   * Snapshots a baseline must summarise before its statistics are trusted.
   *
   * Default 3: a mean and a standard deviation over one or two nightly runs describe the last
   * run, not "normal". Below this we behave exactly as we do at cold start — silent.
   */
  readonly minBaselineSamples: number;

  // ---------------------------------------------------------------------------------------
  // Row-count collapse
  // ---------------------------------------------------------------------------------------

  /**
   * Baseline mean row count below which the row-count rule is switched off entirely.
   *
   * Default 5: on a handful of rows every proportional rule is noise — losing 2 of 4 SKUs is a
   * 50% "collapse" and also a completely ordinary night. The real corpus runs 40–60 SKUs, so
   * this only ever disables the rule on toy collectors.
   */
  readonly minBaselineMeanRows: number;

  /**
   * Share of the baseline mean that may disappear before we call it a collapse.
   *
   * Default 0.4: one of the three retailers going dark for a night costs ~33% of the rows and
   * must NOT fire — that is a slow page, not a broken selector. 40% clears that case with room
   * to spare while still catching the real shape of a layout break, where the number goes to
   * zero or near it.
   */
  readonly maxDropRatio: number;

  /**
   * Standard deviations below the baseline mean before the statistical arm of the rule trips.
   *
   * Default 3: ~99.7% of ordinary nights sit inside it for anything vaguely normal. Used as a
   * *second opinion*, never alone — on a stable nightly run stdDev collapses toward 0 and a
   * z-score alone would fire on a single missing SKU. See `rowCountFloor`.
   */
  readonly rowCountZScore: number;

  /**
   * Share of a *single retailer's* baseline mean that may disappear before that retailer alone
   * counts as collapsed.
   *
   * Default 0.9, and deliberately a far larger drop than the 40% the run-total rule asks for.
   *
   * The two rules answer different questions. A whole-run count genuinely cannot tell "one site
   * was slow" apart from "one site's discovery broke" — both cost ~33% of the rows, which is why
   * `maxDropRatio` has to stay loose enough to sleep through them. Per retailer the second event
   * has a shape of its own: the count goes to zero, and the buyer opens the board to a **blank
   * column**.
   *
   * So this rule is scoped to exactly that shape. A retailer's own count is a third of the sample
   * and swings harder than the total — 15 rows one night and 11 the next is an ordinary slow
   * night at one site, and firing on it would put us straight back in the crying-wolf business.
   * At 0.9 a retailer that normally returns ~15 rows has to come back with 1 or 0 before we
   * speak. That is discovery breaking, not a slow page.
   */
  readonly maxRetailerDropRatio: number;

  /**
   * Baseline mean below which a retailer is exempt from the per-retailer rule.
   *
   * Default 4. The board runs 40–60 SKUs across three retailers, so each normally carries 13–20
   * rows; a retailer whose baseline mean is under 4 is a long tail we barely cover, losing all of
   * it is a rounding error on the buyer's board, and a proportional rule over 3 rows is not a
   * statistic. This is also what makes a retailer that has *always* been absent unable to fire:
   * 0 rows against a baseline mean of 0 is not news, it is the status quo.
   */
  readonly minRetailerBaselineMeanRows: number;

  /**
   * Whether an empty snapshot that reached `ready` fires even with no baseline at all.
   *
   * Default true, and it is the one place cold start is allowed to speak. Every other rule here
   * is a comparison against history and is meaningless without it; "the run reported success and
   * returned nothing" is not a comparison. It needs no history to be wrong, and it is the exact
   * case the status poller sleeps through — refusing to call it on night one would hand back the
   * whole thesis to protect a rule that exists to suppress *statistical* noise.
   */
  readonly fireOnEmptyReadyWithoutBaseline: boolean;

  // ---------------------------------------------------------------------------------------
  // Per-field null-rate spike
  // ---------------------------------------------------------------------------------------

  /**
   * Rows a snapshot needs before any null rate is computed at all.
   *
   * Default 8: below this, one null moves the observed rate by more than 12 points and the
   * statistic is dominated by sample size rather than by the page. Small snapshots are protected
   * further by `minNullRowsToTrip`.
   */
  readonly minRowsForNullRateCheck: number;

  /**
   * Rows that must actually be null before a field can trip, whatever the rate says.
   *
   * Default 4: kills the "1 of 9 rows" spike outright. A genuine extraction break is systematic —
   * it takes out the field across the corpus, not on a single SKU whose page is genuinely odd.
   */
  readonly minNullRowsToTrip: number;

  /**
   * Absolute margin, in rate points, that an observed null rate must exceed its baseline by.
   *
   * Default 0.30 — used for any field without an override. On a 40-SKU corpus that is 12 extra
   * SKUs losing the field on the same night, which no ordinary churn produces.
   */
  readonly defaultNullRateMargin: number;

  /**
   * Per-field overrides for `defaultNullRateMargin`. Fields absent here use the default.
   *
   * - `price` **0.20** — every listed PDP on all three retailers shows a selling price. A null
   *   price is an extraction failure essentially every time, so this is the tightest threshold
   *   in the file. It is also the field the board exists to display.
   * - `title` **0.20** — same argument: a PDP without a title is a page we failed to read, not a
   *   product without a name.
   * - `inStock` **0.45** — permissive. The stock badge is the most markup-volatile element on
   *   these pages (it changes shape between in-stock, sold-out, and pre-order), so a moderate
   *   swing in "we could not determine stock" is ordinary. Note that going *out of stock* sets
   *   `false`, not `null`, so ordinary out-of-stock churn cannot trip this at all.
   * - `currency` — no override; the default 0.30 applies. It is a static string on the page, but
   *   it is usually extracted from the same node as the price, so it tends to go null *with*
   *   price. Tightening it would mostly double-count a break `price` already caught.
   * - `listPrice` — **no entry, on purpose, and none should be added.** It is listed in
   *   `SEMANTICALLY_OPTIONAL_FIELDS` and is skipped by the null-rate rule entirely, so a margin
   *   here would be a dead number implying a rule that does not run. See the comment on
   *   `checkNullRateSpikes` for the reasoning and for the blind spot it costs us.
   */
  readonly fieldNullRateMargin: Readonly<Partial<Record<ExtractedField, number>>>;
}

/** The defaults. Every number above carries the argument for its value. */
export const DEFAULT_DRIFT_CONFIG: DriftConfig = {
  minBaselineSamples: 3,
  minBaselineMeanRows: 5,
  maxDropRatio: 0.4,
  rowCountZScore: 3,
  maxRetailerDropRatio: 0.9,
  minRetailerBaselineMeanRows: 4,
  fireOnEmptyReadyWithoutBaseline: true,
  minRowsForNullRateCheck: 8,
  minNullRowsToTrip: 4,
  defaultNullRateMargin: 0.3,
  fieldNullRateMargin: {
    price: 0.2,
    title: 0.2,
    inStock: 0.45,
    // No `listPrice`: the field is excluded from the null-rate rule, not merely tolerated.
  },
};

/**
 * Fold a partial override onto the defaults.
 *
 * `fieldNullRateMargin` is merged key by key rather than replaced, so overriding the margin for
 * one field does not silently drop the justified defaults for the other four.
 */
export function resolveDriftConfig(overrides?: Partial<DriftConfig>): DriftConfig {
  return {
    ...DEFAULT_DRIFT_CONFIG,
    ...overrides,
    fieldNullRateMargin: {
      ...DEFAULT_DRIFT_CONFIG.fieldNullRateMargin,
      ...overrides?.fieldNullRateMargin,
    },
  };
}
