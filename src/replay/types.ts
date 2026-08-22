/**
 * The shapes the replay harness reports in.
 *
 * Kept local to `src/replay` on purpose: `src/core/types.ts` is the contract every module
 * codes against, and the scoreboard is only this module's business.
 */

import type { Baseline, Clock, Mutation, ProductRow, Snapshot, Watcher } from '../core/types.js';
import type { CorpusKind } from './corpus.js';
import type { ReplayMutation } from './mutations.js';

/**
 * One trial's place in the chronology, handed to a watcher factory before the trial runs.
 *
 * It exists for the watchers that need rows from a snapshot other than the one under test.
 * `Baseline` is a summary and `ReplayInput` carries exactly one of them for the whole run, so a
 * watcher built once with rows closed over would be holding the *same* rows for all 130 trials,
 * which is not "the previous capture" for any of them but the first. The factory form fixes that
 * without touching `Watcher`: the harness rebuilds the set per trial, and each instance closes over
 * the right night.
 *
 * Generic over the row type since the job-board block arrived: its trials stage on `JobRow`
 * captures, and a `TrialContext` that always read `ProductRow` would have made every one of them
 * a lie at the type level. The default keeps the price-board blocks reading as they always did.
 */
export interface TrialContext<TRow = ProductRow> {
  /** The real capture the break was staged on. */
  base: Snapshot<TRow>;
  /** The usable capture immediately before `base`, or `null` for the oldest in the series. */
  prior: Snapshot<TRow> | null;
}

/**
 * The watchers a run scores.
 *
 * An array is the simple case and stays the common one. A function is called once per trial and
 * must return the same watcher names every time, the names key every tally and every table
 * column, so a set that changed shape mid-run would produce a report whose columns mean different
 * things in different rows. `replay()` enforces it rather than trusting it.
 */
export type WatcherSet<TRow = ProductRow> =
  | Watcher<TRow>[]
  | ((trial: TrialContext<TRow>) => Watcher<TRow>[]);

export interface ReplayInput<TRow = ProductRow> {
  /** Real captures, straight from the store. Mutated derivatives are ignored as bases. */
  snapshots: Snapshot<TRow>[];
  /** Rolling stats the watchers judge against. `null` when history is too thin. */
  baseline: Baseline | null;
  /** Evaluated in this order; the report's columns follow it. Names must be unique. */
  watchers: WatcherSet<TRow>;
  /** Defaults to the full `MUTATIONS` catalogue. Must be typed for the same row type. */
  mutations?: ReadonlyArray<Mutation<TRow> | ReplayMutation<TRow>>;
  /** Root seed for every mutation's randomness. Defaults to `DEFAULT_SEED`. */
  seed?: number;
  /** Injected so `generatedAt` is deterministic under test. */
  clock?: Clock;
}

/** One watcher's headline pair. Both halves are always reported, see FINAL.md §2. */
export interface WatcherScore {
  watcher: string;
  /** Breaking trials where the watcher fired. */
  caught: number;
  totalBreaks: number;
  /** Non-breaking trials where the watcher fired anyway. */
  falseAlarms: number;
  totalOrdinary: number;
  /** `caught / totalBreaks`, or 0 when there were no breaking trials. */
  catchRate: number;
  /** `falseAlarms / totalOrdinary`, or 0 when there were no ordinary trials. */
  falseAlarmRate: number;
}

/** One row of the printed table: how each watcher did on one staged break. */
export interface MutationBreakdown {
  mutationId: string;
  description: string;
  breaking: boolean;
  /** How many base captures this mutation was actually staged on. */
  trials: number;
  /**
   * Bases this mutation could not be staged on, and why there is a number here at all.
   *
   * A prior-relative mutation, one whose failure is "tonight repeats last night", has nothing to
   * repeat on the oldest capture in the series. The alternatives were to stage something else and
   * call it that failure, or to drop a trial from every *other* mutation to keep the table square.
   * Both hide something, so the denominator goes ragged instead and says so per row.
   */
  skippedTrials: number;
  /** Watcher name -> times it fired, out of `trials`. */
  firedByWatcher: Record<string, number>;
}

export interface ReplayReport {
  /** ISO 8601, UTC. */
  generatedAt: string;
  seed: number;
  /** Real captures used as mutation bases, oldest first. */
  baseSnapshotIds: string[];
  /** Collector ids the bases came from, deduped, in first-seen order. */
  baseCollectorIds: string[];
  /** How many bases came from a synthetic collector. */
  syntheticBaseCount: number;
  /** Drives the honesty banner in `formatReport`. Never inferred by the reader. */
  corpus: CorpusKind;
  /** Captures rejected as bases (not `ready`, no rows, or already mutated). */
  skippedSnapshotIds: string[];
  mutationCount: number;
  /**
   * Trials actually run. The sum of `byMutation[].trials`, which is `bases * mutations` only when
   * no mutation in the set is prior-relative. See `MutationBreakdown.skippedTrials`.
   */
  totalTrials: number;
  watchers: WatcherScore[];
  byMutation: MutationBreakdown[];
}
