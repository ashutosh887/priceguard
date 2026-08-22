/**
 * The break explorer's data: every staged failure shape, run through every watcher that applies
 * to it.
 *
 * This is `npm run watch:once -- --break <id>` for the whole catalogue at once, computed during
 * the build against committed captures. Nothing is transcribed and nothing is invented: each
 * panel is a real `Verdict` object, with the reasons and the evidence the watcher itself
 * produced, so the page cannot drift from the command a reader runs to check it.
 *
 * It exists because the site could show what the detector had already decided and not what it
 * decides. A reader could read a scoreboard and a transcript, but could not put a shape in and
 * watch the watchers disagree about it, which is the only thing that makes the argument land.
 */

import type { Baseline, ProductRow, Snapshot, Verdict, Watcher } from '../core/types.js';
import { verdictClassOf } from '../core/types.js';
import { ALL_MUTATIONS, applyMutation, DEFAULT_SEED, isPriorRelative } from '../replay/index.js';
import type { ReplayMutation } from '../replay/index.js';

/** One watcher's call on one staged shape, flattened for rendering. */
export interface ScenarioVerdict {
  watcher: string;
  fired: boolean;
  /** `extraction-break`, `value-implausible`, `data-stale`. What kind of call this is. */
  kind: string;
  /** One line per reason. Empty when the watcher stayed quiet. */
  reasons: readonly string[];
  /** The numbers behind the call, in the order the watcher emitted them. */
  evidence: ReadonlyArray<readonly [string, string]>;
}

export interface Scenario {
  id: string;
  description: string;
  /** True when a correct detector must fire. False when it must stay quiet. */
  breaking: boolean;
  /** True when this shape can only be staged against the previous capture. */
  needsPrior: boolean;
  /** The collector the shape was staged on, and the capture it was staged from. */
  collectorId: string;
  snapshotId: string;
  /** Rows after staging, so a reader can see what changed. */
  rowsAfter: number;
  verdicts: readonly ScenarioVerdict[];
  /** Which watchers a correct detector needed here, and whether any of them fired. */
  caught: boolean;
}

export interface ScenarioInput<TRow = ProductRow> {
  /** The capture every shape is staged on. The newest one for its collector. */
  snapshot: Snapshot<TRow>;
  /** The capture before it, for the shapes that are only definable against last night. */
  prior: Snapshot<TRow> | null;
  baseline: Baseline | null;
  mutations?: readonly ReplayMutation<TRow>[];
  /** Built per scenario, because the freshness watcher closes over the prior capture. */
  watchers: (context: { prior: Snapshot<TRow> | null }) => readonly Watcher<TRow>[];
}

/** `evidence` is a record; the page needs a stable order and printable values. */
function flatten(verdict: Verdict): ScenarioVerdict {
  return {
    watcher: verdict.watcher,
    fired: verdict.fired,
    kind: verdictClassOf(verdict),
    reasons: verdict.reasons,
    evidence: Object.entries(verdict.evidence).map(
      ([key, value]) => [key, value === null ? 'none' : String(value)] as const,
    ),
  };
}

/**
 * Stage every shape and score it.
 *
 * A shape that needs the previous capture and has none is dropped rather than staged against
 * nothing: the harness refuses in the same situation, and a panel showing a shape the catalogue
 * did not actually stage would be the one dishonest thing on the site.
 */
export function projectScenarios<TRow = ProductRow>(input: ScenarioInput<TRow>): Scenario[] {
  const scenarios: Scenario[] = [];
  const mutations: readonly ReplayMutation<TRow>[] =
    input.mutations ?? (ALL_MUTATIONS as unknown as readonly ReplayMutation<TRow>[]);

  for (const mutation of mutations) {
    if (isPriorRelative(mutation) && input.prior === null) continue;

    const staged = applyMutation(input.snapshot, mutation, DEFAULT_SEED, input.prior);
    const verdicts = input
      .watchers({ prior: input.prior })
      .map((watcher) => flatten(watcher.evaluate(staged, input.baseline)));

    scenarios.push({
      id: mutation.id,
      description: mutation.description,
      breaking: mutation.breaking,
      needsPrior: isPriorRelative(mutation),
      collectorId: staged.collectorId,
      snapshotId: staged.snapshotId,
      rowsAfter: staged.rows.length,
      verdicts,
      caught: verdicts.some((verdict) => verdict.fired),
    });
  }

  // Breaks first, in catalogue order, then the ordinary days a detector must sit through.
  return [
    ...scenarios.filter((scenario) => scenario.breaking),
    ...scenarios.filter((scenario) => !scenario.breaking),
  ];
}
