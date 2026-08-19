/**
 * The freshness signal — the third statistic, and the one the first two are blind to *by shape*,
 * not by threshold.
 *
 * `drift-watcher.ts` asks whether data arrived. `plausibility.ts` asks whether the numbers can be
 * true. Both are answered from `(snapshot, baseline)`, and a `Baseline` is a *summary*: row-count
 * statistics, a pooled null rate, the ids it was computed from. Nothing row-level, nothing
 * per-value. There is one failure that hides in exactly that gap:
 *
 * > A page begins serving a cached or not-found template with HTTP 200. The rows are last
 * > night's, verbatim. Every field is populated, the row count is normal, every value is a real
 * > price, the job reports `ready` — and nothing on the board is from today.
 *
 * Against a summary that snapshot is indistinguishable from a quiet night, because the summary
 * has already thrown away the only evidence that separates them: the previous capture's actual
 * rows. So this watcher is handed them. It does not widen `Watcher` or `Baseline` to get them —
 * `createPlausibilityWatcher({ peerRows })` established the seam, and this follows it exactly:
 * rows from another snapshot arrive through the factory's options and live in a closure, so
 * `evaluate(snapshot, baseline)` stays the pure, synchronous, two-argument function every harness
 * in the repo depends on.
 *
 * ## The rule
 *
 * One rule, one number. Digest every row down to its group plus the value of every field the
 * schema declares, and compare tonight's multiset of digests against the previous capture's
 * (`valueDistance`). Fire when the distance is at or below `maxRepeatDistance` — zero by default,
 * so nothing but a total repeat can trip it. `config.ts` carries the calibration and the argument
 * for it, including what a distance of exactly zero is asserting about a real board.
 *
 * The measure is deliberately the *value*-level twin of `structuralSignature` in
 * `store/fixtures.ts`, which hashes a presence grid to answer "did this capture stop extracting
 * something". Presence is the wrong question here: a cached template extracts everything
 * perfectly. Only the values give it away.
 *
 * ## Generic over the domain, and not by accident
 *
 * `createDriftWatcher` is generic over `DriftSchema`; `createPlausibilityWatcher` is not, because
 * it reads `row.price` and `row.retailer` by name and no amount of projection makes a price
 * median mean something in another vertical. This rule needs nothing but the schema's declared
 * fields, so it is generic — a second demonstration that the seam holds, rather than a second
 * exception to it.
 */

import { createHash } from 'node:crypto';

import type { ProductRow, Snapshot, Verdict, Watcher } from '../core/types.js';
import type { DriftSchema, MeasuredRow } from '../core/schema.js';
import { PRICE_BOARD_SCHEMA } from '../core/domains.js';
import type { StalenessConfig } from './config.js';
import { resolveStalenessConfig } from './config.js';
import { toVerdict } from './platform-signals.js';
import { roundTo } from './stats.js';

const WATCHER_NAME = 'row-freshness';

/** Evidence keys are strings the demo prints verbatim, so they are built in one place. */
type Evidence = Record<string, number | string | null>;

export interface StalenessWatcherOptions<TRow> {
  /**
   * The capture immediately before the one under test, or `null` when there is none.
   *
   * The whole capture rather than just its rows: the reason string names it and its timestamp, so
   * an operator reading the alert knows exactly which night's numbers they are looking at, and the
   * watcher can refuse a comparison against a capture that was itself broken.
   */
  prior?: Snapshot<TRow> | null;
  config?: Partial<StalenessConfig>;
  /** Defaults to the price board, like every other watcher in this directory. */
  schema?: DriftSchema<TRow>;
}

/**
 * The watcher that reads the *previous capture's* rows.
 *
 * Complementary, never cumulative: it reports no platform trouble, no missing field and no
 * implausible value, because all three are already owned elsewhere and every verdict it returns
 * is classed `data-stale`. Folding somebody else's break into that class would mislabel it, and
 * the class is the thing an operator acts on — see `VerdictClass`.
 */
export function createStalenessWatcher<TRow = ProductRow>(
  options: StalenessWatcherOptions<TRow> = {},
): Watcher<TRow> {
  const config = resolveStalenessConfig(options.config);
  const schema = options.schema ?? (PRICE_BOARD_SCHEMA as DriftSchema<TRow>);
  const prior = options.prior ?? null;

  return {
    name: WATCHER_NAME,
    evaluate: (snapshot) => evaluateStaleness(snapshot, prior, config, schema),
  };
}

function evaluateStaleness<TRow>(
  snapshot: Snapshot<TRow>,
  prior: Snapshot<TRow> | null,
  config: StalenessConfig,
  schema: DriftSchema<TRow>,
): Verdict {
  const evidence: Evidence = { status: snapshot.status, rowCount: snapshot.rows.length };
  const quiet = (): Verdict => toVerdict(WATCHER_NAME, snapshot, [], evidence, 'data-stale');

  // Rows are only worth comparing once the run has finished producing them. On `running` the
  // extraction is in flight; on `failed` / `expired` / `unknown` the rows mean nothing and the
  // status watcher has already spoken. Comparing any of those would manufacture false alarms.
  if (snapshot.status !== 'ready') {
    evidence['rowsCompared'] = 'no — status is not ready';
    return quiet();
  }

  const reason = unusablePrior(snapshot, prior);
  if (prior === null || reason !== null) {
    // Cold start, or a previous capture that cannot serve as a comparison. This is the one rule
    // in the repo that is *only* a comparison, so without a usable prior it has nothing to say —
    // and saying something anyway on night one is how a detector loses its second night.
    evidence['priorCapture'] = reason ?? 'none — nothing was captured before this';
    return quiet();
  }

  evidence['priorCapture'] = prior.snapshotId;
  evidence['priorCapturedAt'] = prior.capturedAt;
  evidence['hoursSincePrior'] = roundTo(hoursBetween(prior.capturedAt, snapshot.capturedAt), 1);

  const tonight = snapshot.rows.map((row) => schema.project(row));
  const lastNight = prior.rows.map((row) => schema.project(row));

  // Below the floor the measure is dominated by sample size rather than by the page — and this is
  // also what keeps the rule out of the empty-snapshot case, where zero rows against zero rows is
  // a perfect repeat by arithmetic. That break belongs to the row-count rule, which fires on it.
  const comparable = Math.min(tonight.length, lastNight.length);
  if (comparable < config.minComparableRows) {
    evidence['rowsCompared'] = `no — ${comparable} rows < ${config.minComparableRows}`;
    return quiet();
  }
  evidence['rowsCompared'] = 'yes';

  const distance = valueDistance(tonight, lastNight, schema.fields);
  const unchanged = unchangedRows(tonight, lastNight, schema.fields);
  evidence['valueDistance'] = roundTo(distance, 4);
  evidence['unchangedRows'] = unchanged;
  evidence['valueSignature'] = valueSignature(tonight, schema.fields).slice(0, 12);
  evidence['priorValueSignature'] = valueSignature(lastNight, schema.fields).slice(0, 12);

  if (distance > config.maxRepeatDistance) return quiet();

  const reasons = [
    `every one of ${unchanged} rows is value-identical to the previous capture ` +
      `${prior.snapshotId} (${prior.capturedAt}) — the run reported success and returned ` +
      `${describeAge(prior.capturedAt, snapshot.capturedAt)} numbers`,
  ];
  return toVerdict(WATCHER_NAME, snapshot, reasons, evidence, 'data-stale');
}

/**
 * Why the previous capture cannot be compared against, or `null` when it can.
 *
 * Each of these would otherwise produce a confident alarm about our own bookkeeping rather than
 * about the page: a capture compared against itself repeats itself by definition, a broken or
 * empty previous capture is not evidence of what the page looked like, and a "previous" capture
 * that is actually newer means the caller handed the series in backwards.
 */
function unusablePrior<TRow>(snapshot: Snapshot<TRow>, prior: Snapshot<TRow> | null): string | null {
  if (prior === null) return null;
  if (prior.snapshotId === snapshot.snapshotId) {
    return `${prior.snapshotId} — that is this capture, not the one before it`;
  }
  if (prior.status !== 'ready' || prior.rows.length === 0) {
    return `${prior.snapshotId} — not a healthy capture, so it cannot say what the page looked like`;
  }
  if (Date.parse(prior.capturedAt) > Date.parse(snapshot.capturedAt)) {
    return `${prior.snapshotId} — captured after this one, so it is not the previous capture`;
  }
  return null;
}

// ===========================================================================================
// The measure
// ===========================================================================================

/**
 * How far two sets of rows moved in *value*, in [0, 1]: a Jaccard distance over per-row value
 * digests, counting duplicates.
 *
 * 0 means every row in one set has an exact value twin in the other — the score a cached template
 * earns, and the only score this watcher speaks at. 1 means nothing in common.
 *
 * Duplicate-aware on purpose (`min`/`max` of the two counts rather than set membership): a
 * catalogue legitimately holds several rows with identical values, and treating them as one cell
 * would let a repeat hide behind them.
 *
 * There is no row *identity* here — no sku, no key, no join. That is what keeps the measure
 * schema-generic, and it costs nothing: two rows swapping values between captures is movement
 * either way, and a row disappearing is movement too.
 */
export function valueDistance(
  rows: readonly MeasuredRow[],
  priorRows: readonly MeasuredRow[],
  fields: readonly string[],
): number {
  const tonight = digestCounts(rows, fields);
  const lastNight = digestCounts(priorRows, fields);

  let shared = 0;
  let union = 0;
  for (const key of new Set([...tonight.keys(), ...lastNight.keys()])) {
    const a = tonight.get(key) ?? 0;
    const b = lastNight.get(key) ?? 0;
    shared += Math.min(a, b);
    union += Math.max(a, b);
  }

  // Both sides empty: nothing moved because there was nothing to move. Callers never reach this —
  // `minComparableRows` rejects it first — but a measure that returns NaN is a measure that
  // silently disables the rule that reads it.
  return union === 0 ? 0 : (union - shared) / union;
}

/** Rows that have an exact value twin in the previous capture, counting duplicates. */
export function unchangedRows(
  rows: readonly MeasuredRow[],
  priorRows: readonly MeasuredRow[],
  fields: readonly string[],
): number {
  const lastNight = digestCounts(priorRows, fields);
  let shared = 0;
  for (const [key, count] of digestCounts(rows, fields)) {
    shared += Math.min(count, lastNight.get(key) ?? 0);
  }
  return shared;
}

/**
 * A stable hash of everything a set of rows extracted, values included.
 *
 * The twin of `structuralSignature` in `store/fixtures.ts`, one level deeper: that one hashes
 * *which* fields came back, so an ordinary night keeps its signature and a broken selector changes
 * it. This one hashes *what* they came back with, so an ordinary night changes its signature and a
 * cached template keeps it. Printed short in the evidence, where two identical prefixes are the
 * fastest way for a human to see the repeat.
 */
export function valueSignature(rows: readonly MeasuredRow[], fields: readonly string[]): string {
  const digests = rows.map((row) => valueDigest(row, fields)).sort();
  return createHash('sha256').update(digests.join('\n')).digest('hex');
}

function digestCounts(
  rows: readonly MeasuredRow[],
  fields: readonly string[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = valueDigest(row, fields);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * One row reduced to a comparable string: its group, then every field the schema declared, by
 * name, in a fixed order.
 *
 * The field list comes from the schema rather than from the projected row's own keys, so a
 * projection that happens to carry something extra cannot quietly join the comparison — a single
 * volatile field nobody declared would be enough to hide a repeat behind.
 *
 * Deliberately over `schema.fields` and **not** over `measuredFields(schema)`. The null-rate rule
 * drops the semantically optional fields because there an absent field looks like a broken one;
 * here the direction of the mistake is reversed. Every extra field can only reveal more movement,
 * which can only make this watcher quieter — it can never manufacture a repeat that is not there.
 * On the price board that means `listPrice` counts, and a promotion starting or ending is by
 * itself enough to prove the page is alive.
 *
 * `JSON.stringify` rather than `String`, so `null`, `0`, `false` and `"0"` stay distinguishable —
 * "out of stock" and "we could not read the stock badge" are not the same night.
 */
function valueDigest(row: MeasuredRow, fields: readonly string[]): string {
  const cells = [...fields]
    .sort()
    .map((field) => `${field}=${JSON.stringify(row.fields[field] ?? null)}`);
  return [row.group, ...cells].join(' ');
}

function hoursBetween(from: string, to: string): number {
  return (Date.parse(to) - Date.parse(from)) / 3_600_000;
}

/**
 * "last night's" / "3-day-old" — the reason line is read by a human in a terminal.
 *
 * Only claims "last night" for a gap that plausibly is one. Two captures twenty minutes apart are
 * both from tonight, and a reason line that called the second one "last night's numbers" would be
 * describing a nightly schedule the operator may not be running.
 */
function describeAge(priorCapturedAt: string, capturedAt: string): string {
  const hours = hoursBetween(priorCapturedAt, capturedAt);
  if (!Number.isFinite(hours) || hours < 20) return "the previous capture's";
  if (hours < 36) return "last night's";
  return `${Math.round(hours / 24)}-day-old`;
}
