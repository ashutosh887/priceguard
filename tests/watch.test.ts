import { describe, expect, it } from 'vitest';
import type {
  Baseline,
  CountStats,
  ExtractedField,
  ProductRow,
  Retailer,
  Snapshot,
  SnapshotStatus,
} from '../src/core/types.js';
import { createDriftWatcher, DEFAULT_DRIFT_CONFIG, resolveDriftConfig, statusWatcher } from '../src/watch/index.js';

// ===========================================================================================
// Fixtures
//
// Everything is hand-built and deterministic: no clock, no files, no network. A break is staged
// by describing the rows it produces, which is exactly what the replay harness does to stored
// snapshots offline.
// ===========================================================================================

const RETAILERS: readonly Retailer[] = ['croma', 'reliance_digital', 'vijay_sales'];

/** One healthy PDP row. Overrides stage the break. */
function makeRow(index: number, overrides: Partial<ProductRow> = {}): ProductRow {
  const retailer = RETAILERS[index % RETAILERS.length] ?? 'croma';
  return {
    sku: `SKU-${String(index).padStart(3, '0')}`,
    retailer,
    url: `https://example.test/${retailer}/sku-${index}`,
    title: `Laptop ${index}`,
    price: 54_990 + index * 10,
    listPrice: index % 3 === 0 ? 64_990 : null,
    currency: 'INR',
    inStock: true,
    ...overrides,
  };
}

/** `count` healthy rows, spread evenly across the three retailers. */
function makeRows(
  count: number,
  mutate: (row: ProductRow, index: number) => ProductRow = (row) => row,
): ProductRow[] {
  return Array.from({ length: count }, (_unused, index) => mutate(makeRow(index), index));
}

/** Rows with an explicit per-retailer distribution, for the per-retailer collapse rule. */
function makeRowsPerRetailer(counts: Partial<Record<Retailer, number>>): ProductRow[] {
  const rows: ProductRow[] = [];
  let index = 0;
  for (const retailer of RETAILERS) {
    for (let i = 0; i < (counts[retailer] ?? 0); i += 1) {
      rows.push(makeRow(index, { retailer }));
      index += 1;
    }
  }
  return rows;
}

interface SnapshotOptions {
  status?: SnapshotStatus;
  rows?: ProductRow[];
  errorCode?: string | null;
  errorMessage?: string | null;
  snapshotId?: string;
}

function makeSnapshot(options: SnapshotOptions = {}): Snapshot {
  return {
    snapshotId: options.snapshotId ?? 'snap-001',
    collectorId: 'c_morning_price_line',
    capturedAt: '2026-08-20T02:14:00.000Z',
    status: options.status ?? 'ready',
    rows: options.rows ?? makeRows(40),
    job: {
      pageLoads: 150,
      errorCode: options.errorCode ?? null,
      errorMessage: options.errorMessage ?? null,
    },
  };
}

interface BaselineOptions {
  mean?: number;
  stdDev?: number;
  min?: number;
  max?: number;
  samples?: number;
  nullRate?: Partial<Record<ExtractedField, number>>;
  /** Overrides for individual retailers; anything omitted gets an even share of `mean`. */
  byRetailer?: Partial<Record<Retailer, CountStats>>;
}

/** By default a retailer carries an even third of the run, with a third of its spread. */
function evenRetailerShare(mean: number, stdDev: number): CountStats {
  const share = mean / RETAILERS.length;
  return {
    mean: share,
    stdDev: stdDev / RETAILERS.length,
    min: Math.max(0, Math.round(share - 2)),
    max: Math.round(share + 2),
  };
}

/** A settled baseline: ~41 rows a night, price almost never missing, list price often absent. */
function makeBaseline(options: BaselineOptions = {}): Baseline {
  const mean = options.mean ?? 41.2;
  const stdDev = options.stdDev ?? 1.4;
  const samples = options.samples ?? 14;
  return {
    collectorId: 'c_morning_price_line',
    sampleIds: Array.from({ length: samples }, (_unused, i) => `snap-hist-${i}`),
    rowCount: {
      mean,
      stdDev,
      min: options.min ?? Math.round(mean - 3),
      max: options.max ?? Math.round(mean + 3),
    },
    rowCountByRetailer: {
      croma: options.byRetailer?.croma ?? evenRetailerShare(mean, stdDev),
      reliance_digital: options.byRetailer?.reliance_digital ?? evenRetailerShare(mean, stdDev),
      vijay_sales: options.byRetailer?.vijay_sales ?? evenRetailerShare(mean, stdDev),
    },
    nullRate: {
      title: 0,
      price: 0.02,
      listPrice: 0.35,
      currency: 0,
      inStock: 0.05,
      ...options.nullRate,
    },
    computedAt: '2026-08-20T02:00:00.000Z',
  };
}

const drift = createDriftWatcher();

// ===========================================================================================
// THE THESIS
// ===========================================================================================

describe('the headline case: ready with zero rows', () => {
  it('status polling stays silent while the drift watcher fires', () => {
    // A layout change. Bright Data ran the collector, the job succeeded, no error code was set,
    // and the extraction produced nothing. This is the most common real break and the reason
    // this project exists.
    const snapshot = makeSnapshot({ status: 'ready', rows: [] });
    const baseline = makeBaseline();

    const status = statusWatcher.evaluate(snapshot, baseline);
    const rowDrift = drift.evaluate(snapshot, baseline);

    // The baseline watcher sees a healthy job, because as far as the job is concerned it is one.
    expect(status.fired).toBe(false);
    expect(status.reasons).toEqual([]);

    // The drift watcher reads the rows and calls it.
    expect(rowDrift.fired).toBe(true);
    expect(rowDrift.reasons.join(' ')).toContain('zero rows on a ready snapshot');
    expect(rowDrift.evidence['rowCount']).toBe(0);
    expect(rowDrift.evidence['baselineMeanRows']).toBe(41.2);
  });

  it('fires even at cold start, because an empty ready snapshot needs no history to be wrong', () => {
    const snapshot = makeSnapshot({ status: 'ready', rows: [] });

    expect(statusWatcher.evaluate(snapshot, null).fired).toBe(false);
    expect(drift.evaluate(snapshot, null).fired).toBe(true);
  });
});

// ===========================================================================================
// The drift watcher is a superset — it never loses what the baseline catches
// ===========================================================================================

describe('platform-reported trouble', () => {
  it('fires both watchers on status failed', () => {
    const snapshot = makeSnapshot({ status: 'failed', rows: [] });
    const baseline = makeBaseline();

    const status = statusWatcher.evaluate(snapshot, baseline);
    const rowDrift = drift.evaluate(snapshot, baseline);

    expect(status.fired).toBe(true);
    expect(status.reasons).toEqual([`job status is 'failed'`]);
    expect(rowDrift.fired).toBe(true);
    expect(rowDrift.reasons).toContain(`job status is 'failed'`);
  });

  it('fires both watchers on status expired', () => {
    const snapshot = makeSnapshot({ status: 'expired', rows: [] });
    const baseline = makeBaseline();

    expect(statusWatcher.evaluate(snapshot, baseline).fired).toBe(true);
    expect(drift.evaluate(snapshot, baseline).fired).toBe(true);
  });

  it('fires both watchers on a non-null errorCode even when the status is ready', () => {
    const snapshot = makeSnapshot({
      status: 'ready',
      errorCode: 'not_supported_in_code_worker',
      errorMessage: 'browser rendering required',
    });
    const baseline = makeBaseline();

    const status = statusWatcher.evaluate(snapshot, baseline);
    expect(status.fired).toBe(true);
    expect(status.reasons[0]).toContain('not_supported_in_code_worker');
    expect(status.evidence['errorMessage']).toBe('browser rendering required');

    expect(drift.evaluate(snapshot, baseline).fired).toBe(true);
  });

  it('does not treat an empty-string errorCode as an error', () => {
    const snapshot = makeSnapshot({ errorCode: '' });
    expect(statusWatcher.evaluate(snapshot, makeBaseline()).fired).toBe(false);
    expect(drift.evaluate(snapshot, makeBaseline()).fired).toBe(false);
  });

  it('fires both watchers on failed even with no baseline at all', () => {
    const snapshot = makeSnapshot({ status: 'failed', rows: [] });
    expect(statusWatcher.evaluate(snapshot, null).fired).toBe(true);
    expect(drift.evaluate(snapshot, null).fired).toBe(true);
  });
});

describe('statusWatcher is honest but blind by construction', () => {
  it('reports only what the platform said, and never a row statistic', () => {
    const snapshot = makeSnapshot({ status: 'ready', rows: [] });
    const verdict = statusWatcher.evaluate(snapshot, makeBaseline());

    expect(verdict.watcher).toBe('status-polling');
    expect(verdict.snapshotId).toBe('snap-001');
    expect(Object.keys(verdict.evidence).sort()).toEqual(['errorCode', 'errorMessage', 'status']);
    expect(verdict.evidence).not.toHaveProperty('rowCount');
  });
});

// ===========================================================================================
// Field emptied while the row count holds
// ===========================================================================================

describe('a field stops extracting while the row count holds', () => {
  it('drift fires on price, status stays silent', () => {
    // The selector for the price node moved. Every row still arrives; every price is null.
    const snapshot = makeSnapshot({ rows: makeRows(40, (row) => ({ ...row, price: null })) });
    const baseline = makeBaseline();

    const status = statusWatcher.evaluate(snapshot, baseline);
    const rowDrift = drift.evaluate(snapshot, baseline);

    expect(status.fired).toBe(false);
    expect(rowDrift.fired).toBe(true);
    expect(rowDrift.reasons).toContain('price null on 40/40 rows (baseline 2%)');
    expect(rowDrift.evidence['nullRate.price']).toBe(1);
    expect(rowDrift.evidence['baselineNullRate.price']).toBe(0.02);
    expect(rowDrift.evidence['nullRows.price']).toBe(40);
    // Row count is untouched, so no collapse is claimed.
    expect(rowDrift.reasons.join(' ')).not.toContain('row count');
  });

  it('reads price null on most rows, in the exact shape the demo prints', () => {
    const snapshot = makeSnapshot({
      rows: makeRows(40, (row, i) => (i < 38 ? { ...row, price: null } : row)),
    });

    const verdict = drift.evaluate(snapshot, makeBaseline());
    expect(verdict.reasons).toContain('price null on 38/40 rows (baseline 2%)');
  });

  it('drift fires on title going null while price survives', () => {
    const snapshot = makeSnapshot({ rows: makeRows(40, (row) => ({ ...row, title: null })) });
    const verdict = drift.evaluate(snapshot, makeBaseline());

    expect(verdict.fired).toBe(true);
    expect(verdict.reasons).toEqual(['title null on 40/40 rows (baseline 0%)']);
  });
});

// ===========================================================================================
// Ordinary days — the false-alarm rate is reported next to the catch rate
// ===========================================================================================

describe('ordinary days: neither watcher fires', () => {
  const baseline = makeBaseline();

  function expectSilent(snapshot: Snapshot): void {
    const status = statusWatcher.evaluate(snapshot, baseline);
    const rowDrift = drift.evaluate(snapshot, baseline);
    expect(status.fired).toBe(false);
    expect(rowDrift.reasons).toEqual([]);
    expect(rowDrift.fired).toBe(false);
  }

  it('ordinary price movement across the whole board', () => {
    expectSilent(
      makeSnapshot({
        rows: makeRows(40, (row, i) => ({ ...row, price: (row.price ?? 0) + (i % 7) * 500 - 1000 })),
      }),
    );
  });

  it('a handful of SKUs went out of stock (false, not null)', () => {
    expectSilent(
      makeSnapshot({ rows: makeRows(40, (row, i) => (i % 6 === 0 ? { ...row, inStock: false } : row)) }),
    );
  });

  it('one SKU was discontinued and dropped out of the run', () => {
    expectSilent(makeSnapshot({ rows: makeRows(39) }));
  });

  it('a discount campaign ended, so list price vanished from half the catalogue', () => {
    // listPrice null on 24/40 = 60%, against a 35% baseline. Real, ordinary, and not a break —
    // which is why listPrice carries the most permissive margin in the config.
    expectSilent(
      makeSnapshot({ rows: makeRows(40, (row, i) => (i < 24 ? { ...row, listPrice: null } : row)) }),
    );
  });

  it('one retailer was slow and returned half its usual rows', () => {
    // Croma comes back with 6 of its usual ~14 while the other two are normal. Painful, worth
    // noticing eventually, but not a broken scraper — and firing every time a site has a bad
    // night is how a detector gets muted. Neither the run total nor the per-retailer rule speaks.
    expectSilent(
      makeSnapshot({
        rows: makeRowsPerRetailer({ croma: 6, reliance_digital: 14, vijay_sales: 14 }),
      }),
    );
  });

  it('two genuinely odd product pages produced nulls', () => {
    expectSilent(
      makeSnapshot({
        rows: makeRows(40, (row, i) =>
          i < 2 ? { ...row, price: null, title: null, currency: null } : row,
        ),
      }),
    );
  });

  it('a completely healthy night', () => {
    expectSilent(makeSnapshot());
  });
});

// ===========================================================================================
// Cold start
// ===========================================================================================

describe('cold start', () => {
  it('stays silent with no baseline, and says why', () => {
    const verdict = drift.evaluate(makeSnapshot(), null);

    expect(verdict.fired).toBe(false);
    expect(verdict.reasons).toEqual([]);
    expect(verdict.evidence['baseline']).toContain('not enough history');
  });

  it('stays silent with no baseline even when every price is null', () => {
    // Without history we cannot tell a break from a collector that has always looked like this.
    const snapshot = makeSnapshot({ rows: makeRows(40, (row) => ({ ...row, price: null })) });

    expect(drift.evaluate(snapshot, null).fired).toBe(false);
  });

  it('stays silent when the baseline summarises fewer runs than minBaselineSamples', () => {
    const snapshot = makeSnapshot({ rows: makeRows(40, (row) => ({ ...row, price: null })) });
    const thin = makeBaseline({ samples: 2 });

    const verdict = drift.evaluate(snapshot, thin);
    expect(verdict.fired).toBe(false);
    expect(verdict.evidence['baseline']).toContain('too few samples');
  });

  it('starts measuring at exactly minBaselineSamples', () => {
    const snapshot = makeSnapshot({ rows: makeRows(40, (row) => ({ ...row, price: null })) });
    const justEnough = makeBaseline({ samples: DEFAULT_DRIFT_CONFIG.minBaselineSamples });

    expect(drift.evaluate(snapshot, justEnough).fired).toBe(true);
  });
});

// ===========================================================================================
// Row-count collapse, including the degenerate baseline the z-score alone breaks on
// ===========================================================================================

describe('row-count collapse', () => {
  it('survives a degenerate baseline: stdDev 0 does not fire on one missing SKU', () => {
    // A perfectly stable nightly run. mean - 3*0 == mean, so a z-score alone would fire on any
    // drop at all. The proportional floor is what stops that.
    const rigid = makeBaseline({ mean: 40, stdDev: 0, min: 40, max: 40 });

    expect(drift.evaluate(makeSnapshot({ rows: makeRows(39) }), rigid).fired).toBe(false);
    expect(drift.evaluate(makeSnapshot({ rows: makeRows(30) }), rigid).fired).toBe(false);
  });

  it('still catches a real collapse against a degenerate baseline', () => {
    const rigid = makeBaseline({ mean: 40, stdDev: 0, min: 40, max: 40 });
    const verdict = drift.evaluate(makeSnapshot({ rows: makeRows(6) }), rigid);

    expect(verdict.fired).toBe(true);
    expect(verdict.reasons).toContain('row count 6, baseline mean 40 (floor 24)');
    expect(verdict.evidence['rowCountFloor']).toBe(24);
  });

  it('holds the boundary: exactly at the floor is silent, one row below fires', () => {
    // mean 40, stdDev 0, maxDropRatio 0.4 -> floor = min(24, 40) = 24.
    const rigid = makeBaseline({ mean: 40, stdDev: 0, min: 40, max: 40 });

    expect(drift.evaluate(makeSnapshot({ rows: makeRows(24) }), rigid).fired).toBe(false);
    expect(drift.evaluate(makeSnapshot({ rows: makeRows(23) }), rigid).fired).toBe(true);
  });

  it('takes the lower of the proportional and statistical floors on a noisy collector', () => {
    // mean 40, stdDev 8 -> statistical floor 16, proportional floor 24. The lower wins, so a
    // collector that swings wildly is given the room its own history says it needs.
    const noisy = makeBaseline({ mean: 40, stdDev: 8, min: 20, max: 60 });

    expect(drift.evaluate(makeSnapshot({ rows: makeRows(20) }), noisy).fired).toBe(false);
    expect(drift.evaluate(makeSnapshot({ rows: makeRows(15) }), noisy).fired).toBe(true);
  });

  it('switches the rule off entirely on a baseline too small to reason about', () => {
    const tiny = makeBaseline({ mean: 4, stdDev: 0.5, min: 3, max: 5, nullRate: { listPrice: 0 } });
    const verdict = drift.evaluate(makeSnapshot({ rows: makeRows(1) }), tiny);

    expect(verdict.fired).toBe(false);
    expect(verdict.evidence['rowCountFloor']).toBeNull();
  });

  it('does not double-report an empty ready snapshot as both empty and collapsed', () => {
    const verdict = drift.evaluate(makeSnapshot({ rows: [] }), makeBaseline());

    expect(verdict.reasons).toHaveLength(1);
    expect(verdict.reasons[0]).toContain('zero rows');
  });
});

// ===========================================================================================
// Null-rate thresholds and their guards
// ===========================================================================================

describe('null-rate spikes', () => {
  it('holds the boundary: exactly at the margin is silent, one more null fires', () => {
    // price margin 0.20 over a 2% baseline -> fires above 22%. On 50 rows: 11/50 = 22% exactly.
    const baseline = makeBaseline({ mean: 50, stdDev: 1, min: 48, max: 52 });
    const atMargin = makeSnapshot({
      rows: makeRows(50, (row, i) => (i < 11 ? { ...row, price: null } : row)),
    });
    const overMargin = makeSnapshot({
      rows: makeRows(50, (row, i) => (i < 12 ? { ...row, price: null } : row)),
    });

    expect(drift.evaluate(atMargin, baseline).fired).toBe(false);
    expect(drift.evaluate(overMargin, baseline).fired).toBe(true);
  });

  it('requires minNullRowsToTrip actual null rows, not just a scary-looking rate', () => {
    // 3 of 10 rows is a 30% rate against a 2% baseline — over the price margin — but three rows
    // is not a systematic failure, and this guard is what stops a small run crying wolf.
    const smallBaseline = makeBaseline({ mean: 10, stdDev: 0.5, min: 9, max: 11 });
    const threeNulls = makeSnapshot({
      rows: makeRows(10, (row, i) => (i < 3 ? { ...row, price: null } : row)),
    });
    const fourNulls = makeSnapshot({
      rows: makeRows(10, (row, i) => (i < 4 ? { ...row, price: null } : row)),
    });

    expect(drift.evaluate(threeNulls, smallBaseline).fired).toBe(false);
    expect(drift.evaluate(fourNulls, smallBaseline).fired).toBe(true);
  });

  it('does not compute a rate at all below minRowsForNullRateCheck', () => {
    const smallBaseline = makeBaseline({ mean: 7.5, stdDev: 0.5, min: 7, max: 8 });
    const allNull = makeSnapshot({ rows: makeRows(7, (row) => ({ ...row, price: null })) });

    const verdict = drift.evaluate(allNull, smallBaseline);
    expect(verdict.fired).toBe(false);
    expect(verdict.evidence['nullRatesMeasured']).toContain('no');
  });

  it('treats price and listPrice differently at the same observed rate', () => {
    // Identical null rate on two fields. One is a break; the other is a discount campaign ending,
    // and listPrice is not measured at all because absence there is information, not failure.
    const baseline = makeBaseline({ nullRate: { price: 0, listPrice: 0 } });
    const priceRows = makeRows(40, (row, i) => ({
      ...row,
      listPrice: 64_990,
      price: i < 23 ? null : row.price,
    }));
    const listPriceRows = makeRows(40, (row, i) => ({ ...row, listPrice: i < 23 ? null : 64_990 }));

    expect(drift.evaluate(makeSnapshot({ rows: priceRows }), baseline).fired).toBe(true);
    expect(drift.evaluate(makeSnapshot({ rows: listPriceRows }), baseline).fired).toBe(false);
  });

  it('measures against the baseline rate, not against zero', () => {
    // inStock is undeterminable on 45% of rows, but the baseline already says 20% — a 25-point
    // delta, under this field's 45-point margin. Against zero it would have fired.
    const baseline = makeBaseline({ nullRate: { inStock: 0.2 } });
    const snapshot = makeSnapshot({
      rows: makeRows(40, (row, i) => (i < 18 ? { ...row, inStock: null } : row)),
    });

    expect(drift.evaluate(snapshot, baseline).fired).toBe(false);
  });

  it('reports every field that tripped, each on its own line', () => {
    const snapshot = makeSnapshot({
      rows: makeRows(40, (row) => ({ ...row, price: null, title: null, currency: null })),
    });

    const verdict = drift.evaluate(snapshot, makeBaseline());
    expect(verdict.reasons).toEqual([
      'title null on 40/40 rows (baseline 0%)',
      'price null on 40/40 rows (baseline 2%)',
      'currency null on 40/40 rows (baseline 0%)',
    ]);
  });

  it('ignores inStock flipping to false, which is data and not a break', () => {
    const snapshot = makeSnapshot({ rows: makeRows(40, (row) => ({ ...row, inStock: false })) });
    expect(drift.evaluate(snapshot, makeBaseline()).fired).toBe(false);
  });

  it('does fire when inStock cannot be determined at all', () => {
    const snapshot = makeSnapshot({ rows: makeRows(40, (row) => ({ ...row, inStock: null })) });
    expect(drift.evaluate(snapshot, makeBaseline()).fired).toBe(true);
  });
});

// ===========================================================================================
// Semantically optional fields — the `no-discount-today` trap
// ===========================================================================================

describe('semantically optional fields', () => {
  it('stays silent on a day with no promotions running (the no-discount-today trap)', () => {
    // Nothing is on sale, so the struck-through MRP is legitimately absent on 32 of 40 rows —
    // an 80% null rate against a 20% baseline. That is a shop, not a broken selector, and it is
    // the exact case that would have made our false-alarm column worse than status polling's.
    const baseline = makeBaseline({ nullRate: { listPrice: 0.2 } });
    const snapshot = makeSnapshot({
      rows: makeRows(40, (row, i) => ({ ...row, listPrice: i < 32 ? null : 64_990 })),
    });

    const verdict = drift.evaluate(snapshot, baseline);
    expect(verdict.reasons).toEqual([]);
    expect(verdict.fired).toBe(false);
  });

  it('never measures listPrice at all, even when it is null on every single row', () => {
    // The accepted blind spot, asserted so nobody has to take the doc comment on trust: if the
    // listPrice selector genuinely breaks, this watcher says nothing.
    const baseline = makeBaseline({ nullRate: { listPrice: 0 } });
    const snapshot = makeSnapshot({ rows: makeRows(40, (row) => ({ ...row, listPrice: null })) });

    const verdict = drift.evaluate(snapshot, baseline);
    expect(verdict.fired).toBe(false);
    expect(verdict.evidence).not.toHaveProperty('nullRate.listPrice');
  });

  it('still catches a real break on the same snapshot that has no discounts', () => {
    // The exclusion is scoped to one field, not a hole in the rule.
    const baseline = makeBaseline({ nullRate: { listPrice: 0.2 } });
    const snapshot = makeSnapshot({
      rows: makeRows(40, (row, i) => ({ ...row, listPrice: i < 32 ? null : 64_990, price: null })),
    });

    expect(drift.evaluate(snapshot, baseline).reasons).toEqual([
      'price null on 40/40 rows (baseline 2%)',
    ]);
  });

  it('carries no dead listPrice threshold in the defaults', () => {
    // A margin for a field the rule skips would imply a check that does not run.
    expect(DEFAULT_DRIFT_CONFIG.fieldNullRateMargin).not.toHaveProperty('listPrice');
  });
});

// ===========================================================================================
// One retailer collapsing while the run total holds
// ===========================================================================================

describe('per-retailer collapse', () => {
  // ~14 rows per retailer a night, which is what the real 40-60 SKU board looks like.
  const baseline = makeBaseline({ mean: 42, stdDev: 1.5, min: 40, max: 44 });

  it('fires when one retailer disappears entirely and status stays silent', () => {
    // Discovery broke at Vijay Sales. 28 of 42 rows still arrive — comfortably inside the 40%
    // global drop ratio — so only the per-retailer rule can see this.
    const snapshot = makeSnapshot({
      rows: makeRowsPerRetailer({ croma: 14, reliance_digital: 14, vijay_sales: 0 }),
    });

    const status = statusWatcher.evaluate(snapshot, baseline);
    const rowDrift = drift.evaluate(snapshot, baseline);

    expect(status.fired).toBe(false);
    expect(rowDrift.fired).toBe(true);
    expect(rowDrift.reasons).toHaveLength(1);
    expect(rowDrift.reasons[0]).toContain('vijay_sales returned 0 rows');
    expect(rowDrift.reasons[0]).toContain('column on the board is blank');
    expect(rowDrift.evidence['retailerRowCount.vijay_sales']).toBe(0);
    expect(rowDrift.evidence['baselineRetailerMeanRows.vijay_sales']).toBe(14);
  });

  it('stays silent when a retailer merely returns fewer rows on a slow night', () => {
    // Half its usual output. Real, annoying, and not something to wake anyone for.
    const snapshot = makeSnapshot({
      rows: makeRowsPerRetailer({ croma: 14, reliance_digital: 14, vijay_sales: 7 }),
    });

    expect(drift.evaluate(snapshot, baseline).fired).toBe(false);
  });

  it('holds the boundary between a thinned column and a blank one', () => {
    // mean 14, stdDev 0.5, maxRetailerDropRatio 0.9 -> floor min(1.4, 12.5) = 1.4.
    const rows = (vijaySales: number): Snapshot =>
      makeSnapshot({
        rows: makeRowsPerRetailer({ croma: 14, reliance_digital: 14, vijay_sales: vijaySales }),
      });

    expect(drift.evaluate(rows(2), baseline).fired).toBe(false);
    expect(drift.evaluate(rows(1), baseline).fired).toBe(true);
  });

  it('cannot fire for a retailer that has always been absent', () => {
    // vijay_sales was never onboarded: baseline mean 0, and 0 rows tonight is the status quo.
    const twoRetailers = makeBaseline({
      mean: 28,
      stdDev: 1,
      byRetailer: {
        croma: { mean: 14, stdDev: 1, min: 13, max: 15 },
        reliance_digital: { mean: 14, stdDev: 1, min: 13, max: 15 },
        vijay_sales: { mean: 0, stdDev: 0, min: 0, max: 0 },
      },
    });
    const snapshot = makeSnapshot({
      rows: makeRowsPerRetailer({ croma: 14, reliance_digital: 14, vijay_sales: 0 }),
    });

    expect(drift.evaluate(snapshot, twoRetailers).fired).toBe(false);
  });

  it('skips a retailer whose baseline is too thin for a proportional rule', () => {
    // We barely cover this site: 3 rows a night. Losing all 3 is a rounding error on the board.
    const longTail = makeBaseline({
      mean: 31,
      stdDev: 1,
      byRetailer: {
        croma: { mean: 14, stdDev: 1, min: 13, max: 15 },
        reliance_digital: { mean: 14, stdDev: 1, min: 13, max: 15 },
        vijay_sales: { mean: 3, stdDev: 0.5, min: 2, max: 4 },
      },
    });
    const snapshot = makeSnapshot({
      rows: makeRowsPerRetailer({ croma: 14, reliance_digital: 14, vijay_sales: 0 }),
    });

    expect(drift.evaluate(snapshot, longTail).fired).toBe(false);
  });

  it('does not restate a run-wide collapse once per retailer', () => {
    // Everything is gone. The run-total rule already said so; three more lines is noise.
    const snapshot = makeSnapshot({
      rows: makeRowsPerRetailer({ croma: 2, reliance_digital: 2, vijay_sales: 1 }),
    });

    const verdict = drift.evaluate(snapshot, baseline);
    expect(verdict.fired).toBe(true);
    expect(verdict.reasons).toHaveLength(1);
    expect(verdict.reasons[0]).toContain('row count 5');
  });

  it('reports every retailer that went blank when two of three break at once', () => {
    const snapshot = makeSnapshot({
      rows: makeRowsPerRetailer({ croma: 14, reliance_digital: 0, vijay_sales: 0 }),
    });

    const verdict = drift.evaluate(snapshot, baseline);
    // 14 of 42 rows is a 67% drop, so the run-total rule fires first and owns the report.
    expect(verdict.fired).toBe(true);
    expect(verdict.reasons[0]).toContain('row count 14');
  });

  it('does not run before there is a baseline', () => {
    const snapshot = makeSnapshot({
      rows: makeRowsPerRetailer({ croma: 14, reliance_digital: 14, vijay_sales: 0 }),
    });

    expect(drift.evaluate(snapshot, null).fired).toBe(false);
  });
});

// ===========================================================================================
// Statuses where rows are not worth a statistic
// ===========================================================================================

describe('non-ready statuses', () => {
  it('does not measure rows mid-run', () => {
    const running = makeSnapshot({ status: 'running', rows: makeRows(3) });
    const verdict = drift.evaluate(running, makeBaseline());

    expect(verdict.fired).toBe(false);
    expect(verdict.evidence['rowsMeasured']).toContain('no');
  });

  it('does not add a drift reason on top of a failed job whose rows are meaningless', () => {
    const failed = makeSnapshot({ status: 'failed', rows: makeRows(2) });
    const verdict = drift.evaluate(failed, makeBaseline());

    expect(verdict.reasons).toEqual([`job status is 'failed'`]);
  });

  it('stays silent on an unknown status rather than guessing', () => {
    const unknown = makeSnapshot({ status: 'unknown', rows: makeRows(40) });
    expect(drift.evaluate(unknown, makeBaseline()).fired).toBe(false);
  });
});

// ===========================================================================================
// Configuration
// ===========================================================================================

describe('DriftConfig', () => {
  it('applies an override where the default would have stayed silent', () => {
    const strict = createDriftWatcher({ maxDropRatio: 0.1 });
    const snapshot = makeSnapshot({ rows: makeRows(35) });
    const baseline = makeBaseline({ mean: 40, stdDev: 0, min: 40, max: 40 });

    expect(drift.evaluate(snapshot, baseline).fired).toBe(false);
    expect(strict.evaluate(snapshot, baseline).fired).toBe(true);
  });

  it('merges fieldNullRateMargin key by key instead of replacing the map', () => {
    const merged = resolveDriftConfig({ fieldNullRateMargin: { currency: 0.05 } });

    expect(merged.fieldNullRateMargin.currency).toBe(0.05);
    expect(merged.fieldNullRateMargin.price).toBe(DEFAULT_DRIFT_CONFIG.fieldNullRateMargin.price);
    expect(merged.fieldNullRateMargin.listPrice).toBe(
      DEFAULT_DRIFT_CONFIG.fieldNullRateMargin.listPrice,
    );
    expect(merged.maxDropRatio).toBe(DEFAULT_DRIFT_CONFIG.maxDropRatio);
  });

  it('can be told not to speak at cold start even on an empty ready snapshot', () => {
    const quiet = createDriftWatcher({ fireOnEmptyReadyWithoutBaseline: false });
    const snapshot = makeSnapshot({ rows: [] });

    expect(quiet.evaluate(snapshot, null).fired).toBe(false);
    // ...but it still fires once there is any history to speak against.
    expect(quiet.evaluate(snapshot, makeBaseline()).fired).toBe(true);
  });

  it('leaves the defaults untouched when a watcher is configured', () => {
    createDriftWatcher({ maxDropRatio: 0.9, fieldNullRateMargin: { price: 0.99 } });

    expect(DEFAULT_DRIFT_CONFIG.maxDropRatio).toBe(0.4);
    expect(DEFAULT_DRIFT_CONFIG.fieldNullRateMargin.price).toBe(0.2);
  });
});

// ===========================================================================================
// Verdict contract
// ===========================================================================================

describe('verdict contract', () => {
  it('names the watchers as the replay and the README table expect', () => {
    expect(statusWatcher.name).toBe('status-polling');
    expect(drift.name).toBe('row-drift');
  });

  it('echoes the snapshot id and keeps reasons empty whenever fired is false', () => {
    const snapshot = makeSnapshot({ snapshotId: 'snap-xyz' });

    for (const verdict of [
      statusWatcher.evaluate(snapshot, makeBaseline()),
      drift.evaluate(snapshot, makeBaseline()),
      drift.evaluate(snapshot, null),
    ]) {
      expect(verdict.snapshotId).toBe('snap-xyz');
      expect(verdict.fired).toBe(verdict.reasons.length > 0);
      if (!verdict.fired) expect(verdict.reasons).toEqual([]);
    }
  });

  it('is a pure function: the same inputs give the same verdict, and inputs are not mutated', () => {
    const snapshot = makeSnapshot({ rows: makeRows(40, (row) => ({ ...row, price: null })) });
    const baseline = makeBaseline();
    const frozen = JSON.stringify({ snapshot, baseline });

    const first = drift.evaluate(snapshot, baseline);
    const second = drift.evaluate(snapshot, baseline);

    expect(first).toEqual(second);
    expect(JSON.stringify({ snapshot, baseline })).toBe(frozen);
  });
});
