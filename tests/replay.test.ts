import { describe, expect, it } from 'vitest';

import type {
  Baseline,
  CountStats,
  ProductRow,
  Retailer,
  Snapshot,
  Verdict,
  Watcher,
} from '../src/core/types.js';
import {
  applyMutation,
  classifyCorpus,
  DEFAULT_SEED,
  formatReport,
  generateSyntheticCorpus,
  getMutation,
  isPriorRelative,
  MUTATIONS,
  replay,
  STALENESS_MUTATIONS,
  SYNTHETIC_COLLECTOR_ID,
} from '../src/replay/index.js';

// ---------------------------------------------------------------------------
// Fixtures. Hand-built on purpose: this suite must run standalone, with no
// dependency on the snapshot store or on either real watcher.
// ---------------------------------------------------------------------------

const RETAILERS: Retailer[] = ['croma', 'reliance_digital', 'vijay_sales'];

function makeRow(index: number): ProductRow {
  const retailer = RETAILERS[index % RETAILERS.length] ?? 'croma';
  return {
    sku: `LAP-${String(Math.floor(index / RETAILERS.length)).padStart(3, '0')}`,
    retailer,
    url: `https://example.test/${retailer}/${index}`,
    title: `Laptop ${index}`,
    price: 50_000 + index * 1_000,
    listPrice: 60_000 + index * 1_000,
    currency: 'INR',
    inStock: index % 4 !== 0,
  };
}

function makeSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    snapshotId: 'snap-001',
    collectorId: 'c_test',
    capturedAt: '2026-08-18T02:14:00.000Z',
    status: 'ready',
    rows: Array.from({ length: 12 }, (_unused, index) => makeRow(index)),
    job: { pageLoads: 12, errorCode: null, errorMessage: null },
    ...overrides,
  };
}

/** Built through a helper so a new `Baseline` field lands in one place, not in every test. */
function makeBaseline(overrides: Partial<Baseline> = {}): Baseline {
  const perRetailer: CountStats = { mean: 4, stdDev: 0.2, min: 4, max: 4 };
  return {
    collectorId: 'c_test',
    sampleIds: ['snap-000'],
    rowCount: { mean: 12, stdDev: 0.5, min: 11, max: 12 },
    rowCountByGroup: {
      croma: perRetailer,
      reliance_digital: perRetailer,
      vijay_sales: perRetailer,
    },
    nullRate: { title: 0, price: 0, listPrice: 0.1, currency: 0, inStock: 0 },
    computedAt: '2026-08-18T02:00:00.000Z',
    ...overrides,
  };
}

const BASELINE: Baseline = makeBaseline();

/** Stub watchers with known behaviour, so the scorer's arithmetic can be checked exactly. */
function stubWatcher(name: string, decide: (snapshot: Snapshot) => boolean): Watcher {
  return {
    name,
    evaluate(snapshot: Snapshot): Verdict {
      const fired = decide(snapshot);
      return { watcher: name, snapshotId: snapshot.snapshotId, fired, reasons: [], evidence: {} };
    },
  };
}

const neverFires = stubWatcher('never', () => false);
const alwaysFires = stubWatcher('always', () => true);
/** A perfect detector: fires exactly when the staged break says it should. */
const oracle = stubWatcher('oracle', (snapshot) => snapshot.provenance?.expectBreak === true);

/**
 * The capture before the one under test — different values, same shape.
 *
 * Prices are moved so that "tonight's rows are last night's" is distinguishable from "tonight's
 * rows are tonight's", which is the entire point of the prior-relative mutation.
 */
function priorCapture(): Snapshot {
  const base = makeSnapshot({ snapshotId: 'snap-000', capturedAt: '2026-08-17T02:14:00.000Z' });
  return {
    ...base,
    rows: base.rows.map((row) => ({ ...row, price: (row.price ?? 0) + 7 })),
  };
}

function mutation(id: string) {
  const found = getMutation(id);
  if (found === undefined) throw new Error(`missing mutation ${id}`);
  return found;
}

// ---------------------------------------------------------------------------

describe('MUTATIONS catalogue', () => {
  it('covers both halves of the ground truth', () => {
    expect(MUTATIONS.filter((entry) => entry.breaking).length).toBeGreaterThanOrEqual(8);
    expect(MUTATIONS.filter((entry) => !entry.breaking).length).toBeGreaterThanOrEqual(5);
  });

  it('has unique ids', () => {
    const ids = MUTATIONS.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(MUTATIONS.map((entry) => [entry.id, entry] as const))(
    '%s leaves the input snapshot untouched',
    (_id, entry) => {
      const base = makeSnapshot();
      const prior = priorCapture();
      const before = structuredClone(base);
      const priorBefore = structuredClone(prior);
      // Every mutation is handed a prior capture; only the prior-relative ones read it. Both
      // inputs are checked, because a mutation that copies last night's rows by reference would
      // pass a purity test that only watched the base.
      applyMutation(base, entry, 7, prior);
      expect(base).toEqual(before);
      expect(prior).toEqual(priorBefore);
    },
  );

  it.each(MUTATIONS.map((entry) => [entry.id, entry] as const))(
    '%s stamps provenance with its own ground truth',
    (_id, entry) => {
      const staged = applyMutation(makeSnapshot(), entry, 7, priorCapture());
      expect(staged.provenance).toEqual({
        derivedFrom: 'snap-001',
        mutation: entry.id,
        expectBreak: entry.breaking,
      });
      expect(staged.snapshotId).toBe(`snap-001~${entry.id}`);
    },
  );

  it.each(MUTATIONS.map((entry) => [entry.id, entry] as const))(
    '%s is deterministic for a given seed',
    (_id, entry) => {
      expect(applyMutation(makeSnapshot(), entry, 99, priorCapture())).toEqual(
        applyMutation(makeSnapshot(), entry, 99, priorCapture()),
      );
    },
  );

  it('produces different jitter under a different seed', () => {
    const a = applyMutation(makeSnapshot(), mutation('ordinary-price-moves'), 1);
    const b = applyMutation(makeSnapshot(), mutation('ordinary-price-moves'), 2);
    expect(a.rows).not.toEqual(b.rows);
  });
});

describe('breaking mutations', () => {
  it('selector-moved-price nulls price everywhere', () => {
    const staged = applyMutation(makeSnapshot(), mutation('selector-moved-price'));
    expect(staged.rows.every((row) => row.price === null)).toBe(true);
  });

  it('selector-moved-partial hits exactly one retailer', () => {
    const staged = applyMutation(makeSnapshot(), mutation('selector-moved-partial'));
    const broken = new Set(
      staged.rows.filter((row) => row.price === null).map((row) => row.retailer),
    );
    expect(broken.size).toBe(1);
    expect(staged.rows.some((row) => row.price !== null)).toBe(true);
  });

  it('list-price-captured keeps price non-null but wrong', () => {
    const base = makeSnapshot();
    const staged = applyMutation(base, mutation('list-price-captured'));
    expect(staged.rows.every((row) => row.price !== null)).toBe(true);
    staged.rows.forEach((row, index) => {
      const original = base.rows[index];
      expect(row.price).toBe(original?.listPrice);
    });
  });

  it('rows-collapsed yields zero rows on a still-ready snapshot', () => {
    const staged = applyMutation(makeSnapshot(), mutation('rows-collapsed'));
    expect(staged.rows).toHaveLength(0);
    expect(staged.status).toBe('ready');
  });

  it('rows-halved drops one retailer entirely', () => {
    const base = makeSnapshot();
    const staged = applyMutation(base, mutation('rows-halved'));
    const remaining = new Set(staged.rows.map((row) => row.retailer));
    expect(remaining.size).toBe(RETAILERS.length - 1);
    expect(staged.rows.length).toBeLessThan(base.rows.length);
  });

  /**
   * The mutation that used to stage nothing.
   *
   * It left the rows untouched and moved `capturedAt` forward a day, which relative to its own base
   * is byte-identical to `identity` — an *ordinary* day in the same catalogue. These three tests are
   * the guard against it drifting back: the failure it names is last night's rows under tonight's
   * timestamp, and that is only expressible against the previous capture.
   */
  describe('stale-repeat', () => {
    it("copies the previous capture's rows in, and keeps tonight's timestamp", () => {
      const prior = priorCapture();
      const base = makeSnapshot();
      const staged = applyMutation(base, mutation('stale-repeat'), DEFAULT_SEED, prior);

      expect(staged.rows).toEqual(prior.rows);
      expect(staged.rows).not.toEqual(base.rows);
      expect(staged.capturedAt).toBe(base.capturedAt);
    });

    it('is not the identity mutation in disguise', () => {
      const prior = priorCapture();
      const base = makeSnapshot();
      const stale = applyMutation(base, mutation('stale-repeat'), DEFAULT_SEED, prior);
      const unchanged = applyMutation(base, mutation('identity'), DEFAULT_SEED, prior);
      expect(stale.rows).not.toEqual(unchanged.rows);
    });

    it('refuses to be staged without the previous capture, rather than staging something else', () => {
      expect(isPriorRelative(mutation('stale-repeat'))).toBe(true);
      expect(() => applyMutation(makeSnapshot(), mutation('stale-repeat'))).toThrow(
        /cannot be applied without one/,
      );
    });

    it('is the only prior-relative mutation, and is in both the frozen catalogue and its own block', () => {
      expect(MUTATIONS.filter(isPriorRelative).map((entry) => entry.id)).toEqual(['stale-repeat']);
      expect(STALENESS_MUTATIONS.map((entry) => entry.id)).toEqual(['stale-repeat']);
      // Kept in the frozen catalogue rather than moved out of it: removing a break the
      // pre-registered detector misses would raise its score by deleting a failure.
      expect(MUTATIONS).toContain(STALENESS_MUTATIONS[0]);
    });
  });
});

describe('non-breaking mutations', () => {
  it('no-discount-today leaves price intact while listPrice goes null', () => {
    const base = makeSnapshot();
    const staged = applyMutation(base, mutation('no-discount-today'));
    expect(staged.rows.map((row) => row.price)).toEqual(base.rows.map((row) => row.price));
    expect(staged.rows.filter((row) => row.listPrice === null).length).toBeGreaterThan(0);
  });

  it('ordinary-price-moves stays within +/-5% and never nulls a price', () => {
    const base = makeSnapshot();
    const staged = applyMutation(base, mutation('ordinary-price-moves'));
    staged.rows.forEach((row, index) => {
      const original = base.rows[index]?.price ?? 0;
      expect(row.price).not.toBeNull();
      expect(Math.abs((row.price ?? 0) - original) / original).toBeLessThanOrEqual(0.06);
    });
  });

  it('discontinued-sku drops one or two rows', () => {
    const base = makeSnapshot();
    const staged = applyMutation(base, mutation('discontinued-sku'));
    const dropped = base.rows.length - staged.rows.length;
    expect(dropped).toBeGreaterThanOrEqual(1);
    expect(dropped).toBeLessThanOrEqual(2);
  });

  it('stock-churn flips a minority of rows and changes nothing else', () => {
    const base = makeSnapshot();
    const staged = applyMutation(base, mutation('stock-churn'));
    const flipped = staged.rows.filter((row, index) => row.inStock !== base.rows[index]?.inStock);
    expect(flipped.length).toBeLessThan(base.rows.length / 2);
    expect(staged.rows.map((row) => row.price)).toEqual(base.rows.map((row) => row.price));
  });

  it('identity changes nothing but the provenance stamp', () => {
    const base = makeSnapshot();
    const staged = applyMutation(base, mutation('identity'));
    expect({ ...staged, snapshotId: base.snapshotId, provenance: undefined }).toEqual({
      ...base,
      provenance: undefined,
    });
  });
});

describe('replay scorer', () => {
  const bases = [
    makeSnapshot(),
    makeSnapshot({ snapshotId: 'snap-002', capturedAt: '2026-08-19T02:14:00.000Z' }),
  ];
  const breaking = MUTATIONS.filter((entry) => entry.breaking).length;
  const ordinary = MUTATIONS.length - breaking;
  /**
   * Trials the prior-relative mutation cannot be staged on: one per corpus, the oldest capture.
   * Named rather than inlined, because every expectation below has to carry it and a bare `- 1`
   * beside a denominator is exactly the sort of adjustment that stops being questioned.
   */
  const priorRelative = MUTATIONS.filter(isPriorRelative).length;
  const unstageable = priorRelative;

  function run(watchers: Watcher[]) {
    return replay({
      snapshots: bases,
      baseline: BASELINE,
      watchers,
      seed: 42,
      clock: () => new Date('2026-08-20T09:00:00.000Z'),
    });
  }

  it('counts every mutation against every usable base', () => {
    const report = run([neverFires]);
    expect(report.baseSnapshotIds).toEqual(['snap-001', 'snap-002']);
    expect(report.mutationCount).toBe(MUTATIONS.length);
    expect(report.totalTrials).toBe(MUTATIONS.length * bases.length - unstageable);
    expect(report.generatedAt).toBe('2026-08-20T09:00:00.000Z');
    expect(report.seed).toBe(42);
  });

  it('scores a watcher that never fires as zero catches and zero false alarms', () => {
    const [score] = run([neverFires]).watchers;
    expect(score).toMatchObject({
      watcher: 'never',
      caught: 0,
      totalBreaks: breaking * bases.length - unstageable,
      falseAlarms: 0,
      totalOrdinary: ordinary * bases.length,
      catchRate: 0,
      falseAlarmRate: 0,
    });
  });

  it('cannot be gamed: firing on everything scores a perfect catch rate AND a total false-alarm rate', () => {
    const [score] = run([alwaysFires]).watchers;
    expect(score?.catchRate).toBe(1);
    expect(score?.falseAlarmRate).toBe(1);
    expect(score?.caught).toBe(breaking * bases.length - unstageable);
    expect(score?.falseAlarms).toBe(ordinary * bases.length);
  });

  it('scores a perfect detector as 100% caught and 0% false alarms', () => {
    const [score] = run([oracle]).watchers;
    expect(score?.catchRate).toBe(1);
    expect(score?.falseAlarmRate).toBe(0);
  });

  it('breaks results down per mutation, per watcher', () => {
    const report = run([neverFires, oracle, alwaysFires]);
    const collapsed = report.byMutation.find((entry) => entry.mutationId === 'rows-collapsed');
    expect(collapsed?.breaking).toBe(true);
    expect(collapsed?.trials).toBe(bases.length);
    expect(collapsed?.firedByWatcher).toEqual({ never: 0, oracle: 2, always: 2 });

    const trap = report.byMutation.find((entry) => entry.mutationId === 'no-discount-today');
    expect(trap?.breaking).toBe(false);
    expect(trap?.firedByWatcher).toEqual({ never: 0, oracle: 0, always: 2 });
  });

  it('honours a restricted mutation list', () => {
    const report = replay({
      snapshots: bases,
      baseline: null,
      watchers: [oracle],
      mutations: [mutation('rows-collapsed'), mutation('identity')],
      seed: 42,
    });
    expect(report.totalTrials).toBe(4);
    expect(report.watchers[0]).toMatchObject({ caught: 2, totalBreaks: 2, falseAlarms: 0, totalOrdinary: 2 });
  });

  it('skips snapshots that are not usable mutation bases', () => {
    const report = replay({
      snapshots: [
        ...bases,
        makeSnapshot({ snapshotId: 'snap-failed', status: 'failed' }),
        makeSnapshot({ snapshotId: 'snap-empty', rows: [] }),
      ],
      baseline: BASELINE,
      watchers: [oracle],
      seed: 42,
    });
    expect(report.baseSnapshotIds).toEqual(['snap-001', 'snap-002']);
    expect(report.skippedSnapshotIds).toEqual(['snap-failed', 'snap-empty']);
  });

  it('rejects duplicate watcher names, which would collide in the tally', () => {
    expect(() => run([oracle, stubWatcher('oracle', () => false)])).toThrow(/duplicate watcher/);
  });
});

describe('formatReport', () => {
  const report = replay({
    snapshots: [makeSnapshot()],
    baseline: BASELINE,
    watchers: [neverFires, oracle],
    seed: 42,
    clock: () => new Date('2026-08-20T09:00:00.000Z'),
  });
  const text = formatReport(report);

  it('shows both watchers, both totals, and every mutation', () => {
    expect(text).toContain('never');
    expect(text).toContain('oracle');
    expect(text).toContain('BREAKS CAUGHT');
    expect(text).toContain('FALSE ALARMS');
    for (const entry of MUTATIONS) expect(text).toContain(entry.id);
  });

  it('reports counts alongside percentages so the sample size is visible', () => {
    // Seven breaks, not eight: a single-capture corpus has nothing for `stale-repeat` to repeat,
    // so the trial is not run and the denominator says seven rather than crediting a miss.
    expect(text).toMatch(/BREAKS CAUGHT.*0\/7 0%.*7\/7 100%/);
    expect(text).toMatch(/FALSE ALARMS.*0\/5 0%.*0\/5 0%/);
  });

  it('shows the ragged denominator per row rather than hiding it in the total', () => {
    const stale = report.byMutation.find((entry) => entry.mutationId === 'stale-repeat');
    expect(stale).toMatchObject({ trials: 0, skippedTrials: 1 });
    expect(text).toMatch(/stale-repeat\s+break\s+0\s/);
  });
});

// ---------------------------------------------------------------------------
// The synthetic corpus, and the banner that stops anyone mistaking it for
// measured evidence.
// ---------------------------------------------------------------------------

describe('synthetic corpus', () => {
  const corpus = generateSyntheticCorpus();

  it('regenerates byte-identically', () => {
    expect(generateSyntheticCorpus()).toEqual(corpus);
    expect(JSON.stringify(generateSyntheticCorpus())).toBe(JSON.stringify(corpus));
  });

  it('is 10 consecutive nightly ready captures under the synthetic collector id', () => {
    expect(corpus).toHaveLength(10);
    expect(corpus.every((snapshot) => snapshot.collectorId === SYNTHETIC_COLLECTOR_ID)).toBe(true);
    expect(corpus.every((snapshot) => snapshot.status === 'ready')).toBe(true);
    corpus.slice(1).forEach((snapshot, index) => {
      const previous = corpus[index];
      const gap = Date.parse(snapshot.capturedAt) - Date.parse(previous?.capturedAt ?? '');
      expect(gap).toBe(24 * 60 * 60 * 1000);
    });
  });

  it('is sized like the real board: 40-60 rows, 13-20 per retailer', () => {
    for (const snapshot of corpus) {
      expect(snapshot.rows.length).toBeGreaterThanOrEqual(40);
      expect(snapshot.rows.length).toBeLessThanOrEqual(60);
      for (const retailer of RETAILERS) {
        const count = snapshot.rows.filter((row) => row.retailer === retailer).length;
        expect(count).toBeGreaterThanOrEqual(13);
        expect(count).toBeLessThanOrEqual(20);
      }
    }
  });

  it('carries ordinary variation, or the false-alarm rate would be a fixture artefact', () => {
    const rows = corpus.flatMap((snapshot) => snapshot.rows);
    const discounted = rows.filter((row) => row.listPrice !== null).length;

    // A struck-through MRP only exists while a SKU is on sale — a minority, never none.
    expect(discounted).toBeGreaterThan(0);
    expect(discounted / rows.length).toBeLessThan(0.5);
    expect(rows.some((row) => row.inStock === false)).toBe(true);
    expect(rows.some((row) => row.price === null)).toBe(true);
    expect(rows.every((row) => row.price === null || row.price > 1_000)).toBe(true);

    // Prices must actually move night to night, or `ordinary-price-moves` proves nothing.
    const firstNight = corpus[0]?.rows ?? [];
    const lastNight = corpus[corpus.length - 1]?.rows ?? [];
    const moved = firstNight.filter((row) => {
      const later = lastNight.find((other) => other.sku === row.sku && other.retailer === row.retailer);
      return later !== undefined && later.price !== row.price;
    });
    expect(moved.length).toBeGreaterThan(0);
  });

  it('classifies collector ids as real, synthetic or mixed', () => {
    expect(classifyCorpus([])).toBe('empty');
    expect(classifyCorpus(['c_real'])).toBe('real');
    expect(classifyCorpus([SYNTHETIC_COLLECTOR_ID, SYNTHETIC_COLLECTOR_ID])).toBe('synthetic');
    expect(classifyCorpus(['c_real', SYNTHETIC_COLLECTOR_ID])).toBe('mixed');
  });
});

describe('synthetic-data banner', () => {
  function reportFor(snapshots: Snapshot[]) {
    return replay({ snapshots, baseline: BASELINE, watchers: [oracle], seed: 1 });
  }

  it('shouts when every base capture is invented', () => {
    const text = formatReport(reportFor(generateSyntheticCorpus({ nights: 2 })));
    expect(text).toContain('SYNTHETIC DATA — THIS IS NOT MEASURED EVIDENCE');
    expect(text).toContain('must not be quoted as a result');
    expect(text).toContain('fixtures/snapshots/README.md');
    // Repeated under the totals, which is the part that survives being cropped into a slide.
    expect(text).toContain('^ SYNTHETIC CORPUS');
    // And it comes first, before anything quotable.
    expect(text.indexOf('SYNTHETIC DATA')).toBeLessThan(text.indexOf('BREAKS CAUGHT'));
  });

  it('says so when real and synthetic captures are mixed', () => {
    const text = formatReport(
      reportFor([...generateSyntheticCorpus({ nights: 2 }), makeSnapshot({ snapshotId: 'real-1' })]),
    );
    expect(text).toContain('MIXED CORPUS — PART OF THIS IS SYNTHETIC DATA');
    expect(text).toContain('2 of 3 base captures were generated by seeded code');
  });

  it('stays quiet on a real corpus', () => {
    const text = formatReport(reportFor([makeSnapshot()]));
    expect(text).not.toContain('SYNTHETIC');
    expect(text).not.toContain('MIXED CORPUS');
  });
});
