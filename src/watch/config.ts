import type { ExtractedField } from '../core/types.js';

/**
 * Every number the watchers are allowed to make a decision with.
 *
 * Nothing in `drift-watcher.ts` or `plausibility.ts` compares against a literal. A threshold that
 * lives inline is a threshold nobody can tune, justify, or put in the README table, and this
 * project reports its false-alarm rate next to its catch rate, so each of these numbers is an
 * argument we have to be able to defend out loud.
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
   * run, not "normal". Below this we behave exactly as we do at cold start, silent.
   */
  readonly minBaselineSamples: number;

  // ---------------------------------------------------------------------------------------
  // Row-count collapse
  // ---------------------------------------------------------------------------------------

  /**
   * Baseline mean row count below which the row-count rule is switched off entirely.
   *
   * Default 5: on a handful of rows every proportional rule is noise, losing 2 of 4 SKUs is a
   * 50% "collapse" and also a completely ordinary night. The real corpus runs 40–60 SKUs, so
   * this only ever disables the rule on toy collectors.
   */
  readonly minBaselineMeanRows: number;

  /**
   * Share of the baseline mean that may disappear before we call it a collapse.
   *
   * Default 0.4: one of the three retailers going dark for a night costs ~33% of the rows and
   * must NOT fire. That is a slow page, not a broken selector. 40% clears that case with room
   * to spare while still catching the real shape of a layout break, where the number goes to
   * zero or near it.
   */
  readonly maxDropRatio: number;

  /**
   * Standard deviations below the baseline mean before the statistical arm of the rule trips.
   *
   * Default 3: ~99.7% of ordinary nights sit inside it for anything vaguely normal. Used as a
   * *second opinion*, never alone, on a stable nightly run stdDev collapses toward 0 and a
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
   * was slow" apart from "one site's discovery broke". Both cost ~33% of the rows, which is why
   * `maxDropRatio` has to stay loose enough to sleep through them. Per retailer the second event
   * has a shape of its own: the count goes to zero, and the buyer opens the board to a **blank
   * column**.
   *
   * So this rule is scoped to exactly that shape. A retailer's own count is a third of the sample
   * and swings harder than the total, 15 rows one night and 11 the next is an ordinary slow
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
   * case the status poller sleeps through, refusing to call it on night one would hand back the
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
   * Default 4: kills the "1 of 9 rows" spike outright. A genuine extraction break is systematic,
   * it takes out the field across the corpus, not on a single SKU whose page is genuinely odd.
   */
  readonly minNullRowsToTrip: number;

  /**
   * Absolute margin, in rate points, that an observed null rate must exceed its baseline by.
   *
   * Default 0.30, used for any field without an override. On a 40-SKU corpus that is 12 extra
   * SKUs losing the field on the same night, which no ordinary churn produces.
   */
  readonly defaultNullRateMargin: number;

  /**
   * Per-field overrides for `defaultNullRateMargin`. Fields absent here use the default.
   *
   * - `price` **0.20**. Every listed PDP on all three retailers shows a selling price. A null
   *   price is an extraction failure essentially every time, so this is the tightest threshold
   *   in the file. It is also the field the board exists to display.
   * - `title` **0.20**, same argument: a PDP without a title is a page we failed to read, not a
   *   product without a name.
   * - `inStock` **0.45**, permissive. The stock badge is the most markup-volatile element on
   *   these pages (it changes shape between in-stock, sold-out, and pre-order), so a moderate
   *   swing in "we could not determine stock" is ordinary. Note that going *out of stock* sets
   *   `false`, not `null`, so ordinary out-of-stock churn cannot trip this at all.
   * - `currency`, no override; the default 0.30 applies. It is a static string on the page, but
   *   it is usually extracted from the same node as the price, so it tends to go null *with*
   *   price. Tightening it would mostly double-count a break `price` already caught.
   * - `listPrice`, **no entry, on purpose, and none should be added.** It is listed in
   *   `SEMANTICALLY_OPTIONAL_FIELDS` and is skipped by the null-rate rule entirely, so a margin
   *   here would be a dead number implying a rule that does not run. See the comment on
   *   `checkNullRateSpikes` for the reasoning and for the blind spot it costs us.
   */
  readonly fieldNullRateMargin: Readonly<Record<string, number>>;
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

// =========================================================================================
// Value plausibility
// =========================================================================================

/**
 * Every number the value-plausibility watcher is allowed to make a decision with.
 *
 * Same discipline as `DriftConfig`, and a sharper version of the same fear. The null-rate rules
 * decide whether a *field* is arriving; these rules pass judgement on a *number a buyer will act
 * on*. Firing on a genuine clearance would teach the buyer that the flag means nothing, and then
 * it is not there for the ₹13,939,900 that is genuinely wrong. So every default below is set at
 * the point where the honest explanation runs out, not at the point where the defect starts.
 *
 * The two numbers that carry the weight are calibrated against real captures, not intuition:
 *
 * | Measured on | Worst honest value | Threshold |
 * |---|---|---|
 * | 21-SKU live board, 19 Aug | 1.21x from the cross-retailer median | 5x |
 * | 10-night synthetic corpus | 1.07x from the cross-retailer median | 5x |
 * | 21-SKU live board, 19 Aug | 16% of one retailer's SKUs share one exact price | 50% |
 */
export interface PlausibilityConfig {
  /**
   * How far a price may sit from the median of the same product at other retailers.
   *
   * Default 5, meaning 5x above **or** 1/5th of it, and it is deliberately nowhere near tight.
   * The defect this rule exists for was a factor of **100** (`13939900` for a page reading
   * ₹1,39,399, because "digits only" in a collector description ate a decimal point), and the
   * repeated-placeholder defect beside it was off by 2.6x at worst. A rule that only speaks at
   * 5x therefore catches the first outright and is honest about only partly seeing the second.
   *
   * The reason not to tighten it is the whole argument for the rule. Retailers genuinely
   * disagree: the widest honest gap on the live 21-SKU board is Lenovo LOQ at ₹74,990 against a
   * ₹90,994 median, 1.21x, and completely real. Festive clearance on last-generation stock
   * reaches perhaps 50% off, which is 2x. Getting to 5x needs a price that is not a discount but
   * a different order of magnitude, and no promotion produces one. Anything below about 3x is
   * tuning against a sale.
   */
  readonly implausibleMultiple: number;

  /**
   * Prices, from distinct retailers, one SKU needs before any of them can be called implausible.
   *
   * Default 3, and it is doing two separate jobs.
   *
   * The obvious one: **a single peer cannot define normal.** With two prices there is no way to
   * say which of them is the odd one out, so a broken peer would convict a healthy row.
   *
   * The subtle one: it is what makes the median resistant. The comparison runs against the median
   * of the whole cross-retailer group *including the row under test*, not against a median of
   * peers alone. With three prices that survives one being 100x. The median is the middle value,
   * which is still one of the two honest ones. Where a two-peer mean or a peers-only median of
   * `{139490, 8699000}` would be dragged to 4.4 million and then convict the *correct* price.
   *
   * The cost is a stated blind spot: a SKU stocked at only two of the three retailers is never
   * checked. On the live board that is 4 of 21 SKUs.
   */
  readonly minCrossRetailerPrices: number;

  /**
   * Share of one retailer's distinct SKUs that may carry the same exact price before we call it a
   * placeholder rather than a catalogue.
   *
   * Default 0.5. This is a different failure shape from an outlier and needs its own rule:
   * Vijay Sales hard-codes ₹86,990 beside "Lorem ipsum" in a best-sellers widget on every page
   * including its 404, ahead of the real price in the DOM, so a positional selector returns that
   * one number for every SKU. Each individual value is plausible, ₹86,990 is a real laptop price
   *, and against the cross-retailer median most of them are inside 5x. Only the *repetition* is
   * impossible.
   *
   * Identical prices across SKUs are not by themselves suspicious, which is why the bar is this
   * high: on the live board the three MacBook Air M5 colour variants carry one identical price at
   * every retailer, 15-16% of each catalogue. Half of a catalogue at one exact rupee value is
   * three times that and has no honest reading left.
   */
  readonly maxRepeatedPriceShare: number;

  /**
   * Distinct priced SKUs a retailer needs before the repeated-price rule runs on it at all.
   *
   * Default 8, matching `minRowsForNullRateCheck` for the same reason: below it the share is
   * dominated by the sample size rather than by the catalogue. Two SKUs, both a MacBook Air at
   * one price, is a 100% "placeholder" and also an ordinary Tuesday.
   */
  readonly minDistinctSkusForRepeatCheck: number;
}

/** The defaults. Every number above carries the argument for its value. */
export const DEFAULT_PLAUSIBILITY_CONFIG: PlausibilityConfig = {
  implausibleMultiple: 5,
  minCrossRetailerPrices: 3,
  maxRepeatedPriceShare: 0.5,
  minDistinctSkusForRepeatCheck: 8,
};

/** Fold a partial override onto the defaults. Flat, so a plain spread is the whole merge. */
export function resolvePlausibilityConfig(
  overrides?: Partial<PlausibilityConfig>,
): PlausibilityConfig {
  return { ...DEFAULT_PLAUSIBILITY_CONFIG, ...overrides };
}

// =========================================================================================
// Staleness: tonight's rows against last night's
// =========================================================================================

/**
 * Every number the freshness watcher is allowed to make a decision with.
 *
 * There are only two, and the interesting one is set to zero. The rule this configures is the
 * narrowest in the file, and it has to be: the failure it looks for, a cached or not-found
 * template served with HTTP 200, returning the previous capture verbatim. Is *also what a very
 * quiet night looks like*. Everything hangs on the distinction between "barely moved" and "did
 * not move at all", so the threshold sits exactly on it.
 *
 * Calibrated against every consecutive pair of captures we hold, not against intuition:
 *
 * | Measured on | Consecutive pairs | Lowest value distance seen |
 * |---|---|---|
 * | 10-night synthetic corpus (~49 rows/night) | 9 | 0.989 |
 * | Held-out Croma archive, pre-migration real captures | 11 | 1.000 |
 *
 * A real retail catalogue moves *something* on every row between captures: a price by a few
 * rupees, a stock badge, a promotion starting. The failure moves nothing. There is no ordinary
 * night anywhere in the corpus within 0.98 of it.
 */
export interface StalenessConfig {
  /**
   * Rows both captures must carry before their distance is computed at all.
   *
   * Default 8, matching `minRowsForNullRateCheck` for the same reason: below it the measure is
   * dominated by sample size rather than by the page. Two rows that both held still is a
   * "100% repeat" and also a completely ordinary Tuesday. It is also what keeps this rule out of
   * the empty-snapshot case, zero rows against zero rows is a perfect repeat by arithmetic, and
   * that break belongs to the row-count rule, which already fires on it.
   */
  readonly minComparableRows: number;

  /**
   * Value distance at or below which tonight's capture is called a repeat of the previous one.
   *
   * **Default 0, and exactly zero is the decision rather than a placeholder.** The distance is a
   * Jaccard distance over value digests (see `valueDistance`), so on a ~50-row board a *single*
   * row changing a single measured field scores about 0.04. A threshold of zero therefore means:
   * if anything at all moved anywhere on the board, this watcher says nothing. It speaks only for
   * the total repeat.
   *
   * What exactly-zero change means for a real board, stated plainly, because the rule is only as
   * good as this claim: it is not that *no* field may hold still. Most of them do, `title` and
   * `currency` are the same string every night, and on the price board they are supposed to be.
   * The digest is over every field the schema declares, and it only takes one of them to move on
   * one row. What is being asserted is that a live catalogue has a *movement surface*, here
   * `price`, `listPrice` and `inStock`, and that between two captures of it, at least one cell
   * of that surface changes. Both corpora say it changes on ~99% of rows. If a domain has no such
   * surface: every declared field static between captures by nature. This watcher is wrong for
   * it and will fire every night. That is a property of the domain, and the schema is where a
   * domain declares itself, so it is checkable rather than a matter of hope.
   *
   * The cost of zero, also stated: a *partial* repeat is missed. A cache that serves last night's
   * page for two thirds of the board while the rest updates scores ~0.33 and this rule sleeps
   * through it. Raising the threshold to reach it would run straight into the quiet-night case it
   * exists to be separated from, so the partial repeat stays uncovered rather than being covered
   * by a number nobody could defend. On the shipped board each retailer is its own collector with
   * its own store and its own baseline, so the common shape of that failure, one retailer's
   * column frozen, arrives here as a whole-capture repeat anyway.
   */
  readonly maxRepeatDistance: number;
}

/** The defaults. Every number above carries the argument for its value. */
export const DEFAULT_STALENESS_CONFIG: StalenessConfig = {
  minComparableRows: 8,
  maxRepeatDistance: 0,
};

/** Fold a partial override onto the defaults. Flat, so a plain spread is the whole merge. */
export function resolveStalenessConfig(overrides?: Partial<StalenessConfig>): StalenessConfig {
  return { ...DEFAULT_STALENESS_CONFIG, ...overrides };
}

// =========================================================================================
// Expiry: what the rows themselves say about how old they are
// =========================================================================================

/**
 * Every number the expiry watcher is allowed to make a decision with.
 *
 * This is the only rule in the file that needs **no history**: it reads each row's own validity
 * end (`validThrough` on the job board, wherever the schema declares one via
 * `DriftSchema.expiryField`) against tonight's capture time. A listing whose window has closed
 * while the page still serves it is evidence about the age of the bytes from a single capture,
 * which is exactly the proof the freshness rule needs a prior capture to assemble.
 *
 * The difficulty is not catching the stale board; it is staying silent on the live one. Boards
 * purge lazily: a posting whose `validThrough` passed yesterday while it is still listed is an
 * ordinary Tuesday on Dice and Built In, so firing on *any* expired row cries wolf within a week
 * and gets switched off. Both numbers below are set to keep that week from happening.
 */
export interface ExpiryConfig {
  /**
   * Dated rows a snapshot needs before the expiry share means anything at all.
   *
   * Default 8, matching `minComparableRows` and `minRowsForNullRateCheck` for the same reason:
   * below it the statistic is dominated by sample size rather than by the page. One dated row
   * whose window closed is a 100% "stale board" and also nothing of the kind. It is also what
   * keeps the rule out of boards that publish no expiries at all (Wellfound never does): zero
   * dated rows is "cannot run", never "all clear" dressed up as a measurement.
   */
  readonly minDatedRows: number;

  /**
   * Share of dated rows whose validity must have ended before this capture speaks.
   *
   * **Default 1, meaning every single dated row, and that is deliberately the strictest reading.**
   * A live job board always has openings whose windows are open; every advertised window having
   * lapsed at once has no honest reading except that these bytes predate their own expiry stamps,
   * which is the cached-template shape with HTTP 200.
   *
   * The tradeoff, stated because it is real: a partial cache, last week's page for some boards and
   * tonight's for others, mixes expired and open windows and sleeps through here. Lowering the
   * number buys coverage of that shape at exactly the price of firing on ordinary purge lag, the
   * false alarm this rule exists never to raise. The partial repeat on schemas without an expiry
   * field stays owned by `row-freshness`, which compares against the previous capture and pays for
   * its coverage with history; this rule pays with none, and a zero-history signal cannot afford
   * ambiguity about what "expired" adds up to.
   *
   * The date comparison underneath is strict less-than against `capturedAt`, **zero grace**. A
   * date-only `validThrough` parses as midnight UTC of its day, so a posting expiring today reads
   * as expired by early morning; granting a grace window would silently widen tolerance toward
   * the very staleness being detected. The share threshold above is where tolerance belongs,
   * not the clock.
   */
  readonly expiredShareToFire: number;
}

/** The defaults. Every number above carries the argument for its value. */
export const DEFAULT_EXPIRY_CONFIG: ExpiryConfig = {
  minDatedRows: 8,
  expiredShareToFire: 1,
};

/** Fold a partial override onto the defaults. Flat, so a plain spread is the whole merge. */
export function resolveExpiryConfig(overrides?: Partial<ExpiryConfig>): ExpiryConfig {
  return { ...DEFAULT_EXPIRY_CONFIG, ...overrides };
}
