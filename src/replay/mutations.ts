/**
 * The staged-break catalogue.
 *
 * The detector reads *extracted rows*, never live pages — so a break can be staged by editing
 * a stored snapshot instead of by breaking a real website. Each entry below models a failure
 * shape taken from the real failure surface (see `docs/reference/failure-surface.md`), and
 * carries ground truth in `breaking`: should a correct detector fire on this, yes or no?
 *
 * The non-breaking half is not filler. It is the only way to measure a false-alarm rate, and
 * a catch rate without one is the number that gets a submission killed.
 *
 * Every mutation is pure: it deep-clones the input and returns a new snapshot.
 */

import type { Mutation, ProductRow, Retailer, Snapshot } from '../core/types.js';
import { createRng, mixSeed, pickIndices, pickOne, type Rng } from './rng.js';

/** Used when a caller does not supply one. Fixed so `MUTATIONS[i].apply(s)` is reproducible. */
export const DEFAULT_SEED = 20260818;

/**
 * A `Mutation` that also accepts an explicit seed.
 *
 * `core.Mutation.apply(snapshot)` has no seed parameter by design — watchers and the store
 * never need one. The replay harness does, so it widens the contract here rather than editing
 * the shared types. Every `ReplayMutation` is a valid `Mutation`.
 */
export interface ReplayMutation {
  id: string;
  description: string;
  breaking: boolean;
  apply(snapshot: Snapshot): Snapshot;
  applySeeded(snapshot: Snapshot, seed: number): Snapshot;
}

interface MutationSpec {
  id: string;
  description: string;
  breaking: boolean;
  /** Edits a fresh clone in place. Purity is guaranteed by the caller, not by the spec. */
  edit(draft: Snapshot, rng: Rng): void;
}

/** How far `stale-repeat` advances the clock: one nightly run later. */
const STALE_ADVANCE_MS = 24 * 60 * 60 * 1000;

function defineMutation(spec: MutationSpec): ReplayMutation {
  const applySeeded = (snapshot: Snapshot, seed: number): Snapshot => {
    const draft = structuredClone(snapshot);
    const rng = createRng(mixSeed(seed, snapshot.snapshotId, spec.id));
    spec.edit(draft, rng);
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
    apply: (snapshot) => applySeeded(snapshot, DEFAULT_SEED),
    applySeeded,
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

/** Rounded to whole rupees — prices in this domain are integers, and the store keeps them so. */
function movePrice(price: number, fraction: number): number {
  return Math.max(1, Math.round(price * (1 + fraction)));
}

// ---------------------------------------------------------------------------
// BREAKING — a correct detector must fire.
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
 * plausible, and wrong — a buyer acts on a number that is 10-25% too high.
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

/** Discovery stopped finding one retailer's PDPs — a third of the board silently disappears. */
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
 * The page began serving a cached or not-found template: an HTTP 200 with last night's
 * numbers. Rows are byte-identical to the prior capture while the clock moved on, so every
 * cell on the board looks fresh and every value is stale.
 *
 * Known limit, stated openly: a watcher that only sees (snapshot, baseline-statistics) has no
 * prior rows to compare against, so it may well miss this. The report will say so.
 */
const staleRepeat = defineMutation({
  id: 'stale-repeat',
  description: 'rows identical to the prior capture, timestamp advanced (cached template)',
  breaking: true,
  edit: (draft) => {
    // Rows are deliberately left untouched — being identical is the failure.
    draft.capturedAt = new Date(Date.parse(draft.capturedAt) + STALE_ADVANCE_MS).toISOString();
  },
});

// ---------------------------------------------------------------------------
// NON-BREAKING — an ordinary day. A detector that fires here is crying wolf.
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
 * fires here — a false alarm on a completely healthy run. The drift watcher has to survive it.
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
 * Ordered breaking-first so the printed table reads top-to-bottom as
 * "what must be caught" then "what must be ignored".
 */
export const MUTATIONS: ReplayMutation[] = [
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

/** Look up a mutation by id — used by the CLI's `--only` filter and by tests. */
export function getMutation(id: string): ReplayMutation | undefined {
  return MUTATIONS.find((mutation) => mutation.id === id);
}

/**
 * Apply one staged break to one stored snapshot.
 *
 * Pure: `snapshot` is never touched. Same snapshot + same mutation + same seed produces a
 * deep-equal result every time.
 */
export function applyMutation(
  snapshot: Snapshot,
  mutation: Mutation | ReplayMutation,
  seed: number = DEFAULT_SEED,
): Snapshot {
  return isSeedable(mutation) ? mutation.applySeeded(snapshot, seed) : mutation.apply(snapshot);
}

/** A plain `core.Mutation` supplied by another module still works; it just ignores the seed. */
function isSeedable(mutation: Mutation | ReplayMutation): mutation is ReplayMutation {
  return typeof (mutation as ReplayMutation).applySeeded === 'function';
}
