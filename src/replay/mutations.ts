/**
 * The staged-break catalogue.
 *
 * The detector reads *extracted rows*, never live pages, so a break can be staged by editing
 * a stored snapshot instead of by breaking a real website. Each entry below models a failure
 * shape taken from the real failure surface (see `docs/reference/failure-surface.md`), and
 * carries ground truth in `breaking`: should a correct detector fire on this, yes or no?
 *
 * The non-breaking half is not filler. It is the only way to measure a false-alarm rate, and
 * a catch rate without one is the number that gets a submission killed.
 *
 * Every mutation is pure: it deep-clones the input and returns a new snapshot.
 */

import type { JobRow } from '../core/domains.js';
import type { Mutation, ProductRow, Retailer, Snapshot } from '../core/types.js';
import { createRng, mixSeed, pickIndices, pickOne, type Rng } from './rng.js';

/** Used when a caller does not supply one. Fixed so `MUTATIONS[i].apply(s)` is reproducible. */
export const DEFAULT_SEED = 20260818;

/**
 * A `Mutation` that also accepts an explicit seed, and, for the failures that are only definable
 * relative to last night, the capture before the one being staged on.
 *
 * `core.Mutation.apply(snapshot)` has neither parameter by design: watchers and the store never
 * need a seed, and nothing outside this harness stages anything. So the contract is widened here
 * rather than in the shared vocabulary, and it `extends Mutation` so "every `ReplayMutation` is a
 * valid `Mutation`" is checked by the compiler instead of asserted in a comment.
 *
 * Generic over the row type since the job-board catalogue arrived: its mutations edit
 * `validThrough`, which exists only on `JobRow`, so a price-board snapshot handed to one of them
 * is now a compile error rather than a silent no-op staged under a break's name.
 */
export interface ReplayMutation<TRow = ProductRow> extends Mutation<TRow> {
  applySeeded(snapshot: Snapshot<TRow>, seed: number): Snapshot<TRow>;
  /**
   * Stages the failure using the capture immediately before `snapshot` in the same collector's
   * chronology. Present **only** on mutations that need it, a capability to probe for, exactly as
   * `applySeeded` is, rather than a parameter every mutation has to ignore.
   */
  applyWithPrior?(snapshot: Snapshot<TRow>, prior: Snapshot<TRow>, seed: number): Snapshot<TRow>;
  /** True when there is no honest way to stage this mutation without the previous capture. */
  readonly needsPrior?: boolean;
}

interface MutationSpec<TRow> {
  id: string;
  description: string;
  breaking: boolean;
  /** Edits a fresh clone in place. Purity is guaranteed by the caller, not by the spec. */
  edit?(draft: Snapshot<TRow>, rng: Rng): void;
  /**
   * Edits a fresh clone using the previous capture. Mutually exclusive with `edit`, and declaring
   * it is what makes the mutation prior-relative: it can then only be staged where that capture
   * exists, and the harness refuses rather than quietly staging something else.
   */
  editWithPrior?(draft: Snapshot<TRow>, prior: Snapshot<TRow>, rng: Rng): void;
}

function defineMutation<TRow = ProductRow>(spec: MutationSpec<TRow>): ReplayMutation<TRow> {
  const needsPrior = spec.editWithPrior !== undefined;

  const stage = (snapshot: Snapshot<TRow>, prior: Snapshot<TRow> | null, seed: number): Snapshot<TRow> => {
    const draft = structuredClone(snapshot);
    const rng = createRng(mixSeed(seed, snapshot.snapshotId, spec.id));
    if (spec.editWithPrior !== undefined) {
      if (prior === null) {
        throw new Error(
          `Mutation ${spec.id} stages a failure defined against the previous capture, so it ` +
            'cannot be applied without one. Pass it: applyMutation(snapshot, mutation, seed, prior).',
        );
      }
      spec.editWithPrior(draft, prior, rng);
    } else {
      spec.edit?.(draft, rng);
    }
    draft.snapshotId = `${snapshot.snapshotId}~${spec.id}`;
    draft.provenance = {
      derivedFrom: snapshot.snapshotId,
      mutation: spec.id,
      expectBreak: spec.breaking,
    };
    return draft;
  };

  return {
    id: spec.id,
    description: spec.description,
    breaking: spec.breaking,
    needsPrior,
    apply: (snapshot) => stage(snapshot, null, DEFAULT_SEED),
    applySeeded: (snapshot, seed) => stage(snapshot, null, seed),
    ...(needsPrior
      ? { applyWithPrior: (snapshot: Snapshot<TRow>, prior: Snapshot<TRow>, seed: number) => stage(snapshot, prior, seed) }
      : {}),
  };
}

/** Retailers present, in a stable order so seeded picks are reproducible. */
function retailersIn(snapshot: Snapshot): Retailer[] {
  return [...new Set(snapshot.rows.map((row) => row.retailer))].sort();
}

function setOnEveryRow<K extends keyof ProductRow>(
  draft: Snapshot,
  field: K,
  value: ProductRow[K],
): void {
  for (const row of draft.rows) row[field] = value;
}

/** Rounded to whole rupees, prices in this domain are integers, and the store keeps them so. */
function movePrice(price: number, fraction: number): number {
  return Math.max(1, Math.round(price * (1 + fraction)));
}

// ---------------------------------------------------------------------------
// BREAKING: a correct detector must fire.
// ---------------------------------------------------------------------------

/**
 * The classic: a retailer renamed the price class and the selector matches nothing.
 * The job still reports `ready`. Status polling sleeps straight through it.
 */
const selectorMovedPrice = defineMutation({
  id: 'selector-moved-price',
  description: 'price null on every row (price selector no longer matches)',
  breaking: true,
  edit: (draft) => setOnEveryRow(draft, 'price', null),
});

/**
 * One of the three sites redesigned overnight. Two thirds of the board is still perfect,
 * which is exactly why a whole-run null rate can be too blunt on its own.
 */
const selectorMovedPartial = defineMutation({
  id: 'selector-moved-partial',
  description: 'price null on one retailer only (single-site redesign)',
  breaking: true,
  edit: (draft, rng) => {
    const target = pickOne(rng, retailersIn(draft));
    if (target === undefined) return;
    for (const row of draft.rows) {
      if (row.retailer === target) row.price = null;
    }
  },
});

/**
 * The honest one. The selector drifted onto the struck-through MRP, so `price` is non-null,
 * plausible, and wrong. A buyer acts on a number that is 10-25% too high.
 *
 * Null-rate drift alone CANNOT catch this. It is in the catalogue precisely so the report
 * shows our own blind spot instead of hiding it. (FINAL.md §1 names value-plausibility drift
 * as the pivot if it turns out to matter more than we think.)
 */
const listPriceCaptured = defineMutation({
  id: 'list-price-captured',
  description: 'price holds the struck-through MRP instead of the live price',
  breaking: true,
  edit: (draft, rng) => {
    for (const row of draft.rows) {
      if (row.listPrice !== null) {
        row.price = row.listPrice;
      } else if (row.price !== null) {
        // No MRP on this page, so synthesise a plausible one: MRP sits above the live price.
        row.price = movePrice(row.price, 0.1 + rng() * 0.15);
      }
    }
  },
});

/** Currency symbol moved out of the price node. Cheap to miss, poisons any aggregate. */
const currencyVanished = defineMutation({
  id: 'currency-vanished',
  description: 'currency null on every row',
  breaking: true,
  edit: (draft) => setOnEveryRow(draft, 'currency', null),
});

/**
 * The headline case, and the whole thesis: `ready` with zero rows. Bright Data does not
 * distinguish "no rows" from "snapshot expired", and neither state raises a job error.
 */
const rowsCollapsed = defineMutation({
  id: 'rows-collapsed',
  description: 'zero rows on a still-ready snapshot',
  breaking: true,
  edit: (draft) => {
    draft.rows = [];
    draft.status = 'ready';
  },
});

/** Discovery stopped finding one retailer's PDPs, a third of the board silently disappears. */
const rowsHalved = defineMutation({
  id: 'rows-halved',
  description: "one retailer's rows disappear entirely",
  breaking: true,
  edit: (draft, rng) => {
    const target = pickOne(rng, retailersIn(draft));
    if (target === undefined) return;
    draft.rows = draft.rows.filter((row) => row.retailer !== target);
  },
});

/** Product title node moved. Rarely alone, but it is the cheapest early warning we have. */
const titleEmptied = defineMutation({
  id: 'title-emptied',
  description: 'title null on every row',
  breaking: true,
  edit: (draft) => setOnEveryRow(draft, 'title', null),
});

/**
 * The page began serving a cached or not-found template: an HTTP 200 with last night's numbers.
 * Tonight's timestamp, the previous capture's rows, so every cell on the board looks fresh and
 * every value is stale.
 *
 * **This mutation used to stage nothing.** It left the rows untouched and advanced `capturedAt` by
 * 24 hours, which relative to its own base is byte-identical to `identity`, an *ordinary* day in
 * the same catalogue. Any watcher that caught it by comparing rows had to false-alarm on
 * `identity`, and any watcher that caught it without comparing rows was reading `capturedAt`,
 * which is tuning to the mutation rather than to the failure. It scored 0/10 for both detectors
 * and was reported as a blind spot; the blind spot was real, but this was not the evidence for it.
 *
 * So it now genuinely repeats: the previous capture's rows are copied in wholesale, and the staged
 * snapshot keeps its base's own `capturedAt`, which is already one nightly run after the capture
 * it is repeating. That is the failure, stated the way the store would hold it, and it is why this
 * is the one mutation in the catalogue that cannot be staged on the oldest capture in a series.
 */
const staleRepeat = defineMutation({
  id: 'stale-repeat',
  description: "rows repeat the previous capture verbatim (a cached template served with HTTP 200)",
  breaking: true,
  editWithPrior: (draft, prior) => {
    // Tonight's timestamp is left exactly as the base had it. The rows are last night's.
    draft.rows = structuredClone(prior.rows);
  },
});

// ---------------------------------------------------------------------------
// BREAKING, AND OBSERVED LIVE ON 19 AUG, held apart from the catalogue above.
//
// These two are staged from defects that actually happened, on the first real
// captures, rather than from the failure surface we reasoned our way to. They
// are kept in their own list for one reason: the null-rate detector's score
// was pre-registered at 60/80 over the catalogue above, and quietly growing
// its denominator is exactly the move the pre-registration exists to prevent.
// So `MUTATIONS` is frozen, these live in `PLAUSIBILITY_MUTATIONS`, and the
// replay reports the two sets on separate lines.
//
// Both share a shape the null-rate statistic is structurally blind to: every
// row arrives, every field is populated, the job reports `ready`, and the
// values are wrong. Both are scoped to ONE retailer, because that is how they
// occurred: one collector per retailer, and one collector's description was
// at fault. A mutation that scaled all three would move the cross-retailer
// median with them and be undetectable by any method, which would be staging a
// break nobody could catch and calling it a test.
// ---------------------------------------------------------------------------

/**
 * Reliance Digital, 19 Aug: every price 100x too large.
 *
 * `13939900` for a page reading ₹1,39,399. `offers.price` is the string `"139399.00"` and our
 * collector description said "digits only", so the decimal point was eaten. Nineteen rows, all
 * wrong, all self-consistent, zero nulls, job green. `list_price` went with it, so even the
 * internal price-vs-MRP relationship still looked sane.
 *
 * Healed the same night, `docs/notes/collectors.md`, and staged here so the shape stays in the
 * corpus rather than living only in a war story.
 */
const priceScaled100x = defineMutation({
  id: 'price-scaled-100x',
  description: "one retailer's prices are 100x too large (a decimal point was eaten)",
  breaking: true,
  edit: (draft, rng) => {
    const target = pickOne(rng, retailersIn(draft));
    if (target === undefined) return;
    for (const row of draft.rows) {
      if (row.retailer !== target) continue;
      if (row.price !== null) row.price *= 100;
      // The real defect scaled both fields, which is what made it look internally consistent.
      if (row.listPrice !== null) row.listPrice *= 100;
    }
  },
});

/**
 * Vijay Sales, 19 Aug: one hard-coded price returned for the whole catalogue.
 *
 * ₹86,990 sits beside "Lorem ipsum dolor sit amet" in a best-selling widget on every PDP,
 * including the 404, and it is the *first* rupee value in the DOM, ahead of the real price. A
 * positional selector returns it for all 20 SKUs.
 *
 * The placeholder is set to the retailer's own **median** price rather than to a literal, which
 * makes this the hardest version of the case rather than the easiest: the repeated value is by
 * construction a real, plausible price for this catalogue, so the cross-retailer outlier rule
 * sees very little and the repetition rule has to do the work. That mirrors the live defect,
 * where ₹86,990 was a genuine laptop price sitting inside 5x of most of the board.
 */
const placeholderPriceRepeated = defineMutation({
  id: 'placeholder-price-repeated',
  description: "one retailer returns a single hard-coded price for every SKU",
  breaking: true,
  edit: (draft, rng) => {
    const target = pickOne(rng, retailersIn(draft));
    if (target === undefined) return;

    const prices = draft.rows
      .filter((row) => row.retailer === target && row.price !== null)
      .map((row) => row.price as number)
      .sort((a, b) => a - b);
    const placeholder = prices[Math.floor(prices.length / 2)];
    if (placeholder === undefined) return;

    for (const row of draft.rows) {
      if (row.retailer === target && row.price !== null) row.price = placeholder;
    }
  },
});

// ---------------------------------------------------------------------------
// NON-BREAKING: an ordinary day. A detector that fires here is crying wolf.
// ---------------------------------------------------------------------------

/** Prices move a few percent overnight. This is the most common ordinary day there is. */
const ordinaryPriceMoves = defineMutation({
  id: 'ordinary-price-moves',
  description: 'small +/-5% price moves on a seeded subset of rows',
  breaking: false,
  edit: (draft, rng) => {
    for (const row of draft.rows) {
      const affected = rng() < 0.4;
      const delta = (rng() - 0.5) * 0.1;
      if (affected && row.price !== null) row.price = movePrice(row.price, delta);
    }
  },
});

/** Stock flips constantly on Indian electronics retail. Never a break. */
const stockChurn = defineMutation({
  id: 'stock-churn',
  description: 'inStock flips on a minority of rows',
  breaking: false,
  edit: (draft, rng) => {
    for (const row of draft.rows) {
      const affected = rng() < 0.2;
      if (affected && row.inStock !== null) row.inStock = !row.inStock;
    }
  },
});

/** A SKU or two goes end-of-life. Row count dips slightly; nothing is wrong. */
const discontinuedSku = defineMutation({
  id: 'discontinued-sku',
  description: 'one or two rows drop out (end-of-life SKUs)',
  breaking: false,
  edit: (draft, rng) => {
    const dropCount = 1 + Math.floor(rng() * 2);
    const dropped = pickIndices(rng, draft.rows.length, dropCount);
    draft.rows = draft.rows.filter((_row, index) => !dropped.has(index));
  },
});

/**
 * The trap, and the reason this catalogue exists.
 *
 * Nothing is on sale today, so the struck-through MRP is simply absent from the page and
 * `listPrice` is legitimately null on most rows. A naive whole-snapshot null-rate detector
 * fires here. A false alarm on a completely healthy run. The drift watcher has to survive it.
 */
const noDiscountToday = defineMutation({
  id: 'no-discount-today',
  description: 'listPrice null on most rows (nothing on sale) while price holds',
  breaking: false,
  edit: (draft, rng) => {
    for (const row of draft.rows) {
      if (rng() < 0.8) row.listPrice = null;
    }
  },
});

/**
 * The trap for the plausibility signal, and the reason its threshold is 5x rather than 20%.
 *
 * One retailer clears last-generation stock at 50-65% off. Every price it returns is real, the
 * buyer genuinely wants to see it, and it is the single most valuable row on the morning board.
 * A detector that calls this a defect gets switched off within a week, and then it is not there
 * for the 100x.
 *
 * 65% off is 2.9x from the cross-retailer median, the deepest discount this domain plausibly
 * produces, and still comfortably inside the threshold.
 */
const clearanceAtOneRetailer = defineMutation({
  id: 'clearance-at-one-retailer',
  description: 'one retailer clears stock at 50-65% off (a real sale, not a defect)',
  breaking: false,
  edit: (draft, rng) => {
    const target = pickOne(rng, retailersIn(draft));
    if (target === undefined) return;
    for (const row of draft.rows) {
      if (row.retailer !== target || row.price === null) continue;
      row.price = movePrice(row.price, -(0.5 + rng() * 0.15));
    }
  },
});

/**
 * The trap the cross-retailer join itself creates.
 *
 * `seeds/skus.json` matches SKUs on the OEM model code in the slug, disambiguated by RAM and
 * storage. Get one wrong and a 16GB/512GB machine is compared against a 32GB/2TB one, which is a
 * genuine ~2x gap between two entirely correct prices. That is a bad row in our join table, not
 * a broken scraper, and healing the collector over it would be worse than useless.
 *
 * Staged on a single SKU because that is how a join error occurs, one line of the table, not
 * the whole retailer.
 */
const joinedConfigMismatch = defineMutation({
  id: 'joined-config-mismatch',
  description: 'one SKU is joined to a higher-spec variant at one retailer (~2x, both correct)',
  breaking: false,
  edit: (draft, rng) => {
    const candidates = draft.rows.filter((row) => row.price !== null);
    const picked = pickOne(rng, candidates);
    if (picked === undefined || picked.price === null) return;
    picked.price = movePrice(picked.price, 0.9 + rng() * 0.3);
    if (picked.listPrice !== null) picked.listPrice = movePrice(picked.listPrice, 0.9);
  },
});

/** The control: a real capture, replayed untouched. Any fire here is a pure false alarm. */
const identity = defineMutation({
  id: 'identity',
  description: 'unchanged capture (control)',
  breaking: false,
  edit: () => {
    // Intentionally empty.
  },
});

/**
 * The pre-registered catalogue, **frozen.**
 *
 * Eight breaking shapes and five ordinary ones. Over the ten-night corpus that is the 79 breaks
 * and 50 ordinary trials the null-rate detector's headline number was registered against, before
 * any of it was measured. Adding an entry here silently redefines that denominator, which is the
 * precise thing the pre-registration exists to stop, so new shapes go in
 * `PLAUSIBILITY_MUTATIONS`, `STALENESS_MUTATIONS` or `EXPIRY_MUTATIONS` instead and are reported on their own line.
 *
 * 79 rather than 80 because `stale-repeat` is prior-relative: it cannot be staged on the oldest
 * capture in a series, so it contributes nine trials to a ten-capture corpus and the table's
 * TRIALS column says so per row. That is the cost of the mutation staging the failure it names
 * instead of staging nothing. The number moved by one trial, and it is now a trial that means
 * something.
 *
 * Ordered breaking-first so the printed table reads top-to-bottom as
 * "what must be caught" then "what must be ignored".
 */
export const MUTATIONS: ReplayMutation<ProductRow>[] = [
  selectorMovedPrice,
  selectorMovedPartial,
  listPriceCaptured,
  currencyVanished,
  rowsCollapsed,
  rowsHalved,
  titleEmptied,
  staleRepeat,
  ordinaryPriceMoves,
  stockChurn,
  discontinuedSku,
  noDiscountToday,
  identity,
];

/**
 * The staleness shape, scored as its own block for the same reason the two above are.
 *
 * One entry, and it is already in `MUTATIONS`. It has been in the frozen catalogue since before
 * any of this was measured, as a break both pre-registered watchers miss, and it stays there
 * missed. What is new is a watcher that catches it, and the honest place to show that is a block
 * with its own denominators: `row-freshness` scored against the ordinary days, beside the three
 * watchers that are structurally blind to the condition. Moving the mutation out of `MUTATIONS`
 * would have raised the pre-registered catch rate by deleting a failure, which is the one move the
 * registration exists to prevent.
 */
export const STALENESS_MUTATIONS: ReplayMutation<ProductRow>[] = [staleRepeat];

/**
 * The value-plausibility shapes, added 19 Aug 2026 after the first live captures.
 *
 * Two breaks the null-rate statistic is structurally blind to, and two ordinary days that look
 * like them and must stay quiet. Scored as their own block so neither number contaminates the
 * other: the null-rate detector's score stays scoped to the null-rate detector.
 */
export const PLAUSIBILITY_MUTATIONS: ReplayMutation<ProductRow>[] = [
  priceScaled100x,
  placeholderPriceRepeated,
  clearanceAtOneRetailer,
  joinedConfigMismatch,
];

// ---------------------------------------------------------------------------
// BREAKING, ON A SECOND DOMAIN. The job board, where the rows carry their own
// expiry and the cached-template shape closes with zero history.
//
// These stage on `JobRow` captures, not `ProductRow` ones, and the type system
// now refuses to mix them with the catalogue above, which is the point: a price
// mutation silently applied to a job board would stage nothing and score it as
// a miss. Scored as their own block (block 4) over their own synthetic corpus
// (see `generateSyntheticJobCorpus`) with ordinary days from the same domain.
//
// The false-alarm difficulty here is stated plainly, because it is the whole
// design: boards lag. A posting whose `validThrough` passed yesterday while it
// is still listed is an ordinary Tuesday on Dice and Built In, so firing on any
// expired row cries wolf within a week. What cannot happen on a live board is
// EVERY dated listing having lapsed at once, which is why the rule fires only
// there; see `ExpiryConfig.expiredShareToFire` for the argument and the cost.
// ---------------------------------------------------------------------------

/** The day before a capture, as a date-only string, the coarsest honest reading of "yesterday". */
function dayBefore(capturedAt: string): string {
  return new Date(Date.parse(capturedAt) - 86_400_000).toISOString().slice(0, 10);
}

const expiredListingServed = defineMutation<JobRow>({
  id: 'expired-listing-served',
  description:
    'every dated posting\'s validity has already ended (a cached board served with HTTP 200)',
  breaking: true,
  edit: (draft) => {
    for (const row of draft.rows) {
      if (row.validThrough === null || Number.isNaN(Date.parse(row.validThrough))) continue;
      row.validThrough = dayBefore(draft.capturedAt);
    }
  },
});

/**
 * The healthy board this block must sit through: every advertised window open, some postings
 * publishing no expiry at all (Wellfound never does), nothing to report.
 */
const liveListings = defineMutation<JobRow>({
  id: 'live-listings',
  description: 'every dated posting expires weeks ahead (a healthy, current board)',
  breaking: false,
  edit: (draft, rng) => {
    for (const row of draft.rows) {
      if (row.validThrough === null) continue;
      const daysAhead = 21 + Math.floor(rng() * 40);
      row.validThrough = new Date(Date.parse(draft.capturedAt) + daysAhead * 86_400_000)
        .toISOString()
        .slice(0, 10);
    }
  },
});

/**
 * The trap. Roughly a quarter of the dated postings have lapsed while still listed, which is
 * what real boards look like between purges. A detector that fires here gets switched off, and
 * then it is not there for the night every window has closed because the bytes are a week old.
 */
const someListingsLapsed = defineMutation<JobRow>({
  id: 'some-listings-lapsed',
  description: 'a minority of dated postings expired while still listed (ordinary board lag)',
  breaking: false,
  edit: (draft, rng) => {
    for (const row of draft.rows) {
      if (row.validThrough === null || rng() >= 0.25) continue;
      const daysPast = 1 + Math.floor(rng() * 7);
      row.validThrough = new Date(Date.parse(draft.capturedAt) - daysPast * 86_400_000)
        .toISOString()
        .slice(0, 10);
    }
  },
});

/** Wellfound's ordinary Tuesday: the field is structurally absent, so the rule cannot even run. */
const expiryAbsent = defineMutation<JobRow>({
  id: 'expiry-absent',
  description: 'no posting carries validThrough (the board does not publish expiries)',
  breaking: false,
  edit: (draft) => {
    for (const row of draft.rows) row.validThrough = null;
  },
});

/**
 * The job-board catalogue, scored as block 4 with its own denominators.
 *
 * One break, three ordinary days. Deliberately **not** merged into `ALL_MUTATIONS`: that array
 * feeds `--break`, the site's break explorer and the schema-file equivalence checks, all of which
 * stage onto price-board captures. These shapes stage onto job-board captures, and a union would
 * hand the explorer a break that stages nothing there.
 */
export const EXPIRY_MUTATIONS: ReplayMutation<JobRow>[] = [
  expiredListingServed,
  liveListings,
  someListingsLapsed,
  expiryAbsent,
];

/** Every ordinary day in the pre-registered catalogue, for reuse as a false-alarm control. */
export const ORDINARY_MUTATIONS: ReplayMutation<ProductRow>[] = MUTATIONS.filter(
  (mutation) => !mutation.breaking,
);

/**
 * Both price-board catalogues. Ids are unique across everything this module exports, so lookups
 * never need to know which. The job-board catalogue stays out of here on purpose: it stages onto
 * `JobRow` captures, and every consumer of this array (`--break`, the site's break explorer, the
 * schema equivalence checks) stages onto price-board rows.
 */
export const ALL_MUTATIONS: ReplayMutation<ProductRow>[] = [...MUTATIONS, ...PLAUSIBILITY_MUTATIONS];

/** Look up a mutation by id in the price-board catalogues, used by the CLI's `--break` flag and by tests. */
export function getMutation(id: string): ReplayMutation | undefined {
  return ALL_MUTATIONS.find((mutation) => mutation.id === id);
}

/**
 * Apply one staged break to one stored snapshot.
 *
 * Pure: neither `snapshot` nor `prior` is ever touched. Same snapshot + same mutation + same seed
 * (+ same prior) produces a deep-equal result every time.
 *
 * `prior` is the capture immediately before `snapshot` in the same collector's chronology, and is
 * only read by the mutations that declare they need it. Passing it where it is not needed is
 * harmless; *not* passing it to a mutation that needs it throws, rather than silently staging a
 * different failure than the one the catalogue advertises.
 *
 * Generic since the job block: the row type of the snapshot and of the mutation must agree, so
 * staging a price break on a job board is refused by the compiler instead of discovered on the
 * scoreboard.
 */
export function applyMutation<TRow = ProductRow>(
  snapshot: Snapshot<TRow>,
  mutation: Mutation<TRow> | ReplayMutation<TRow>,
  seed: number = DEFAULT_SEED,
  prior: Snapshot<TRow> | null = null,
): Snapshot<TRow> {
  if (prior !== null && isPriorRelative(mutation) && mutation.applyWithPrior !== undefined) {
    return mutation.applyWithPrior(snapshot, prior, seed);
  }
  return isSeedable(mutation) ? mutation.applySeeded(snapshot, seed) : mutation.apply(snapshot);
}

/** A plain `core.Mutation` supplied by another module still works; it just ignores the seed. */
function isSeedable<TRow>(
  mutation: Mutation<TRow> | ReplayMutation<TRow>,
): mutation is ReplayMutation<TRow> {
  return typeof (mutation as ReplayMutation<TRow>).applySeeded === 'function';
}

/**
 * Whether this mutation's failure is defined relative to the previous capture.
 *
 * The probe every caller uses: the scorer to know a trial cannot be staged on the oldest capture,
 * and `applyMutation` to know where to route. Same shape as `isSeedable`, a capability asked
 * about, never a list of mutation ids kept in somebody's head.
 */
export function isPriorRelative<TRow>(
  mutation: Mutation<TRow> | ReplayMutation<TRow>,
): mutation is ReplayMutation<TRow> {
  return (mutation as ReplayMutation<TRow>).needsPrior === true;
}
