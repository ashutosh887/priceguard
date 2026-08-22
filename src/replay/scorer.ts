/**
 * The scorer.
 *
 * Applies every mutation to every real capture, runs every watcher over the result, and
 * compares what fired against the ground truth stamped in `provenance.expectBreak`.
 *
 * The one rule the shape of this file enforces: catch rate and false-alarm rate are computed
 * together and returned together. A watcher that fires on everything scores a perfect catch
 * rate here, and the report makes that immediately visible instead of flattering it.
 *
 * Two things arrive from the chronology rather than from the input, and both are here so that a
 * *prior-relative* condition can be scored honestly:
 *
 * - **Staging.** `stale-repeat` is "tonight's rows are last night's", which cannot be staged
 *   without last night. The bases are walked in `capturedAt` order and each trial is handed the
 *   capture before its own base. On the oldest capture there is none, so the trial is not run,
 *   counted as `skippedTrials`, never faked.
 * - **Judging.** A watcher that needs the previous capture's rows cannot be built once for the
 *   whole run; it would hold one night's rows for every trial. `ReplayInput.watchers` therefore
 *   also accepts a factory, called per trial with that trial's place in the chronology.
 *
 * What did *not* change is where truth comes from: `staged.provenance.expectBreak`, stamped by the
 * mutation onto the snapshot itself, never the catalogue entry beside it.
 */

import type { Mutation, ProductRow, Snapshot, Watcher } from '../core/types.js';
import { sortedByCapturedAt } from '../store/chronology.js';
import { classifyCorpus, isSyntheticCollectorId } from './corpus.js';
import {
  applyMutation,
  DEFAULT_SEED,
  isPriorRelative,
  MUTATIONS,
  type ReplayMutation,
} from './mutations.js';
import { emptyTally, record, toScore } from './tally.js';
import type { Tally } from './tally.js';
import type {
  MutationBreakdown,
  ReplayInput,
  ReplayReport,
  TrialContext,
  WatcherSet,
} from './types.js';

export function replay<TRow = ProductRow>(input: ReplayInput<TRow>): ReplayReport {
  const seed = input.seed ?? DEFAULT_SEED;
  // Sound only because the fallback catalogue is price-board-typed and so is every run that
  // omits `mutations`; a run over another row type passes its own, as block 4 does.
  const mutations =
    input.mutations ??
    (MUTATIONS as unknown as ReadonlyArray<Mutation<TRow> | ReplayMutation<TRow>>);
  const clock = input.clock ?? (() => new Date());

  // Chronological, because a trial's prior capture is defined by time and the caller is only
  // promising us a set. `list()` already returns them in order; this makes it a property of the
  // scorer rather than a habit of its callers.
  const bases = sortedByCapturedAt(input.snapshots.filter((snapshot) => isUsableBase(snapshot)));
  const skipped = input.snapshots.filter((snapshot) => !isUsableBase(snapshot));

  const columns = watcherColumns(input.watchers);
  const tallies = new Map<string, Tally>(columns.map((name) => [name, emptyTally()]));
  const byMutation: MutationBreakdown[] = [];

  for (const mutation of mutations) {
    const fired = new Map<string, number>();
    let trials = 0;
    let skippedTrials = 0;

    for (const [index, base] of bases.entries()) {
      const trial: TrialContext<TRow> = { base, prior: bases[index - 1] ?? null };

      // A mutation whose failure is defined against the previous capture has nothing to stage on
      // the first one. Refusing beats staging a different failure under the same name.
      if (trial.prior === null && isPriorRelative(mutation)) {
        skippedTrials += 1;
        continue;
      }

      const staged = applyMutation(base, mutation, seed, trial.prior);
      trials += 1;
      // Ground truth comes off the mutated snapshot, not off the catalogue entry, so a
      // hand-written mutation that stamps provenance dishonestly is scored by what it stamped.
      const expectBreak = staged.provenance?.expectBreak ?? mutation.breaking;

      for (const watcher of watchersFor(input.watchers, trial, columns, tallies)) {
        const verdict = watcher.evaluate(staged, input.baseline);
        const tally = tallies.get(watcher.name);
        if (tally === undefined) continue;

        record(tally, expectBreak, verdict.fired);
        if (verdict.fired) fired.set(watcher.name, (fired.get(watcher.name) ?? 0) + 1);
      }
    }

    byMutation.push({
      mutationId: mutation.id,
      description: mutation.description,
      breaking: mutation.breaking,
      trials,
      skippedTrials,
      // Every column, including the ones that never fired: a missing key reads as "no data" in a
      // table that means "did not fire".
      firedByWatcher: Object.fromEntries(columns.map((name) => [name, fired.get(name) ?? 0])),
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
    totalTrials: byMutation.reduce((total, breakdown) => total + breakdown.trials, 0),
    watchers: columns.map((name) => toScore(name, tallies.get(name))),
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
function isUsableBase(snapshot: Snapshot<unknown>): boolean {
  return snapshot.provenance === undefined && snapshot.status === 'ready' && snapshot.rows.length > 0;
}

/**
 * The report's columns, fixed before the first trial runs.
 *
 * An array of watchers gives them up front. A factory does not, so it is called once with a
 * synthetic empty trial purely to read the names off it, a watcher factory that inspected the
 * context to decide *which* watchers to build would be building a different report per row, which
 * is the thing `assertSameNames` below refuses.
 */
function watcherColumns<TRow>(watchers: WatcherSet<TRow>): string[] {
  const built = Array.isArray(watchers) ? watchers : watchers(EMPTY_TRIAL);
  return requireUniqueNames(built).map((watcher) => watcher.name);
}

/**
 * A trial context with nothing in it, used only to ask a factory for its watcher names.
 *
 * Every watcher must tolerate this: `prior: null` is cold start, which each of them already
 * handles because night one is a real state in production, not a test artefact. Typed
 * `TrialContext<never>` so it satisfies the factory whatever row type the run scores.
 */
const EMPTY_TRIAL: TrialContext<never> = {
  base: {
    snapshotId: '',
    collectorId: '',
    capturedAt: new Date(0).toISOString(),
    status: 'unknown',
    rows: [],
    job: { pageLoads: null, errorCode: null, errorMessage: null },
  },
  prior: null,
};

function watchersFor<TRow>(
  watchers: WatcherSet<TRow>,
  trial: TrialContext<TRow>,
  columns: readonly string[],
  tallies: Map<string, Tally>,
): Watcher<TRow>[] {
  if (Array.isArray(watchers)) return watchers;
  const built = requireUniqueNames(watchers(trial));
  assertSameNames(columns, built);
  // Defensive: `columns` was read from the same factory, so every name already has a tally.
  for (const watcher of built) {
    if (!tallies.has(watcher.name)) tallies.set(watcher.name, emptyTally());
  }
  return built;
}

/** Watcher names key every tally and every table column, so collisions must be loud. */
function requireUniqueNames<TRow>(watchers: Watcher<TRow>[]): Watcher<TRow>[] {
  const seen = new Set<string>();
  for (const watcher of watchers) {
    if (seen.has(watcher.name)) {
      throw new Error(`replay: duplicate watcher name "${watcher.name}", names must be unique`);
    }
    seen.add(watcher.name);
  }
  return watchers;
}

/** A factory that returns a different watcher set per trial would make the report's columns a lie. */
function assertSameNames(columns: readonly string[], built: readonly Watcher<unknown>[]): void {
  const names = built.map((watcher) => watcher.name);
  if (names.length === columns.length && names.every((name, index) => name === columns[index])) {
    return;
  }
  throw new Error(
    `replay: the watcher factory returned [${names.join(', ')}] but the report's columns are ` +
      `[${columns.join(', ')}]. It must return the same watchers, in the same order, every trial.`,
  );
}
