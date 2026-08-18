import type { Baseline, ProductRow, Snapshot, Verdict, Watcher } from '../core/types.js';
import { EXTRACTED_FIELDS, SEMANTICALLY_OPTIONAL_FIELDS } from '../core/types.js';
import type { DriftConfig } from './config.js';
import { resolveDriftConfig } from './config.js';
import { readPlatformTrouble, toVerdict } from './platform-signals.js';
import { countNulls, formatRate, rowCountFloor, roundTo } from './stats.js';

const WATCHER_NAME = 'row-drift';

/**
 * Fields the null-rate rule refuses to measure, driven by the shared constant rather than by a
 * special case on a field name here. Held as a `Set<string>` so the membership test stays a plain
 * lookup as the constant grows.
 */
const UNMEASURED_FIELDS: ReadonlySet<string> = new Set<string>(SEMANTICALLY_OPTIONAL_FIELDS);

/** Evidence keys are strings the demo prints verbatim, so they are built in one place. */
type Evidence = Record<string, number | string | null>;

/**
 * The watcher that reads the extracted rows.
 *
 * Pure and deterministic: no I/O, no filesystem, no clock. Everything it needs arrives as an
 * argument, which is what lets the replay harness push hundreds of staged breaks through it in
 * seconds for zero credits.
 *
 * It fires on three things, in this order:
 *
 * 1. **Platform trouble** — exactly what `statusWatcher` sees, via the same function. Adopting
 *    this watcher must never *lose* a break the naive one caught, so the drift signal is strictly
 *    additive on top of the status signal.
 * 2. **Row-count collapse** — including the headline case, an empty snapshot that reached
 *    `ready`, which the platform reports as success.
 * 3. **A single retailer collapsing** — the run total holds up, but one site's column on the
 *    board is blank. A whole-run count cannot see this; one of three retailers is inside any
 *    global threshold loose enough to survive an ordinary night.
 * 4. **Per-field null-rate spikes** — a field that stopped extracting while the row count held.
 *
 * Every threshold comes from `DriftConfig`; see `config.ts` for why each number is what it is.
 */
export function createDriftWatcher(config?: Partial<DriftConfig>): Watcher {
  const resolved = resolveDriftConfig(config);

  return {
    name: WATCHER_NAME,
    evaluate: (snapshot, baseline) => evaluateDrift(snapshot, baseline, resolved),
  };
}

function evaluateDrift(snapshot: Snapshot, baseline: Baseline | null, config: DriftConfig): Verdict {
  const rowCount = snapshot.rows.length;
  const evidence: Evidence = {
    status: snapshot.status,
    errorCode: snapshot.job.errorCode,
    rowCount,
  };

  const reasons = readPlatformTrouble(snapshot);

  // The thesis case, and the only rule that is allowed to speak without history: `ready` with
  // nothing in it. It is not a comparison against normal, so there is nothing to compare against.
  const emptyOnReady = snapshot.status === 'ready' && rowCount === 0;
  if (emptyOnReady && (baseline !== null || config.fireOnEmptyReadyWithoutBaseline)) {
    reasons.push('zero rows on a ready snapshot — the run reported success and returned nothing');
  }

  if (baseline === null) {
    // Cold start. Every remaining rule is a comparison against history we do not have, and a
    // detector that cries wolf on its first night never gets a second one.
    evidence['baseline'] = 'none — not enough history to compare against';
    return toVerdict(WATCHER_NAME, snapshot, reasons, evidence);
  }

  evidence['baselineSamples'] = baseline.sampleIds.length;
  evidence['baselineMeanRows'] = roundTo(baseline.rowCount.mean, 2);
  evidence['baselineStdDevRows'] = roundTo(baseline.rowCount.stdDev, 2);

  if (baseline.sampleIds.length < config.minBaselineSamples) {
    // A baseline exists but summarises too few runs to describe "normal". Same policy as above.
    evidence['baseline'] = `too few samples (${baseline.sampleIds.length} < ${config.minBaselineSamples})`;
    return toVerdict(WATCHER_NAME, snapshot, reasons, evidence);
  }

  // Rows are only worth a statistic once the run has actually finished producing them. On
  // `running` the extraction is still in flight; on `failed` / `expired` the rows are meaningless
  // and the platform check above has already spoken; on `unknown` we cannot say what we are
  // holding. Measuring any of those would manufacture false alarms, not catch breaks.
  if (snapshot.status !== 'ready') {
    evidence['rowsMeasured'] = 'no — status is not ready';
    return toVerdict(WATCHER_NAME, snapshot, reasons, evidence);
  }
  evidence['rowsMeasured'] = 'yes';

  const reasonsBeforeRowCount = reasons.length;
  if (!emptyOnReady) {
    // `emptyOnReady` already reported this snapshot; re-reporting it as a collapse would double
    // count the same break in the demo output.
    checkRowCountCollapse(rowCount, baseline, config, reasons, evidence);
  }

  // The per-retailer rule exists to catch what the run total misses, so there is nothing for it
  // to add once the run total has already spoken — three extra lines saying each retailer is also
  // empty is noise in a demo, not evidence.
  if (!emptyOnReady && reasons.length === reasonsBeforeRowCount) {
    checkRetailerCollapse(snapshot.rows, baseline, config, reasons, evidence);
  }

  checkNullRateSpikes(snapshot, baseline, config, reasons, evidence);

  return toVerdict(WATCHER_NAME, snapshot, reasons, evidence);
}

/** Rows far below what this collector normally returns. */
function checkRowCountCollapse(
  rowCount: number,
  baseline: Baseline,
  config: DriftConfig,
  reasons: string[],
  evidence: Evidence,
): void {
  const { mean, stdDev } = baseline.rowCount;

  // On a tiny corpus every proportional rule is noise: losing 2 of 4 rows is a 50% "collapse" and
  // also a completely ordinary night.
  if (mean < config.minBaselineMeanRows) {
    evidence['rowCountFloor'] = null;
    return;
  }

  const floor = rowCountFloor(mean, stdDev, config.maxDropRatio, config.rowCountZScore);
  evidence['rowCountFloor'] = roundTo(floor, 2);

  if (rowCount < floor) {
    reasons.push(
      `row count ${rowCount}, baseline mean ${roundTo(mean, 1)} (floor ${roundTo(floor, 1)})`,
    );
  }
}

/** Rows per retailer, including retailers that returned nothing at all. */
function countRowsByRetailer(rows: readonly ProductRow[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    counts.set(row.retailer, (counts.get(row.retailer) ?? 0) + 1);
  }
  return counts;
}

/**
 * One retailer gone, while the run total looks survivable.
 *
 * This is the rule the global row-count check structurally cannot provide. One of three retailers
 * vanishing costs ~33% of the rows — inside `maxDropRatio`, and it has to be, because a site
 * having a slow night costs exactly the same 33%. Measured against that retailer's *own* history
 * the two separate cleanly: a slow night returns fewer rows, a broken discovery returns none.
 *
 * The buyer-facing version of this: a blank column on the morning board, which is the one kind of
 * partial failure that looks identical to "this retailer doesn't stock it" and gets acted on.
 *
 * Iterating the baseline's retailers rather than the snapshot's is the whole point — a retailer
 * that returned nothing does not appear in `rows` at all.
 */
function checkRetailerCollapse(
  rows: readonly ProductRow[],
  baseline: Baseline,
  config: DriftConfig,
  reasons: string[],
  evidence: Evidence,
): void {
  const observedCounts = countRowsByRetailer(rows);

  for (const [retailer, stats] of Object.entries(baseline.rowCountByRetailer)) {
    // Too thin to reason about proportionally — and this is also what stops a retailer that has
    // always been absent (mean 0) from firing every single night.
    if (stats.mean < config.minRetailerBaselineMeanRows) continue;

    const observed = observedCounts.get(retailer) ?? 0;
    const floor = rowCountFloor(
      stats.mean,
      stats.stdDev,
      config.maxRetailerDropRatio,
      config.rowCountZScore,
    );

    if (observed >= floor) continue;

    evidence[`retailerRowCount.${retailer}`] = observed;
    evidence[`baselineRetailerMeanRows.${retailer}`] = roundTo(stats.mean, 2);
    evidence[`retailerRowCountFloor.${retailer}`] = roundTo(floor, 2);
    reasons.push(
      `${retailer} returned ${observed} rows, baseline mean ${roundTo(stats.mean, 1)} ` +
        `(floor ${roundTo(floor, 1)}) — its column on the board is blank`,
    );
  }
}

/**
 * A field that stopped extracting, even though the rows themselves kept arriving.
 *
 * Fields in `SEMANTICALLY_OPTIONAL_FIELDS` are skipped outright rather than given a permissive
 * margin. `listPrice` is the case that forced this: a struck-through MRP only exists while a SKU
 * is discounted, so on a day with no promotions running it is legitimately null on ~80% of rows
 * against a ~20% baseline. No margin fixes that — a threshold high enough to sleep through a
 * quiet Tuesday is high enough to sleep through the field vanishing, so the rule was never
 * measuring extraction health on this field in the first place. A number tuned until the trap
 * case passes is worse than no rule: it looks like evidence.
 *
 * **The cost, stated rather than hidden:** if the `listPrice` selector genuinely breaks, nothing
 * here notices. That is an accepted blind spot, taken on the field the board's decision depends
 * on least — a buyer calls on the live selling price, not on the struck-through one.
 */
function checkNullRateSpikes(
  snapshot: Snapshot,
  baseline: Baseline,
  config: DriftConfig,
  reasons: string[],
  evidence: Evidence,
): void {
  const rowCount = snapshot.rows.length;

  // Too few rows for a rate to mean anything — one null would swing it by double digits.
  if (rowCount < config.minRowsForNullRateCheck) {
    evidence['nullRatesMeasured'] = `no — ${rowCount} rows < ${config.minRowsForNullRateCheck}`;
    return;
  }
  evidence['nullRatesMeasured'] = 'yes';

  for (const field of EXTRACTED_FIELDS) {
    // Some fields are absent as *information*, not as failure — see `SEMANTICALLY_OPTIONAL_FIELDS`
    // and the note on this function. Driven by the shared constant so the rule stays one edit.
    if (UNMEASURED_FIELDS.has(field)) continue;

    const nullRows = countNulls(snapshot.rows, field);

    // A real extraction break is systematic. A couple of genuinely odd product pages is not.
    if (nullRows < config.minNullRowsToTrip) continue;

    const observedRate = nullRows / rowCount;
    // `?? 0` is defensive: baselines are deserialised JSON and an older store may predate a field.
    const baselineRate = baseline.nullRate[field] ?? 0;
    const margin = config.fieldNullRateMargin[field] ?? config.defaultNullRateMargin;

    if (observedRate - baselineRate <= margin) continue;

    evidence[`nullRate.${field}`] = roundTo(observedRate, 3);
    evidence[`baselineNullRate.${field}`] = roundTo(baselineRate, 3);
    evidence[`nullRows.${field}`] = nullRows;
    reasons.push(
      `${field} null on ${nullRows}/${rowCount} rows (baseline ${formatRate(baselineRate)})`,
    );
  }
}
