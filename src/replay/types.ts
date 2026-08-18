/**
 * The shapes the replay harness reports in.
 *
 * Kept local to `src/replay` on purpose: `src/core/types.ts` is the contract every module
 * codes against, and the scoreboard is only this module's business.
 */

import type { Baseline, Clock, Mutation, Snapshot, Watcher } from '../core/types.js';
import type { CorpusKind } from './corpus.js';
import type { ReplayMutation } from './mutations.js';

export interface ReplayInput {
  /** Real captures, straight from the store. Mutated derivatives are ignored as bases. */
  snapshots: Snapshot[];
  /** Rolling stats the watchers judge against. `null` when history is too thin. */
  baseline: Baseline | null;
  /** Evaluated in this order; the report's columns follow it. Names must be unique. */
  watchers: Watcher[];
  /** Defaults to the full `MUTATIONS` catalogue. */
  mutations?: ReadonlyArray<Mutation | ReplayMutation>;
  /** Root seed for every mutation's randomness. Defaults to `DEFAULT_SEED`. */
  seed?: number;
  /** Injected so `generatedAt` is deterministic under test. */
  clock?: Clock;
}

/** One watcher's headline pair. Both halves are always reported — see FINAL.md §2. */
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
  /** How many base captures this mutation was applied to. */
  trials: number;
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
  /** `baseSnapshotIds.length * mutationCount`. */
  totalTrials: number;
  watchers: WatcherScore[];
  byMutation: MutationBreakdown[];
}
