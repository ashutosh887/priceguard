/**
 * Scoring a **real** chronological series — a separate entry point from `replay()`, on purpose.
 *
 * `replay()` cannot be reused here and reusing it would have been dishonest. It is mutation
 * driven: it takes one healthy capture, stages a break we wrote on top of it, and reads the
 * ground truth off `provenance.expectBreak`, which the mutation itself stamped. A real archived
 * capture has no mutation and no `provenance` — deliberately, since `provenance` present is what
 * marks a snapshot as ours and bars it from every baseline.
 *
 * So this walks time instead. The series is a genuine chronology of Croma's own product pages,
 * the label comes from counting markers in Croma's own bytes (`markers.ts`), and each step is
 * judged against a rolling baseline computed only from the steps that came *before* it — which
 * is what `npm run watch:once` does every night in production.
 *
 * Two baseline policies, because the difference between them turned out to be the most
 * interesting thing in the run:
 *
 * - `rolling` — every prior capture in the window enters the baseline, exactly as
 *   `SnapshotStore.recent()` feeds it in production. Nobody heals anything. The break therefore
 *   walks into the baseline behind the detector and redefines normal, and the detector goes quiet
 *   after roughly one window. That is a real property of the shipped code, not an artefact.
 * - `quarantine` — a capture the watcher fired on does not enter later baselines. This is the
 *   operator loop the README describes: the alert fires, a human heals the collector, and the
 *   un-healed night is never evidence of a healthy day. It needs no ground truth to compute, only
 *   the watcher's own verdict.
 */

import type { Baseline, Snapshot, Verdict, Watcher } from '../../core/types.js';
import { computeBaseline } from '../../store/baseline.js';
import { sortedByCapturedAt } from '../../store/chronology.js';
import { DEFAULT_DRIFT_CONFIG } from '../../watch/config.js';
import { emptyTally, record, toScore } from '../tally.js';
import type { Tally } from '../tally.js';
import type { WatcherScore } from '../types.js';

/** How prior captures reach the baseline. See the module comment. */
export type BaselinePolicy = 'rolling' | 'quarantine';

export interface ChronologyInput {
  /** One collector's captures. Sorted here, so callers need not care. */
  snapshots: Snapshot[];
  /** `snapshotId` -> should a correct detector fire, derived from the archived markers. */
  labels: ReadonlyMap<string, boolean>;
  /** Evaluated in this order; names must be unique. */
  watchers: Watcher[];
  /** Baseline window, in captures. Defaults to the store's `BASELINE_WINDOW`. */
  window?: number;
  policy?: BaselinePolicy;
  /**
   * Prior captures a step needs before its verdict counts toward either rate.
   *
   * Defaults to the watcher's own `minBaselineSamples`, because below it the drift watcher is
   * silent by design — it is cold start, not a miss, and scoring it as one would understate the
   * detector while scoring it as a pass would flatter it. Those steps are still walked and still
   * printed; they just carry no weight.
   */
  minHistory?: number;
}

/** One capture in the walk. */
export interface ChronologyStep {
  snapshotId: string;
  capturedAt: string;
  rowCount: number;
  /** Ground truth for this capture, from the marker rule. */
  expectBreak: boolean;
  /** Captures the baseline was computed from, oldest first. Empty at cold start. */
  baselineSampleIds: string[];
  /** True when this step counted toward the rates. */
  scored: boolean;
  verdicts: Verdict[];
}

export interface ChronologyReport {
  collectorId: string;
  window: number;
  policy: BaselinePolicy;
  minHistory: number;
  steps: ChronologyStep[];
  /** Steps that counted toward the rates. */
  scoredSteps: number;
  /** Steps skipped for want of history. */
  coldStartSteps: number;
  watchers: WatcherScore[];
  /**
   * Per watcher, the `snapshotId` of the first capture it fired on that was genuinely
   * post-migration — the answer to "how long until somebody knows", which a catch rate averaged
   * over a multi-year migration cannot express.
   */
  firstDetection: Record<string, string | null>;
}

export function scoreChronology(input: ChronologyInput): ChronologyReport {
  const window = input.window ?? 7;
  const policy = input.policy ?? 'rolling';
  const minHistory = input.minHistory ?? DEFAULT_DRIFT_CONFIG.minBaselineSamples;
  const watchers = requireUniqueNames(input.watchers);
  const series = sortedByCapturedAt(input.snapshots);

  const collectorId = singleCollector(series);
  const tallies = new Map<string, Tally>(watchers.map((watcher) => [watcher.name, emptyTally()]));
  const firstDetection: Record<string, string | null> = Object.fromEntries(
    watchers.map((watcher) => [watcher.name, null]),
  );

  /** Captures eligible to enter a baseline, oldest first. Under `quarantine`, minus the alarms. */
  const admitted: Snapshot[] = [];
  const steps: ChronologyStep[] = [];

  for (const snapshot of series) {
    const expectBreak = input.labels.get(snapshot.snapshotId);
    if (expectBreak === undefined) {
      throw new Error(
        `scoreChronology: no label for ${snapshot.snapshotId}. Labels come off the archived ` +
          'markers; a capture without one must not be scored.',
      );
    }

    const priorWindow = admitted.slice(Math.max(0, admitted.length - window));
    const baseline = baselineOf(priorWindow);
    const scored = baseline !== null && baseline.sampleIds.length >= minHistory;

    const verdicts = watchers.map((watcher) => watcher.evaluate(snapshot, baseline));
    let anyFired = false;

    for (const verdict of verdicts) {
      if (verdict.fired) anyFired = true;
      if (verdict.fired && expectBreak && firstDetection[verdict.watcher] === null) {
        firstDetection[verdict.watcher] = snapshot.snapshotId;
      }
      if (!scored) continue;
      const tally = tallies.get(verdict.watcher);
      if (tally !== undefined) record(tally, expectBreak, verdict.fired);
    }

    steps.push({
      snapshotId: snapshot.snapshotId,
      capturedAt: snapshot.capturedAt,
      rowCount: snapshot.rows.length,
      expectBreak,
      baselineSampleIds: baseline?.sampleIds ?? [],
      scored,
      verdicts,
    });

    if (policy === 'rolling' || !anyFired) admitted.push(snapshot);
  }

  return {
    collectorId,
    window,
    policy,
    minHistory,
    steps,
    scoredSteps: steps.filter((step) => step.scored).length,
    coldStartSteps: steps.filter((step) => !step.scored).length,
    watchers: watchers.map((watcher) => toScore(watcher.name, tallies.get(watcher.name))),
    firstDetection,
  };
}

/**
 * The baseline for a window, or `null` when there is not one to be had.
 *
 * `computeBaseline` throws on an empty window and on a window of nothing but empty captures.
 * Both are ordinary states at the start of a series, and both mean the same thing to a watcher:
 * no history.
 */
function baselineOf(window: readonly Snapshot[]): Baseline | null {
  if (window.length === 0) return null;
  try {
    return computeBaseline([...window]);
  } catch {
    return null;
  }
}

function singleCollector(series: readonly Snapshot[]): string {
  const ids = [...new Set(series.map((snapshot) => snapshot.collectorId))];
  const [only] = ids;
  if (only === undefined || ids.length > 1) {
    throw new Error(
      `scoreChronology: expected exactly one collector, got ${ids.length === 0 ? 'none' : ids.join(', ')}.`,
    );
  }
  return only;
}

function requireUniqueNames(watchers: Watcher[]): Watcher[] {
  const seen = new Set<string>();
  for (const watcher of watchers) {
    if (seen.has(watcher.name)) {
      throw new Error(`scoreChronology: duplicate watcher name "${watcher.name}".`);
    }
    seen.add(watcher.name);
  }
  return watchers;
}
