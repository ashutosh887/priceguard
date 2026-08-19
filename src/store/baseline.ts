/**
 * The rolling baseline: what a healthy night looks like for one collector.
 *
 * The drift watcher compares tonight's snapshot against these numbers. Everything here is
 * therefore a model of *normal*, and the single most important property is that a break
 * must never be able to enter it and redefine normal downwards.
 */

import type {
  Baseline,
  Clock,
  CountStats,
  ExtractedField,
  ProductRow,
  Retailer,
  Snapshot,
} from '../core/types.js';
import type { DriftSchema, MeasuredRow } from '../core/schema.js';
import { byGroup, countRowsByGroup } from '../core/schema.js';
import { PRICE_BOARD_SCHEMA } from '../core/domains.js';
import { sortedByCapturedAt } from './chronology.js';
import { BaselineError } from './errors.js';
import { ALL_RETAILERS, byRetailer } from './retailers.js';

/** Default window: one week of nightly runs. */
export const BASELINE_WINDOW = 7;

/**
 * Summary statistics over a window of prior snapshots.
 *
 * Which snapshots count — the rule, and why:
 *
 * 1. **`status === 'ready'` only.** A `running` capture is incomplete and a `failed` /
 *    `expired` one never produced rows; neither describes a healthy night.
 *
 * 2. **Mutated captures are refused outright** (see below).
 *
 * 3. **`ready`-but-empty captures are excluded entirely** — from the null-rate denominator
 *    *and* from the row-count statistics.
 *
 *    Excluding them from the null rate is arithmetic: zero rows contribute nothing to either
 *    side of the fraction.
 *
 *    Excluding them from the row-count statistics is the judgement call. The tempting rule is
 *    "include them if they were legitimately empty" — but the platform gives us no way to
 *    tell: `rows: []` on a `ready` snapshot means *no rows extracted* or *snapshot expired*,
 *    and Bright Data does not distinguish the two. That ambiguity is the whole reason this
 *    detector exists. Since legitimacy is unknowable, admitting empties would let a break
 *    that persists for two or three nights drag the mean toward zero and inflate the standard
 *    deviation until the detector stops firing on the very thing it was built to catch — a
 *    watcher that learns to accept its own failure. So an empty capture is never evidence of
 *    a healthy day.
 *
 *    The cost of this choice is honest and bounded: a collector whose window contains nothing
 *    but empty captures gets no baseline at all (this throws), rather than a confident
 *    baseline of zero. Callers pass `null` downstream and the watcher reports "no history",
 *    which is a state a human reads and acts on.
 *
 * Within an eligible snapshot, a retailer that contributed no rows counts as **0 for that
 * night** rather than being skipped — see `countStatsByRetailer`.
 *
 * Mutated snapshots (`provenance` present) are staged breaks from the offline harness. One of
 * them reaching a baseline would mean measuring the detector against a corpus it had already
 * contaminated, so this asserts rather than filters: their presence is a bug in the replay
 * wiring, not a data condition to tolerate.
 *
 * @param snapshots the window, in any order; results are reported oldest first.
 * @param clock injected so replays and tests produce a deterministic `computedAt`.
 * @param schema the domain being measured. Defaults to the price board, which is the only one
 *   this repo ships collectors for; the parameter is what stops the statistics from being about
 *   retailers rather than about groups.
 * @throws {BaselineError} on an empty window, mixed collectors, a mutated capture, or a
 *   window with no usable snapshot.
 */
export function computeBaseline<TRow = ProductRow>(
  snapshots: Snapshot<TRow>[],
  clock: Clock = () => new Date(),
  schema: DriftSchema<TRow> = PRICE_BOARD_SCHEMA as DriftSchema<TRow>,
): Baseline {
  if (snapshots.length === 0) {
    throw new BaselineError('Cannot compute a baseline from an empty window.');
  }

  assertNoMutatedSnapshots(snapshots);
  const collectorId = singleCollectorId(snapshots);

  const usable = sortedByCapturedAt(snapshots).filter(isHealthyCapture);
  if (usable.length === 0) {
    throw new BaselineError(
      `No usable snapshot for collector ${collectorId}: all ${snapshots.length} in the window were ` +
        'either not `ready` or `ready` with zero rows, and an empty capture is never evidence of a healthy day.',
    );
  }

  const rowCounts = usable.map((snapshot) => snapshot.rows.length);
  const pooledRows = usable.flatMap((snapshot) => snapshot.rows).map((row) => schema.project(row));

  return {
    collectorId,
    sampleIds: usable.map((snapshot) => snapshot.snapshotId),
    rowCount: countStats(rowCounts),
    rowCountByGroup: countStatsByGroup(usable, schema),
    nullRate: pooledNullRates(pooledRows, schema),
    computedAt: clock().toISOString(),
  };
}

/** A capture that describes a healthy night: it finished, and it produced rows. */
function isHealthyCapture(snapshot: Snapshot<unknown>): boolean {
  return snapshot.status === 'ready' && snapshot.rows.length > 0;
}

function assertNoMutatedSnapshots(snapshots: readonly Snapshot<unknown>[]): void {
  const mutated = snapshots.filter((snapshot) => snapshot.provenance !== undefined);
  if (mutated.length > 0) {
    throw new BaselineError(
      `Refusing to baseline mutated snapshots: ${mutated.map((s) => s.snapshotId).join(', ')}. ` +
        'Staged breaks are what the detector is measured against; they can never be part of what it calls normal.',
    );
  }
}

function singleCollectorId(snapshots: readonly Snapshot<unknown>[]): string {
  const ids = [...new Set(snapshots.map((snapshot) => snapshot.collectorId))].sort();
  const [first] = ids;
  if (first === undefined || ids.length > 1) {
    throw new BaselineError(
      `A baseline covers exactly one collector, but the window spans: ${ids.join(', ')}.`,
    );
  }
  return first;
}

/**
 * Row-count statistics per retailer, over the same eligible snapshots as `rowCount`.
 *
 * A whole-run count cannot separate a slow night from broken discovery: one of three
 * retailers vanishing costs about a third of the rows, which is inside any global threshold
 * loose enough to survive ordinary variation. Per retailer that same event is a 100% collapse.
 *
 * **A retailer that contributed no rows to an eligible snapshot counts as 0 for that night,
 * never as "no observation".** Skipping it would compute the mean only over the nights the
 * retailer worked — conditioning the statistic on the very outcome we are trying to detect.
 * A retailer that is dark every other night would then look identical to one that never
 * misses, and the watcher would alert on each of its ordinary dark nights: a detector that
 * cries wolf nightly is worse than the status polling it replaces. Counting the zero makes
 * the mean and standard deviation describe how reliable that retailer actually is.
 *
 * This does not contradict the rule that discards `ready`-but-empty *snapshots*, because the
 * two zeros are not equally knowable. A whole-snapshot empty is ambiguous at the platform
 * level — `rows: []` means *nothing extracted* or *snapshot expired*, and Bright Data does not
 * say which — so the capture may not describe a night at all. A retailer's zero *inside* a
 * capture that demonstrably produced rows is unambiguous: that run reached the site and came
 * back with nothing for that retailer. We discard the observations whose meaning is unknown
 * and record the ones whose meaning is certain.
 *
 * A retailer absent from the entire window is still present as a key, with all-zero stats:
 * callers index this record under `noUncheckedIndexedAccess`, and a missing key would read as
 * `undefined` and silently disable the per-retailer rule.
 */
function countStatsByGroup<TRow>(
  snapshots: readonly Snapshot<TRow>[],
  schema: DriftSchema<TRow>,
): Record<string, CountStats> {
  const nightlyCounts = byGroup<number[]>(schema, () => []);

  for (const snapshot of snapshots) {
    const counted = countRowsByGroup(snapshot.rows.map((row) => schema.project(row)), schema);
    for (const group of schema.groups) {
      nightlyCounts[group]?.push(counted.get(group) ?? 0);
    }
  }

  return byGroup(schema, (group) => countStats(nightlyCounts[group] ?? []));
}

/**
 * Per-field null rate over every row in the window **pooled together** — not the mean of the
 * per-snapshot rates.
 *
 * The distinction matters: a night that returned 3 rows and a night that returned 50 describe
 * very different amounts of evidence, and averaging their rates would give the thin night
 * equal say. Pooling weights each night by the rows it actually contributed.
 */
function pooledNullRates(
  rows: readonly MeasuredRow[],
  schema: DriftSchema<unknown>,
): Record<string, number> {
  const nullCounts: Record<string, number> = Object.fromEntries(
    schema.fields.map((field) => [field, 0]),
  );

  for (const row of rows) {
    for (const field of schema.fields) {
      // `undefined` is off-contract but arrives from hand-edited JSON; scoring it as a
      // successful extraction would hide exactly the failure this rate exists to measure.
      const value = row.fields[field];
      if (value === null || value === undefined) nullCounts[field] = (nullCounts[field] ?? 0) + 1;
    }
  }

  const rates: Record<string, number> = {};
  for (const field of schema.fields) {
    rates[field] = (nullCounts[field] ?? 0) / rows.length;
  }
  return rates;
}

function countStats(values: readonly number[]): CountStats {
  return {
    mean: mean(values),
    stdDev: populationStdDev(values),
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

function mean(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0) / values.length;
}

/** Population standard deviation: the window *is* the population, not a sample of one. */
function populationStdDev(values: readonly number[]): number {
  const average = mean(values);
  const variance = mean(values.map((value) => (value - average) ** 2));
  return Math.sqrt(variance);
}
