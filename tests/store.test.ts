import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type {
  Clock,
  ProductRow,
  Retailer,
  Snapshot,
  SnapshotProvenance,
  SnapshotStatus,
} from '../src/core/types.js';
import {
  ARCHIVE_OVERREAD,
  BASELINE_WINDOW,
  BaselineError,
  MalformedSnapshotError,
  SnapshotStore,
  SnapshotStoreError,
  computeBaseline,
  describeBaselineWindow,
  selectFixtureSet,
  structuralDistance,
  structuralSignature,
  windowFromArchive,
  windowFromHistory,
} from '../src/store/index.js';
import type { SnapshotReader } from '../src/store/index.js';

const COLLECTOR = 'c_morning_price_line';
const RETAILERS: readonly Retailer[] = ['croma', 'reliance_digital', 'vijay_sales'];
const FIXED_CLOCK: Clock = () => new Date('2026-08-20T02:14:00.000Z');

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

function makeRow(index: number, overrides: Partial<ProductRow> = {}): ProductRow {
  return {
    sku: `sku-${index}`,
    retailer: 'croma',
    url: `https://example.test/p/${index}`,
    title: `Laptop ${index}`,
    price: 74990,
    listPrice: 89990,
    currency: 'INR',
    inStock: true,
    ...overrides,
  };
}

/** `count` rows where the first `nulls.price` have a null price, and likewise for listPrice. */
function makeRows(
  count: number,
  nulls: { price?: number; listPrice?: number } = {},
): ProductRow[] {
  return Array.from({ length: count }, (_unused, index) => {
    const overrides: Partial<ProductRow> = {};
    if (index < (nulls.price ?? 0)) overrides.price = null;
    if (index < (nulls.listPrice ?? 0)) overrides.listPrice = null;
    return makeRow(index, overrides);
  });
}

/** Rows spread across retailers: `{ croma: 3, reliance_digital: 2 }` gives 3 croma rows and 2 reliance. */
function mixedRows(counts: Partial<Record<Retailer, number>>): ProductRow[] {
  return RETAILERS.flatMap((retailer) =>
    Array.from({ length: counts[retailer] ?? 0 }, (_unused, index) =>
      makeRow(index, { retailer }),
    ),
  );
}

interface SnapshotInit {
  id: string;
  capturedAt: string;
  rows?: ProductRow[];
  status?: SnapshotStatus;
  collectorId?: string;
  provenance?: SnapshotProvenance;
}

function makeSnapshot(init: SnapshotInit): Snapshot {
  const snapshot: Snapshot = {
    snapshotId: init.id,
    collectorId: init.collectorId ?? COLLECTOR,
    capturedAt: init.capturedAt,
    status: init.status ?? 'ready',
    rows: init.rows ?? makeRows(1),
    job: { pageLoads: 150, errorCode: null, errorMessage: null },
  };
  if (init.provenance !== undefined) snapshot.provenance = init.provenance;
  return snapshot;
}

/** Two rows per retailer, every extracted field populated: the full 3 x 5 presence grid. */
function boardRows(): ProductRow[] {
  return RETAILERS.flatMap((retailer, position) =>
    [0, 1].map((offset) => makeRow(position * 2 + offset, { retailer })),
  );
}

// ---------------------------------------------------------------------------
// SnapshotStore
// ---------------------------------------------------------------------------

describe('SnapshotStore', () => {
  let root: string;
  let store: SnapshotStore;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'scrapeverse-store-'));
    store = new SnapshotStore(root);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('round-trips a snapshot through save and load', async () => {
    const snapshot = makeSnapshot({ id: 's1', capturedAt: '2026-08-18T02:14:00.000Z' });

    const filePath = await store.save(snapshot);

    expect(filePath).toBe(
      path.join(root, COLLECTOR, '2026-08-18T02-14-00.000Z-s1.json'),
    );
    await expect(store.load(COLLECTOR, 's1')).resolves.toEqual(snapshot);
  });

  it('preserves a mutated snapshot round-trip, provenance included', async () => {
    const snapshot = makeSnapshot({
      id: 'm1',
      capturedAt: '2026-08-18T02:14:00.000Z',
      provenance: { derivedFrom: 's1', mutation: 'price-column-emptied', expectBreak: true },
    });

    await store.save(snapshot);

    await expect(store.load(COLLECTOR, 'm1')).resolves.toEqual(snapshot);
  });

  it('returns null for an unknown snapshot and an empty list for an unknown collector', async () => {
    await expect(store.load(COLLECTOR, 'nope')).resolves.toBeNull();
    await expect(store.list('c_never_created')).resolves.toEqual([]);
  });

  it('is idempotent for the same snapshotId, even when capturedAt is corrected', async () => {
    const snapshot = makeSnapshot({ id: 's1', capturedAt: '2026-08-18T02:14:00.000Z' });
    await store.save(snapshot);
    await store.save(snapshot);

    expect(await store.list(COLLECTOR)).toHaveLength(1);

    const corrected = { ...snapshot, capturedAt: '2026-08-18T02:15:00.000Z' };
    await store.save(corrected);

    const files = await readdir(path.join(root, COLLECTOR));
    expect(files).toEqual(['2026-08-18T02-15-00.000Z-s1.json']);
    await expect(store.load(COLLECTOR, 's1')).resolves.toEqual(corrected);
  });

  it('lists snapshots oldest first regardless of the order they were saved', async () => {
    await store.save(makeSnapshot({ id: 'c', capturedAt: '2026-08-14T02:00:00.000Z' }));
    await store.save(makeSnapshot({ id: 'a', capturedAt: '2026-08-12T02:00:00.000Z' }));
    await store.save(makeSnapshot({ id: 'b', capturedAt: '2026-08-13T02:00:00.000Z' }));

    const listed = await store.list(COLLECTOR);

    expect(listed.map((snapshot) => snapshot.snapshotId)).toEqual(['a', 'b', 'c']);
  });

  it('keeps collectors in separate directories', async () => {
    await store.save(makeSnapshot({ id: 's1', capturedAt: '2026-08-12T02:00:00.000Z' }));
    await store.save(
      makeSnapshot({ id: 's2', capturedAt: '2026-08-12T02:00:00.000Z', collectorId: 'c_other' }),
    );

    expect(await store.list(COLLECTOR)).toHaveLength(1);
    expect(await store.list('c_other')).toHaveLength(1);
  });

  it('returns the n most recent snapshots, still oldest first', async () => {
    for (const day of [10, 11, 12, 13, 14]) {
      await store.save(makeSnapshot({ id: `s${day}`, capturedAt: `2026-08-${day}T02:00:00.000Z` }));
    }

    const recent = await store.recent(COLLECTOR, 3);

    expect(recent.map((snapshot) => snapshot.snapshotId)).toEqual(['s12', 's13', 's14']);
    await expect(store.recent(COLLECTOR, 0)).resolves.toEqual([]);
    await expect(store.recent(COLLECTOR, 99)).resolves.toHaveLength(5);
  });

  it('throws a MalformedSnapshotError naming the file when the JSON is truncated', async () => {
    const snapshot = makeSnapshot({ id: 's1', capturedAt: '2026-08-18T02:14:00.000Z' });
    const filePath = await store.save(snapshot);
    await writeFile(filePath, '{"snapshotId": "s1", "rows": [', 'utf8');

    await expect(store.load(COLLECTOR, 's1')).rejects.toThrow(MalformedSnapshotError);
    await expect(store.load(COLLECTOR, 's1')).rejects.toThrow(filePath);
  });

  it('throws rather than yielding a half-Snapshot when a field is the wrong shape', async () => {
    const snapshot = makeSnapshot({ id: 's1', capturedAt: '2026-08-18T02:14:00.000Z' });
    const filePath = await store.save(snapshot);
    const partial = { ...snapshot, rows: [{ ...makeRow(0), price: 'not a number' }] };
    await writeFile(filePath, JSON.stringify(partial), 'utf8');

    const error = await store.list(COLLECTOR).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(MalformedSnapshotError);
    expect((error as MalformedSnapshotError).filePath).toBe(filePath);
    expect((error as MalformedSnapshotError).reason).toContain('rows[0]');
    expect((error as MalformedSnapshotError).reason).toContain('`price`');
  });

  it('rejects ids that would escape the store root', async () => {
    await expect(store.list('../elsewhere')).rejects.toThrow(SnapshotStoreError);
  });
});

// ---------------------------------------------------------------------------
// computeBaseline
// ---------------------------------------------------------------------------

describe('computeBaseline', () => {
  /**
   * Four healthy nights of 2, 6, 2 and 6 rows: mean 4, population stdDev exactly 2.
   * Across the 16 pooled rows, 4 have a null price (0.25) and 8 a null listPrice (0.5).
   */
  const healthyWindow = (): Snapshot[] => [
    makeSnapshot({
      id: 's1',
      capturedAt: '2026-08-14T02:00:00.000Z',
      rows: makeRows(2, { price: 1, listPrice: 1 }),
    }),
    makeSnapshot({
      id: 's2',
      capturedAt: '2026-08-15T02:00:00.000Z',
      rows: makeRows(6, { price: 1, listPrice: 3 }),
    }),
    makeSnapshot({
      id: 's3',
      capturedAt: '2026-08-16T02:00:00.000Z',
      rows: makeRows(2, { price: 1, listPrice: 2 }),
    }),
    makeSnapshot({
      id: 's4',
      capturedAt: '2026-08-17T02:00:00.000Z',
      rows: makeRows(6, { price: 1, listPrice: 2 }),
    }),
  ];

  it('defaults to a one-week window', () => {
    expect(BASELINE_WINDOW).toBe(7);
  });

  it('computes row-count statistics and pooled null rates exactly', () => {
    const baseline = computeBaseline(healthyWindow(), FIXED_CLOCK);

    expect(baseline).toEqual({
      collectorId: COLLECTOR,
      sampleIds: ['s1', 's2', 's3', 's4'],
      rowCount: { mean: 4, stdDev: 2, min: 2, max: 6 },
      // Every row in this window is a croma row, so the other two retailers are dark
      // throughout — present as keys, at zero.
      rowCountByGroup: {
        croma: { mean: 4, stdDev: 2, min: 2, max: 6 },
        reliance_digital: { mean: 0, stdDev: 0, min: 0, max: 0 },
        vijay_sales: { mean: 0, stdDev: 0, min: 0, max: 0 },
      },
      nullRate: { title: 0, price: 0.25, listPrice: 0.5, currency: 0, inStock: 0 },
      computedAt: '2026-08-20T02:14:00.000Z',
    });
  });

  it('pools rows rather than averaging per-snapshot rates', () => {
    // Snapshot A: 1 row, price null (rate 1). Snapshot B: 9 rows, none null (rate 0).
    // Mean of rates would be 0.5; the pooled — and correct — answer is 1/10.
    const baseline = computeBaseline(
      [
        makeSnapshot({
          id: 'thin',
          capturedAt: '2026-08-16T02:00:00.000Z',
          rows: makeRows(1, { price: 1 }),
        }),
        makeSnapshot({ id: 'fat', capturedAt: '2026-08-17T02:00:00.000Z', rows: makeRows(9) }),
      ],
      FIXED_CLOCK,
    );

    expect(baseline.nullRate.price).toBe(0.1);
  });

  it('ignores a ready-but-empty capture instead of letting it drag the baseline down', () => {
    const withEmptyNight = [
      ...healthyWindow(),
      makeSnapshot({ id: 'empty', capturedAt: '2026-08-18T02:00:00.000Z', rows: [] }),
    ];

    const baseline = computeBaseline(withEmptyNight, FIXED_CLOCK);

    expect(baseline.sampleIds).toEqual(['s1', 's2', 's3', 's4']);
    expect(baseline.rowCount).toEqual({ mean: 4, stdDev: 2, min: 2, max: 6 });
    expect(baseline.nullRate.price).toBe(0.25);
  });

  it('ignores captures that never reached ready', () => {
    const withUnfinished = [
      ...healthyWindow(),
      makeSnapshot({
        id: 'failed',
        capturedAt: '2026-08-18T02:00:00.000Z',
        status: 'failed',
        rows: makeRows(40),
      }),
      makeSnapshot({ id: 'running', capturedAt: '2026-08-18T03:00:00.000Z', status: 'running' }),
    ];

    const baseline = computeBaseline(withUnfinished, FIXED_CLOCK);

    expect(baseline.sampleIds).toEqual(['s1', 's2', 's3', 's4']);
    expect(baseline.rowCount.max).toBe(6);
  });

  it('refuses to baseline mutated snapshots', () => {
    const window = [
      ...healthyWindow(),
      makeSnapshot({
        id: 'm1',
        capturedAt: '2026-08-18T02:00:00.000Z',
        provenance: { derivedFrom: 's4', mutation: 'rows-collapsed', expectBreak: true },
      }),
    ];

    expect(() => computeBaseline(window, FIXED_CLOCK)).toThrow(BaselineError);
    expect(() => computeBaseline(window, FIXED_CLOCK)).toThrow(/m1/);
  });

  it('throws on an empty window', () => {
    expect(() => computeBaseline([], FIXED_CLOCK)).toThrow(BaselineError);
  });

  it('throws when every capture in the window is ready-but-empty', () => {
    const allEmpty = [
      makeSnapshot({ id: 'e1', capturedAt: '2026-08-16T02:00:00.000Z', rows: [] }),
      makeSnapshot({ id: 'e2', capturedAt: '2026-08-17T02:00:00.000Z', rows: [] }),
    ];

    expect(() => computeBaseline(allEmpty, FIXED_CLOCK)).toThrow(BaselineError);
  });

  it('throws when the window spans more than one collector', () => {
    const mixed = [
      makeSnapshot({ id: 's1', capturedAt: '2026-08-16T02:00:00.000Z' }),
      makeSnapshot({ id: 's2', capturedAt: '2026-08-17T02:00:00.000Z', collectorId: 'c_other' }),
    ];

    expect(() => computeBaseline(mixed, FIXED_CLOCK)).toThrow(BaselineError);
  });
});

// ---------------------------------------------------------------------------
// computeBaseline: per-retailer row counts
// ---------------------------------------------------------------------------

describe('computeBaseline rowCountByGroup', () => {
  /**
   * Four healthy nights, hand-built so every number is exact:
   *
   * | night | croma | reliance_digital | vijay_sales | total |
   * |-------|-------|------------------|-------------|-------|
   * | n1    | 3     | 2                | 0           | 5     |
   * | n2    | 5     | 0                | 0           | 5     |
   * | n3    | 3     | 2                | 0           | 5     |
   * | n4    | 5     | 0                | 0           | 5     |
   *
   * The whole-run count is a flat 5 every night — the case that motivates this statistic:
   * reliance_digital going dark on two of the four nights is completely invisible in it.
   */
  const window = (): Snapshot[] => [
    makeSnapshot({
      id: 'n1',
      capturedAt: '2026-08-14T02:00:00.000Z',
      rows: mixedRows({ croma: 3, reliance_digital: 2 }),
    }),
    makeSnapshot({
      id: 'n2',
      capturedAt: '2026-08-15T02:00:00.000Z',
      rows: mixedRows({ croma: 5 }),
    }),
    makeSnapshot({
      id: 'n3',
      capturedAt: '2026-08-16T02:00:00.000Z',
      rows: mixedRows({ croma: 3, reliance_digital: 2 }),
    }),
    makeSnapshot({
      id: 'n4',
      capturedAt: '2026-08-17T02:00:00.000Z',
      rows: mixedRows({ croma: 5 }),
    }),
  ];

  it('computes exact per-retailer statistics over the window', () => {
    const baseline = computeBaseline(window(), FIXED_CLOCK);

    expect(baseline.rowCount).toEqual({ mean: 5, stdDev: 0, min: 5, max: 5 });
    expect(baseline.rowCountByGroup).toEqual({
      croma: { mean: 4, stdDev: 1, min: 3, max: 5 },
      reliance_digital: { mean: 1, stdDev: 1, min: 0, max: 2 },
      vijay_sales: { mean: 0, stdDev: 0, min: 0, max: 0 },
    });
  });

  it('counts a retailer dark night as zero instead of skipping the night', () => {
    const baseline = computeBaseline(window(), FIXED_CLOCK);

    // reliance_digital delivered 2, 0, 2, 0. Skipping its dark nights would report a mean of
    // 2 with a min of 2 — a retailer that is dark half the time looking flawless. Counting
    // the zeros reports what it actually delivers.
    expect(baseline.rowCountByGroup['reliance_digital']?.mean).toBe(1);
    expect(baseline.rowCountByGroup['reliance_digital']?.min).toBe(0);
  });

  it('keeps a key for a retailer absent from the whole window, at zero', () => {
    const baseline = computeBaseline(window(), FIXED_CLOCK);

    // Never a single vijay_sales row: the key still exists, so the watcher's lookup is a
    // number rather than `undefined`.
    expect(Object.keys(baseline.rowCountByGroup).sort()).toEqual([
      'croma',
      'reliance_digital',
      'vijay_sales',
    ]);
    expect(baseline.rowCountByGroup.vijay_sales).toEqual({
      mean: 0,
      stdDev: 0,
      min: 0,
      max: 0,
    });
  });

  it('does not let an excluded snapshot contribute a zero to any retailer', () => {
    // A ready-but-empty capture is ambiguous (no rows, or expired) and is dropped whole, so
    // it never lands as a 0 in a retailer's series.
    const withEmptyNight = [
      ...window(),
      makeSnapshot({ id: 'empty', capturedAt: '2026-08-18T02:00:00.000Z', rows: [] }),
      makeSnapshot({
        id: 'failed',
        capturedAt: '2026-08-19T02:00:00.000Z',
        status: 'failed',
        rows: [],
      }),
    ];

    const baseline = computeBaseline(withEmptyNight, FIXED_CLOCK);

    expect(baseline.sampleIds).toEqual(['n1', 'n2', 'n3', 'n4']);
    expect(baseline.rowCountByGroup).toEqual({
      croma: { mean: 4, stdDev: 1, min: 3, max: 5 },
      reliance_digital: { mean: 1, stdDev: 1, min: 0, max: 2 },
      vijay_sales: { mean: 0, stdDev: 0, min: 0, max: 0 },
    });
  });

  it('separates a vanished retailer from an ordinary slow night', () => {
    // The event the whole statistic exists for: tonight's total sits inside a global
    // threshold, while croma's own count has collapsed to nothing.
    const baseline = computeBaseline(
      [
        makeSnapshot({
          id: 'n1',
          capturedAt: '2026-08-16T02:00:00.000Z',
          rows: mixedRows({ croma: 6, reliance_digital: 6, vijay_sales: 6 }),
        }),
        makeSnapshot({
          id: 'n2',
          capturedAt: '2026-08-17T02:00:00.000Z',
          rows: mixedRows({ croma: 6, reliance_digital: 6, vijay_sales: 6 }),
        }),
      ],
      FIXED_CLOCK,
    );
    const tonight = mixedRows({ reliance_digital: 6, vijay_sales: 6 });

    expect(tonight.length / baseline.rowCount.mean).toBeCloseTo(0.667, 3);
    expect(baseline.rowCountByGroup.croma).toEqual({ mean: 6, stdDev: 0, min: 6, max: 6 });
  });
});

// ---------------------------------------------------------------------------
// Store -> baseline, end to end
// ---------------------------------------------------------------------------

describe('recent() feeding computeBaseline', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'scrapeverse-baseline-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('baselines the last BASELINE_WINDOW nights only', async () => {
    const store = new SnapshotStore(root);
    for (const day of [8, 9, 10, 11, 12, 13, 14, 15, 16]) {
      const date = `2026-08-${String(day).padStart(2, '0')}`;
      await store.save(
        makeSnapshot({ id: `s${day}`, capturedAt: `${date}T02:00:00.000Z`, rows: makeRows(4) }),
      );
    }

    const baseline = computeBaseline(await store.recent(COLLECTOR, BASELINE_WINDOW), FIXED_CLOCK);

    expect(baseline.sampleIds).toEqual(['s10', 's11', 's12', 's13', 's14', 's15', 's16']);
    expect(baseline.rowCount).toEqual({ mean: 4, stdDev: 0, min: 4, max: 4 });
  });
});

// ---------------------------------------------------------------------------
// Fixture selection
// ---------------------------------------------------------------------------

describe('structuralSignature', () => {
  const healthy = makeSnapshot({ id: 'a', capturedAt: '2026-08-14T02:00:00.000Z', rows: boardRows() });

  it('is a stable sha256 hex digest', () => {
    expect(structuralSignature(healthy)).toMatch(/^[0-9a-f]{64}$/);
    expect(structuralSignature(healthy)).toBe(structuralSignature(healthy));
  });

  it('is unchanged by an ordinary night of moving values', () => {
    const ordinary = makeSnapshot({
      id: 'b',
      capturedAt: '2026-08-15T02:00:00.000Z',
      // Prices move, one item goes out of stock, and one croma row loses its list price —
      // but every retailer still extracts every field somewhere.
      rows: boardRows().map((row, index) =>
        index === 0 ? { ...row, price: 68990, listPrice: null, inStock: false } : row,
      ),
    });

    expect(structuralSignature(ordinary)).toBe(structuralSignature(healthy));
    expect(structuralDistance(healthy, ordinary)).toBe(0);
  });

  it('changes when a retailer stops extracting a field at all', () => {
    const broken = makeSnapshot({
      id: 'c',
      capturedAt: '2026-08-16T02:00:00.000Z',
      rows: boardRows().map((row) =>
        row.retailer === 'croma' ? { ...row, price: null, listPrice: null, currency: null } : row,
      ),
    });

    expect(structuralSignature(broken)).not.toBe(structuralSignature(healthy));
    // Three of the fifteen presence cells vanished.
    expect(structuralDistance(healthy, broken)).toBeCloseTo(0.2, 10);
  });

  it('scores a collapse to zero rows as maximum distance', () => {
    const collapsed = makeSnapshot({ id: 'z', capturedAt: '2026-08-16T02:00:00.000Z', rows: [] });

    expect(structuralDistance(healthy, collapsed)).toBe(1);
  });
});

describe('selectFixtureSet', () => {
  const healthy = (id: string, capturedAt: string, collectorId?: string): Snapshot =>
    makeSnapshot({
      id,
      capturedAt,
      rows: boardRows(),
      ...(collectorId === undefined ? {} : { collectorId }),
    });

  const brokenCroma = (id: string, capturedAt: string): Snapshot =>
    makeSnapshot({
      id,
      capturedAt,
      rows: boardRows().map((row) =>
        row.retailer === 'croma' ? { ...row, price: null, listPrice: null, currency: null } : row,
      ),
    });

  it('selects both halves of every consecutive pair that moves past the threshold', () => {
    const archive = [
      healthy('a', '2026-08-14T02:00:00.000Z'),
      healthy('b', '2026-08-15T02:00:00.000Z'),
      brokenCroma('c', '2026-08-16T02:00:00.000Z'),
      brokenCroma('d', '2026-08-17T02:00:00.000Z'),
    ];

    const selected = selectFixtureSet(archive);

    // b is the last healthy capture and c is the first broken one: the before/after pair.
    expect(selected.map((snapshot) => snapshot.snapshotId)).toEqual(['b', 'c']);
  });

  it('selects nothing from an archive of ordinary nights', () => {
    const archive = [
      healthy('a', '2026-08-14T02:00:00.000Z'),
      makeSnapshot({
        id: 'b',
        capturedAt: '2026-08-15T02:00:00.000Z',
        rows: boardRows().map((row, index) =>
          index === 0 ? { ...row, price: 68990, listPrice: null } : row,
        ),
      }),
      healthy('c', '2026-08-16T02:00:00.000Z'),
    ];

    expect(selectFixtureSet(archive)).toEqual([]);
  });

  it('never selects a mutated capture, and never pairs across the gap one leaves', () => {
    const archive = [
      healthy('a', '2026-08-14T02:00:00.000Z'),
      makeSnapshot({
        id: 'm1',
        capturedAt: '2026-08-15T02:00:00.000Z',
        rows: [],
        provenance: { derivedFrom: 'a', mutation: 'rows-collapsed', expectBreak: true },
      }),
      healthy('b', '2026-08-16T02:00:00.000Z'),
    ];

    expect(selectFixtureSet(archive)).toEqual([]);
  });

  it('ignores captures that never reached ready', () => {
    const archive = [
      healthy('a', '2026-08-14T02:00:00.000Z'),
      makeSnapshot({ id: 'f', capturedAt: '2026-08-15T02:00:00.000Z', status: 'failed', rows: [] }),
      healthy('b', '2026-08-16T02:00:00.000Z'),
    ];

    expect(selectFixtureSet(archive)).toEqual([]);
  });

  it('compares consecutive captures within a collector, never across collectors', () => {
    const archive = [
      healthy('a', '2026-08-14T02:00:00.000Z'),
      makeSnapshot({
        id: 'other',
        capturedAt: '2026-08-15T02:00:00.000Z',
        collectorId: 'c_other',
        rows: [],
      }),
      healthy('b', '2026-08-16T02:00:00.000Z'),
    ];

    expect(selectFixtureSet(archive)).toEqual([]);
  });

  it('honours a stricter threshold', () => {
    const archive = [
      healthy('a', '2026-08-14T02:00:00.000Z'),
      brokenCroma('b', '2026-08-15T02:00:00.000Z'),
    ];

    expect(selectFixtureSet(archive, { minDistance: 0.5 })).toEqual([]);
    expect(selectFixtureSet(archive, { minDistance: 0.2 }).map((s) => s.snapshotId)).toEqual([
      'a',
      'b',
    ]);
  });

  it('rejects a threshold outside [0, 1]', () => {
    expect(() => selectFixtureSet([], { minDistance: 1.5 })).toThrow(RangeError);
  });
});

// ---------------------------------------------------------------------------
// The baseline window, and which store it came from
//
// `SnapshotReader` is structural on purpose, so the "archive" in these tests is an object literal
// with three methods. No import of `src/archive/` appears in this file and none should: the point of
// the interface is that the detector cannot tell a directory from a cluster.
// ---------------------------------------------------------------------------

/** A reader over a fixed list. Stands in for the archive, and for anything else with history. */
function readerOver(held: readonly Snapshot[]): SnapshotReader {
  const sorted = [...held].sort((a, b) => (a.capturedAt < b.capturedAt ? -1 : 1));
  return {
    async load(_collectorId, snapshotId) {
      return sorted.find((snapshot) => snapshot.snapshotId === snapshotId) ?? null;
    },
    async list(collectorId) {
      return sorted.filter((snapshot) => snapshot.collectorId === collectorId);
    },
    async recent(collectorId, n) {
      const mine = sorted.filter((snapshot) => snapshot.collectorId === collectorId);
      return n <= 0 ? [] : mine.slice(Math.max(0, mine.length - n));
    },
  };
}

function night(day: number): Snapshot {
  return makeSnapshot({
    id: `snap-${String(day).padStart(2, '0')}`,
    capturedAt: `2026-08-${String(day).padStart(2, '0')}T02:00:00.000Z`,
  });
}

describe('windowFromHistory', () => {
  it('is the slice every caller wrote by hand: drop the capture under test, keep the tail', () => {
    const history = Array.from({ length: 10 }, (_unused, index) => night(index + 1));

    const window = windowFromHistory(history, BASELINE_WINDOW);

    // The property that matters is byte-identity with the expression it replaced, because the
    // default path of `watch:once` and `heal` has to be unchanged by the archive existing at all.
    expect(window.nights).toEqual(history.slice(0, -1).slice(-BASELINE_WINDOW));
    expect(window.origin).toBe('disk');
    expect(window.previous?.snapshotId).toBe('snap-09');
  });

  it('has no nights and no previous capture at cold start', () => {
    const window = windowFromHistory([night(1)], BASELINE_WINDOW);

    expect(window.nights).toEqual([]);
    expect(window.previous).toBeNull();
    expect(describeBaselineWindow(window)).toContain('no nights from this disk');
  });
});

describe('windowFromArchive', () => {
  it('reads the nights before the capture under test, from history that is not on this disk', async () => {
    // The case the whole flag exists for: two captures on disk, ninety nights in the archive.
    const archived = Array.from({ length: 30 }, (_unused, index) => night(index + 1));
    const under = night(30);

    const window = await windowFromArchive(readerOver(archived), under, BASELINE_WINDOW);

    expect(window.origin).toBe('archive');
    expect(window.nights).toHaveLength(BASELINE_WINDOW);
    expect(window.nights.map((snapshot) => snapshot.snapshotId)).toEqual([
      'snap-23', 'snap-24', 'snap-25', 'snap-26', 'snap-27', 'snap-28', 'snap-29',
    ]);
    expect(window.previous?.snapshotId).toBe('snap-29');
  });

  it('never lets the capture under test into its own baseline, however the archive holds it', async () => {
    const archived = [night(1), night(2), night(3)];

    const window = await windowFromArchive(readerOver(archived), night(3), BASELINE_WINDOW);

    expect(window.nights.map((snapshot) => snapshot.snapshotId)).toEqual(['snap-01', 'snap-02']);
  });

  it('drops captures newer than the one under test — another machine pushed tonight already', async () => {
    const archived = Array.from({ length: 12 }, (_unused, index) => night(index + 1));

    const window = await windowFromArchive(readerOver(archived), night(6), 3);

    expect(window.nights.map((snapshot) => snapshot.snapshotId)).toEqual(['snap-03', 'snap-04', 'snap-05']);
  });

  it('says how many nights it found, so a short window is visible rather than silent', async () => {
    const window = await windowFromArchive(readerOver([night(1), night(2), night(3)]), night(3), 7);

    expect(describeBaselineWindow(window)).toBe('2 nights from the MongoDB archive, 2026-08-01 to 2026-08-02');
  });

  it('over-reads past the window, and the bound is stated rather than unlimited', async () => {
    let asked = 0;
    const reader = readerOver([night(1), night(2)]);
    const counted: SnapshotReader = {
      ...reader,
      async recent(collectorId, n) {
        asked = n;
        return reader.recent(collectorId, n);
      },
    };

    await windowFromArchive(counted, night(2), BASELINE_WINDOW);

    expect(asked).toBe(BASELINE_WINDOW + ARCHIVE_OVERREAD);
  });
});

describe('describeBaselineWindow', () => {
  it('names the store, because a fallback that was not announced is a silent one', () => {
    const disk = windowFromHistory([night(1), night(2), night(3)], BASELINE_WINDOW);

    expect(describeBaselineWindow(disk)).toBe('2 nights from this disk, 2026-08-01 to 2026-08-02');
  });

  it('does not print a span twice for a single night', () => {
    const one = windowFromHistory([night(1), night(2)], BASELINE_WINDOW);

    expect(describeBaselineWindow(one)).toBe('1 night from this disk, 2026-08-01');
  });
});
