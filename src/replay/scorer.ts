/**
 * The scorer.
 *
 * Applies every mutation to every real capture, runs every watcher over the result, and
 * compares what fired against the ground truth stamped in `provenance.expectBreak`.
 *
 * The one rule the shape of this file enforces: catch rate and false-alarm rate are computed
 * together and returned together. A watcher that fires on everything scores a perfect catch
 * rate here, and the report makes that immediately visible instead of flattering it.
 */

import type { Snapshot, Watcher } from '../core/types.js';
import { classifyCorpus, isSyntheticCollectorId } from './corpus.js';
import { applyMutation, DEFAULT_SEED, MUTATIONS } from './mutations.js';
import type { MutationBreakdown, ReplayInput, ReplayReport, WatcherScore } from './types.js';

/** Mutable tally, collapsed into a `WatcherScore` at the end. */
interface Tally {
  caught: number;
  totalBreaks: number;
  falseAlarms: number;
  totalOrdinary: number;
}

export function replay(input: ReplayInput): ReplayReport {
  const seed = input.seed ?? DEFAULT_SEED;
  const mutations = input.mutations ?? MUTATIONS;
  const clock = input.clock ?? (() => new Date());
  const watchers = requireUniqueNames(input.watchers);

  const bases = input.snapshots.filter(isUsableBase);
  const skipped = input.snapshots.filter((snapshot) => !isUsableBase(snapshot));

  const tallies = new Map<string, Tally>(
    watchers.map((watcher) => [
      watcher.name,
      { caught: 0, totalBreaks: 0, falseAlarms: 0, totalOrdinary: 0 },
    ]),
  );
  const byMutation: MutationBreakdown[] = [];

  for (const mutation of mutations) {
    const fired = new Map<string, number>(watchers.map((watcher) => [watcher.name, 0]));

    for (const base of bases) {
      const staged = applyMutation(base, mutation, seed);
      // Ground truth comes off the mutated snapshot, not off the catalogue entry, so a
      // hand-written mutation that stamps provenance dishonestly is scored by what it stamped.
      const expectBreak = staged.provenance?.expectBreak ?? mutation.breaking;

      for (const watcher of watchers) {
        const verdict = watcher.evaluate(staged, input.baseline);
        const tally = tallies.get(watcher.name);
        if (tally === undefined) continue;

        if (expectBreak) {
          tally.totalBreaks += 1;
          if (verdict.fired) tally.caught += 1;
        } else {
          tally.totalOrdinary += 1;
          if (verdict.fired) tally.falseAlarms += 1;
        }
        if (verdict.fired) fired.set(watcher.name, (fired.get(watcher.name) ?? 0) + 1);
      }
    }

    byMutation.push({
      mutationId: mutation.id,
      description: mutation.description,
      breaking: mutation.breaking,
      trials: bases.length,
      firedByWatcher: Object.fromEntries(fired),
    });
  }

  const baseCollectorIds = bases.map((snapshot) => snapshot.collectorId);

  return {
    generatedAt: clock().toISOString(),
    seed,
    baseSnapshotIds: bases.map((snapshot) => snapshot.snapshotId),
    baseCollectorIds: [...new Set(baseCollectorIds)],
    syntheticBaseCount: baseCollectorIds.filter(isSyntheticCollectorId).length,
    corpus: classifyCorpus(baseCollectorIds),
    skippedSnapshotIds: skipped.map((snapshot) => snapshot.snapshotId),
    mutationCount: mutations.length,
    totalTrials: bases.length * mutations.length,
    watchers: watchers.map((watcher) => toScore(watcher.name, tallies.get(watcher.name))),
    byMutation,
  };
}

/**
 * A base must be a real capture that actually produced rows.
 *
 * Staging "zero rows" on top of a capture that already had zero rows would score a break the
 * detector never had a chance at, and staging on a `failed` job would hand the status watcher
 * free credit. Both would make the numbers dishonest.
 */
function isUsableBase(snapshot: Snapshot): boolean {
  return snapshot.provenance === undefined && snapshot.status === 'ready' && snapshot.rows.length > 0;
}

function toScore(name: string, tally: Tally | undefined): WatcherScore {
  const counts = tally ?? { caught: 0, totalBreaks: 0, falseAlarms: 0, totalOrdinary: 0 };
  return {
    watcher: name,
    caught: counts.caught,
    totalBreaks: counts.totalBreaks,
    falseAlarms: counts.falseAlarms,
    totalOrdinary: counts.totalOrdinary,
    catchRate: ratio(counts.caught, counts.totalBreaks),
    falseAlarmRate: ratio(counts.falseAlarms, counts.totalOrdinary),
  };
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}

/** Watcher names key every tally and every table column, so collisions must be loud. */
function requireUniqueNames(watchers: Watcher[]): Watcher[] {
  const seen = new Set<string>();
  for (const watcher of watchers) {
    if (seen.has(watcher.name)) {
      throw new Error(`replay: duplicate watcher name "${watcher.name}" — names must be unique`);
    }
    seen.add(watcher.name);
  }
  return watchers;
}
