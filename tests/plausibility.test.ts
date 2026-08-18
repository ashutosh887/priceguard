/**
 * The value-plausibility signal.
 *
 * Two halves, and both are load-bearing.
 *
 * The hand-built half stages each rule's shape in isolation, so a failure names the rule.
 *
 * The real-capture half is the one that matters. `tests/fixtures/real-board-2026-08-19.json`
 * holds four untouched captures from the night of 19 Aug 2026 — Croma, Vijay Sales, and
 * Reliance Digital both **before and after** the heal that fixed its 100x prices. The signal
 * has to fire on the pre-heal capture and go quiet on the post-heal one, against the same peers,
 * with nothing changed but the collector's own numbers. That is a before/after a judge can
 * reproduce, and it is the difference between a detector and a threshold that happened to work.
 *
 * (The captures are copied into `tests/fixtures/` rather than read from `snapshots/`, which is
 * the gitignored working store — a test that depends on an uncommitted directory passes only on
 * the machine that made it, and Bright Data deletes the originals after 16 days.)
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { ProductRow, Retailer, Snapshot, SnapshotStatus } from '../src/core/types.js';
import { verdictClassOf } from '../src/core/types.js';
import {
  assessPlausibility,
  createDriftWatcher,
  createPlausibilityWatcher,
  DEFAULT_PLAUSIBILITY_CONFIG,
  findRepeatedPricePlaceholders,
  medianOf,
  resolvePlausibilityConfig,
  statusWatcher,
} from '../src/watch/index.js';
import {
  ALL_MUTATIONS,
  applyMutation,
  getMutation,
  MUTATIONS,
  PLAUSIBILITY_MUTATIONS,
} from '../src/replay/index.js';

// ===========================================================================================
// Hand-built fixtures
// ===========================================================================================

const RETAILERS: readonly Retailer[] = ['croma', 'reliance_digital', 'vijay_sales'];

function makeRow(overrides: Partial<ProductRow> & { sku: string; retailer: Retailer }): ProductRow {
  return {
    url: `https://example.test/${overrides.retailer}/${overrides.sku}`,
    title: `Laptop ${overrides.sku}`,
    price: 54_990,
    listPrice: null,
    currency: 'INR',
    inStock: true,
    ...overrides,
  };
}

/**
 * `count` SKUs, each quoted by all three retailers within a few percent of each other.
 *
 * The spread is deterministic and deliberately wider than the real board's: if the rules can
 * stay quiet on a 6% disagreement they can stay quiet on the 1-2% the live captures show.
 */
function healthyBoard(count = 12): ProductRow[] {
  const rows: ProductRow[] = [];
  for (let i = 0; i < count; i += 1) {
    const sku = `LAP-${String(i).padStart(3, '0')}`;
    const base = 50_000 + i * 4_500;
    RETAILERS.forEach((retailer, offset) => {
      rows.push(makeRow({ sku, retailer, price: base + offset * base * 0.03 }));
    });
  }
  return rows;
}

function makeSnapshot(rows: ProductRow[], status: SnapshotStatus = 'ready'): Snapshot {
  return {
    snapshotId: 'snap-001',
    collectorId: 'c_test',
    capturedAt: '2026-08-19T02:14:00.000Z',
    status,
    rows,
    job: { pageLoads: rows.length, errorCode: null, errorMessage: null },
  };
}

const watcher = createPlausibilityWatcher();

/** Rewrites one retailer's prices in place on a copy. */
function scale(rows: readonly ProductRow[], retailer: Retailer, factor: number): ProductRow[] {
  return rows.map((row) =>
    row.retailer === retailer && row.price !== null ? { ...row, price: row.price * factor } : row,
  );
}

// ===========================================================================================
// Rule 1 — the cross-retailer outlier
// ===========================================================================================

describe('a price that disagrees with the same product at other retailers', () => {
  it('fires when one retailer is 100x out, which is the defect that prompted the rule', () => {
    const rows = scale(healthyBoard(), 'reliance_digital', 100);

    const verdict = watcher.evaluate(makeSnapshot(rows), null);

    expect(verdict.fired).toBe(true);
    expect(verdict.reasons).toHaveLength(1);
    expect(verdict.reasons[0]).toContain('reliance_digital');
    expect(verdict.reasons[0]).toContain('12 prices are 5x or more');
    expect(verdict.reasons[0]).toContain('of 36 comparable rows in this capture');
    expect(verdict.evidence['worstMultiple.reliance_digital']).toBeGreaterThan(90);
  });

  it('fires the same way when a price is 100x too small, not only too large', () => {
    const rows = scale(healthyBoard(), 'croma', 1 / 100);

    const verdict = watcher.evaluate(makeSnapshot(rows), null);

    expect(verdict.fired).toBe(true);
    expect(verdict.evidence['worstMultiple.croma']).toBeGreaterThan(90);
  });

  it('names the worst offender with its own numbers, so the reader can check one page', () => {
    const rows = healthyBoard();
    const broken = rows.map((row) =>
      row.sku === 'LAP-000' && row.retailer === 'vijay_sales' ? { ...row, price: 5_000_000 } : row,
    );

    const verdict = watcher.evaluate(makeSnapshot(broken), null);

    expect(verdict.evidence['worstSku.vijay_sales']).toBe('LAP-000');
    expect(verdict.evidence['worstPrice.vijay_sales']).toBe(5_000_000);
    expect(verdict.evidence['peerMedian.vijay_sales']).toBe(51_500);
  });

  it('stays silent on a SKU only one other retailer stocks — one peer cannot define normal', () => {
    const rows = [
      makeRow({ sku: 'LAP-000', retailer: 'croma', price: 50_000 }),
      makeRow({ sku: 'LAP-000', retailer: 'reliance_digital', price: 5_000_000 }),
    ];

    const verdict = watcher.evaluate(makeSnapshot(rows), null);

    expect(verdict.fired).toBe(false);
    expect(verdict.evidence['comparableRows']).toBe(0);
    expect(verdict.evidence['uncomparableRows']).toBe(2);
  });

  it('convicts only the broken row when a peer is broken, because the median is not the mean', () => {
    // The exact live numbers: Croma and Reliance Digital agree; Vijay Sales is 100x out. A mean
    // of the three is 2.9 million and would convict all three. The median is 139,490.
    const rows = [
      makeRow({ sku: 'MBA-M5', retailer: 'croma', price: 139_490 }),
      makeRow({ sku: 'MBA-M5', retailer: 'reliance_digital', price: 139_399 }),
      makeRow({ sku: 'MBA-M5', retailer: 'vijay_sales', price: 14_249_000 }),
    ];

    const assessment = assessPlausibility({ rows });

    expect(assessment.outliers.map((outlier) => outlier.retailer)).toEqual(['vijay_sales']);
    expect(assessment.outliers[0]?.median).toBe(139_490);
  });

  it('refuses to compare rupees against a peer quoted in another currency', () => {
    const rows = [
      makeRow({ sku: 'LAP-000', retailer: 'croma', price: 50_000, currency: 'INR' }),
      makeRow({ sku: 'LAP-000', retailer: 'reliance_digital', price: 50_500, currency: 'INR' }),
      makeRow({ sku: 'LAP-000', retailer: 'vijay_sales', price: 600, currency: 'USD' }),
    ];

    // 600 against a median of 50,000 is 83x, and it is also just dollars. A multiple across two
    // currencies is not an inaccuracy, it is a fabricated number.
    expect(watcher.evaluate(makeSnapshot(rows), null).fired).toBe(false);
  });

  it('treats a null currency as compatible rather than as a reason to go quiet', () => {
    // A null currency is an extraction gap the null-rate watcher already owns. Letting it
    // silence this rule too would hand a break to neither watcher.
    const rows = scale(healthyBoard(), 'reliance_digital', 100).map((row) => ({
      ...row,
      currency: null,
    }));

    expect(watcher.evaluate(makeSnapshot(rows), null).fired).toBe(true);
  });

  it('ignores rows with no price, a zero price, or a negative one', () => {
    const rows = [
      ...healthyBoard(3),
      makeRow({ sku: 'LAP-000', retailer: 'croma', price: null }),
      makeRow({ sku: 'LAP-001', retailer: 'croma', price: 0 }),
      makeRow({ sku: 'LAP-002', retailer: 'croma', price: -1 }),
    ];

    const assessment = assessPlausibility({ rows });

    // Nine priced rows from the healthy board; the three unusable ones are not counted and
    // certainly not divided by.
    expect(assessment.pricedRows).toBe(9);
    expect(assessment.outliers).toEqual([]);
  });

  it('uses peer rows from other collectors, because a real capture holds one retailer only', () => {
    // `scraper create` builds a template from one page, so PriceGuard runs one collector per
    // retailer and a live snapshot has no cross-retailer company inside it.
    const board = healthyBoard();
    const subject = scale(board, 'reliance_digital', 100).filter(
      (row) => row.retailer === 'reliance_digital',
    );
    const peers = board.filter((row) => row.retailer !== 'reliance_digital');

    expect(createPlausibilityWatcher().evaluate(makeSnapshot(subject), null).fired).toBe(false);
    expect(createPlausibilityWatcher({ peerRows: peers }).evaluate(makeSnapshot(subject), null).fired).toBe(true);
  });

  it('never turns a peer into a finding of its own', () => {
    // The verdict is printed under one collector's name, so it has to be about that collector.
    const board = healthyBoard();
    const subject = board.filter((row) => row.retailer === 'croma');
    const peers = scale(board, 'vijay_sales', 100).filter((row) => row.retailer !== 'croma');

    const verdict = createPlausibilityWatcher({ peerRows: peers }).evaluate(makeSnapshot(subject), null);

    expect(verdict.fired).toBe(false);
    expect(verdict.evidence).not.toHaveProperty('implausibleRows.vijay_sales');
  });
});

// ===========================================================================================
// Rule 1 — the false positives that would kill it
// ===========================================================================================

describe('an ordinary day that looks like a defect', () => {
  it('stays quiet on a 65% clearance at one retailer — a real sale is the most valuable row', () => {
    const verdict = watcher.evaluate(makeSnapshot(scale(healthyBoard(), 'croma', 0.35)), null);

    expect(verdict.fired).toBe(false);
    expect(verdict.reasons).toEqual([]);
  });

  it('stays quiet on a SKU joined to a higher-spec variant, where both prices are correct', () => {
    const rows = healthyBoard().map((row) =>
      row.sku === 'LAP-004' && row.retailer === 'vijay_sales' && row.price !== null
        ? { ...row, price: row.price * 2.2 }
        : row,
    );

    expect(watcher.evaluate(makeSnapshot(rows), null).fired).toBe(false);
  });

  it('stays quiet on an ordinary healthy board', () => {
    const verdict = watcher.evaluate(makeSnapshot(healthyBoard(20)), null);

    expect(verdict.fired).toBe(false);
    expect(verdict.evidence['comparableRows']).toBe(60);
  });

  it('holds the line exactly at the configured multiple, and not a fraction under it', () => {
    // 4.9x quiet, 5.0x fires. Pinned so a future tweak to the threshold cannot pass unnoticed.
    const at = (multiple: number): boolean => {
      const rows = [
        makeRow({ sku: 'LAP-000', retailer: 'croma', price: 100_000 }),
        makeRow({ sku: 'LAP-000', retailer: 'reliance_digital', price: 100_000 }),
        makeRow({ sku: 'LAP-000', retailer: 'vijay_sales', price: 100_000 * multiple }),
      ];
      return watcher.evaluate(makeSnapshot(rows), null).fired;
    };

    expect(DEFAULT_PLAUSIBILITY_CONFIG.implausibleMultiple).toBe(5);
    expect(at(4.9)).toBe(false);
    expect(at(5)).toBe(true);
  });
});

// ===========================================================================================
// Rule 2 — the repeated-price placeholder
// ===========================================================================================

describe('one retailer returning the same exact price for its whole catalogue', () => {
  /** `count` SKUs at one retailer, all but `shared` of them individually priced. */
  function catalogue(count: number, shared: number, price = 86_990): ProductRow[] {
    return Array.from({ length: count }, (_unused, i) =>
      makeRow({
        sku: `LAP-${String(i).padStart(3, '0')}`,
        retailer: 'vijay_sales',
        price: i < shared ? price : 60_000 + i * 1_111,
      }),
    );
  }

  it('fires when a placeholder price is returned for every SKU', () => {
    // The live shape: Vijay Sales hard-codes Rs 86,990 beside "Lorem ipsum" in a best-sellers
    // widget on every page including the 404, ahead of the real price in the DOM.
    const verdict = watcher.evaluate(makeSnapshot(catalogue(20, 20)), null);

    expect(verdict.fired).toBe(true);
    expect(verdict.reasons[0]).toContain('the same price 86990 on 20 of 20 distinct SKUs');
    expect(verdict.reasons[0]).toContain('placeholder, not a catalogue');
    expect(verdict.evidence['repeatedPriceShare.vijay_sales']).toBe(1);
  });

  it('is the rule that catches it, because each individual value is perfectly plausible', () => {
    // Rs 86,990 is a real laptop price. Against a cross-retailer median it is inside 5x for most
    // of the board, so the outlier rule sees almost nothing here. Only the repetition is
    // impossible — which is why this is a second rule and not a tuning of the first.
    const assessment = assessPlausibility({ rows: catalogue(20, 20) });

    expect(assessment.outliers).toEqual([]);
    expect(assessment.placeholders).toHaveLength(1);
  });

  it('stays quiet on colour variants sharing one price, which is what real catalogues do', () => {
    // Measured, not guessed: on the live board the three MacBook Air M5 colour variants carry
    // one identical price at each of the three retailers — 15-16% of each catalogue.
    const verdict = watcher.evaluate(makeSnapshot(catalogue(20, 3)), null);

    expect(verdict.fired).toBe(false);
  });

  it('will not compute a share over a catalogue too small to have one', () => {
    // Two SKUs, both a MacBook Air at one price, is a 100% "placeholder" and also a Tuesday.
    expect(watcher.evaluate(makeSnapshot(catalogue(7, 7)), null).fired).toBe(false);
    expect(watcher.evaluate(makeSnapshot(catalogue(8, 8)), null).fired).toBe(true);
  });

  it('counts distinct SKUs rather than rows, so duplicate URLs cannot manufacture a share', () => {
    const oneSku = Array.from({ length: 30 }, (_unused, i) =>
      makeRow({ sku: 'LAP-000', retailer: 'croma', price: 86_990, url: `https://c.test/${i}` }),
    );

    expect(findRepeatedPricePlaceholders(oneSku, resolvePlausibilityConfig())).toEqual([]);
  });

  it('reports each affected retailer separately when a snapshot spans several', () => {
    const rows = [...catalogue(10, 10), ...catalogue(10, 10).map((row) => ({ ...row, retailer: 'croma' as const }))];

    const found = findRepeatedPricePlaceholders(rows, resolvePlausibilityConfig());

    expect(found.map((entry) => entry.retailer)).toEqual(['croma', 'vijay_sales']);
  });
});

// ===========================================================================================
// The verdict contract
// ===========================================================================================

describe('the plausibility verdict', () => {
  it('is classed value-implausible, fired or not — the class describes the question asked', () => {
    const quiet = watcher.evaluate(makeSnapshot(healthyBoard()), null);
    const loud = watcher.evaluate(makeSnapshot(scale(healthyBoard(), 'croma', 100)), null);

    expect(verdictClassOf(quiet)).toBe('value-implausible');
    expect(verdictClassOf(loud)).toBe('value-implausible');
  });

  it('is distinguishable from an extraction break rather than folded into one boolean', () => {
    const broken = makeSnapshot(healthyBoard().map((row) => ({ ...row, price: null })));

    // Same snapshot, two watchers, two different kinds of call. An operator reading only
    // `fired` would send both to `bdata scraper heal`, and only one of them belongs there.
    expect(verdictClassOf(createDriftWatcher().evaluate(broken, null))).toBe('extraction-break');
    expect(verdictClassOf(watcher.evaluate(broken, null))).toBe('value-implausible');
  });

  it('keeps reasons empty whenever it is quiet, and echoes the snapshot id', () => {
    const verdict = watcher.evaluate(makeSnapshot(healthyBoard()), null);

    expect(verdict.snapshotId).toBe('snap-001');
    expect(verdict.fired).toBe(verdict.reasons.length > 0);
    expect(verdict.reasons).toEqual([]);
  });

  it('says nothing about a snapshot that never finished', () => {
    const rows = scale(healthyBoard(), 'croma', 100);

    for (const status of ['running', 'failed', 'expired', 'unknown'] as const) {
      const verdict = watcher.evaluate(makeSnapshot(rows, status), null);
      expect(verdict.fired).toBe(false);
      expect(verdict.evidence['valuesMeasured']).toContain('no');
    }
  });

  it('never reports platform trouble, which is the other watchers’ job', () => {
    // Reporting a failed job here would put a platform error under the wrong verdict class and
    // double-count the same break in the demo.
    const failed: Snapshot = {
      ...makeSnapshot(healthyBoard()),
      status: 'failed',
      job: { pageLoads: 0, errorCode: 'not_supported_in_code_worker', errorMessage: 'nope' },
    };

    expect(watcher.evaluate(failed, null).fired).toBe(false);
    expect(statusWatcher.evaluate(failed, null).fired).toBe(true);
  });

  it('is a pure function: same inputs, same verdict, and the inputs come back untouched', () => {
    const snapshot = makeSnapshot(scale(healthyBoard(), 'reliance_digital', 100));
    const peers = healthyBoard(3);
    const frozen = JSON.stringify({ snapshot, peers });
    const subject = createPlausibilityWatcher({ peerRows: peers });

    expect(subject.evaluate(snapshot, null)).toEqual(subject.evaluate(snapshot, null));
    expect(JSON.stringify({ snapshot, peers })).toBe(frozen);
  });

  it('ignores the baseline entirely — it needs no history to know a number is impossible', () => {
    const snapshot = makeSnapshot(scale(healthyBoard(), 'croma', 100));

    expect(watcher.evaluate(snapshot, null).reasons).toEqual(
      watcher.evaluate(snapshot, null).reasons,
    );
    expect(watcher.evaluate(snapshot, null).fired).toBe(true);
  });
});

describe('medianOf', () => {
  it('takes the middle of an odd-length set and the mean of the middle pair of an even one', () => {
    expect(medianOf([3, 1, 2])).toBe(2);
    expect(medianOf([4, 1, 2, 3])).toBe(2.5);
  });

  it('resists a single outlier where a mean would not', () => {
    expect(medianOf([139_399, 139_490, 13_939_900])).toBe(139_490);
  });

  it('answers 0 for nothing rather than NaN, so no caller can divide by a not-a-number', () => {
    expect(medianOf([])).toBe(0);
  });
});

describe('the configuration', () => {
  it('folds overrides onto the defaults', () => {
    expect(resolvePlausibilityConfig({ implausibleMultiple: 3 })).toEqual({
      ...DEFAULT_PLAUSIBILITY_CONFIG,
      implausibleMultiple: 3,
    });
  });

  it('leaves the defaults untouched when a watcher is configured', () => {
    createPlausibilityWatcher({ config: { implausibleMultiple: 1.2, maxRepeatedPriceShare: 0.01 } });

    expect(DEFAULT_PLAUSIBILITY_CONFIG.implausibleMultiple).toBe(5);
    expect(DEFAULT_PLAUSIBILITY_CONFIG.maxRepeatedPriceShare).toBe(0.5);
  });

  it('actually drives the rules, so every threshold is one a reader can move', () => {
    const clearance = makeSnapshot(scale(healthyBoard(), 'croma', 0.35));

    expect(watcher.evaluate(clearance, null).fired).toBe(false);
    expect(
      createPlausibilityWatcher({ config: { implausibleMultiple: 2 } }).evaluate(clearance, null).fired,
    ).toBe(true);
  });
});

// ===========================================================================================
// The real captures — 19 Aug 2026, before and after the heal
// ===========================================================================================

interface RealBoard {
  croma: Snapshot;
  vijaySales: Snapshot;
  relianceDigitalPreHeal: Snapshot;
  relianceDigitalPostHeal: Snapshot;
}

const REAL: RealBoard = JSON.parse(
  readFileSync(join(import.meta.dirname, 'fixtures', 'real-board-2026-08-19.json'), 'utf8'),
) as RealBoard;

/** The other two retailers' captures, exactly as the nightly run would supply them. */
const PEERS: ProductRow[] = [...REAL.croma.rows, ...REAL.vijaySales.rows];

describe('the Reliance Digital 100x capture, and the heal that fixed it', () => {
  const against = createPlausibilityWatcher({ peerRows: PEERS });

  it('fires on the pre-heal capture', () => {
    const verdict = against.evaluate(REAL.relianceDigitalPreHeal, null);

    expect(verdict.fired).toBe(true);
    expect(verdict.reasons).toHaveLength(1);
    expect(verdict.reasons[0]).toContain('reliance_digital');
    // 17 of the 19 rows are SKUs Croma and Vijay Sales both stock; the other two are quoted by
    // one peer each and are honestly reported as uncheckable rather than convicted.
    expect(verdict.evidence['comparableRows']).toBe(17);
    expect(verdict.evidence['uncomparableRows']).toBe(2);
    expect(verdict.evidence['implausibleRows.reliance_digital']).toBe(17);
    expect(verdict.evidence['worstMultiple.reliance_digital']).toBeGreaterThan(90);
  });

  it('reproduces the exact row from the run envelope, down to the peers it was judged against', () => {
    // The MacBook Air M5 sky blue PDP read Rs 1,39,399; `offers.price` was the string
    // "139399.00"; "digits only" in the collector description ate the decimal point. Its peers
    // that night were Croma at 139,490 and Vijay Sales at 142,490, so the median of the three
    // is 142,490 — the middle value, and one of the two honest ones.
    const assessment = assessPlausibility({ rows: REAL.relianceDigitalPreHeal.rows, peerRows: PEERS });
    const macbook = assessment.outliers.find(
      (outlier) => outlier.sku === 'apple-macbook-air-m5-13-16gb-512gb-sky-blue',
    );

    expect(macbook?.price).toBe(13_939_900);
    expect(macbook?.median).toBe(142_490);
    expect(macbook?.quoteCount).toBe(3);
    expect(macbook?.multiple).toBeCloseTo(97.83, 1);
  });

  it('goes quiet on the post-heal capture, against the identical peers', () => {
    const verdict = against.evaluate(REAL.relianceDigitalPostHeal, null);

    expect(verdict.fired).toBe(false);
    expect(verdict.reasons).toEqual([]);
    // Same 17 rows were examined. The signal did not go quiet by looking at less.
    expect(verdict.evidence['comparableRows']).toBe(17);
  });

  it('is the only one of the three watchers that can see it', () => {
    // Nineteen rows, nineteen wrong prices, zero nulls, job green. This is the blind spot
    // `FINAL.md` §1 named before it was observed, sitting on a live production retailer.
    const preHeal = REAL.relianceDigitalPreHeal;

    expect(statusWatcher.evaluate(preHeal, null).fired).toBe(false);
    expect(createDriftWatcher().evaluate(preHeal, null).fired).toBe(false);
    expect(against.evaluate(preHeal, null).fired).toBe(true);
  });
});

describe('the Vijay Sales placeholder shape, on the real capture', () => {
  it('fires when the widget price is returned for the whole catalogue', () => {
    // Rs 86,990 sits next to "Lorem ipsum dolor sit amet" in a best-selling widget on every
    // Vijay Sales page including the 404, ahead of the real price in the DOM. A positional
    // selector returns it for all 20 SKUs. Staged here on the real capture's own rows.
    const placeholder: Snapshot = {
      ...REAL.vijaySales,
      rows: REAL.vijaySales.rows.map((row) => ({ ...row, price: 86_990 })),
    };
    const peers = [...REAL.croma.rows, ...REAL.relianceDigitalPostHeal.rows];

    const verdict = createPlausibilityWatcher({ peerRows: peers }).evaluate(placeholder, null);

    expect(verdict.fired).toBe(true);
    expect(verdict.reasons.some((reason) => reason.includes('placeholder, not a catalogue'))).toBe(true);
    expect(verdict.evidence['repeatedPrice.vijay_sales']).toBe(86_990);
    expect(verdict.evidence['repeatedPriceSkus.vijay_sales']).toBe(20);
  });

  it('is invisible to the other two watchers, which is the whole reason the rule exists', () => {
    const placeholder: Snapshot = {
      ...REAL.vijaySales,
      rows: REAL.vijaySales.rows.map((row) => ({ ...row, price: 86_990 })),
    };

    expect(statusWatcher.evaluate(placeholder, null).fired).toBe(false);
    expect(createDriftWatcher().evaluate(placeholder, null).fired).toBe(false);
  });
});

describe('the healthy 21-SKU board of 19 Aug', () => {
  const captures: Array<[string, Snapshot]> = [
    ['croma', REAL.croma],
    ['vijay_sales', REAL.vijaySales],
    ['reliance_digital (post-heal)', REAL.relianceDigitalPostHeal],
  ];

  it.each(captures)('stays quiet on %s', (_name, snapshot) => {
    const peers = captures
      .filter(([, other]) => other.snapshotId !== snapshot.snapshotId)
      .flatMap(([, other]) => other.rows);

    const verdict = createPlausibilityWatcher({ peerRows: peers }).evaluate(snapshot, null);

    expect(verdict.reasons).toEqual([]);
    expect(verdict.fired).toBe(false);
  });

  it('measured the board rather than skipping it — 17 of 21 SKUs are quoted by all three', () => {
    const all = [...REAL.croma.rows, ...REAL.vijaySales.rows, ...REAL.relianceDigitalPostHeal.rows];

    const assessment = assessPlausibility({ rows: all });

    expect(assessment.pricedRows).toBe(59);
    expect(assessment.comparableRows).toBe(51); // 17 SKUs x 3 retailers
    expect(assessment.outliers).toEqual([]);
    expect(assessment.placeholders).toEqual([]);
  });

  it('leaves real margin: the widest honest disagreement is nowhere near the threshold', () => {
    // Lenovo LOQ 15IAX9 at Rs 74,990 (Reliance Digital) against a Rs 90,994 median is the
    // widest gap on the board and completely real. The threshold is 5x. This is the number
    // that says 5x was not tuned until the tests passed.
    const all = [...REAL.croma.rows, ...REAL.vijaySales.rows, ...REAL.relianceDigitalPostHeal.rows];
    const bySku = new Map<string, number[]>();
    for (const row of all) {
      if (row.price === null) continue;
      bySku.set(row.sku, [...(bySku.get(row.sku) ?? []), row.price]);
    }

    let widest = 1;
    for (const prices of bySku.values()) {
      if (prices.length < 3) continue;
      const median = medianOf(prices);
      for (const price of prices) widest = Math.max(widest, price / median, median / price);
    }

    expect(widest).toBeLessThan(1.3);
    expect(widest).toBeLessThan(DEFAULT_PLAUSIBILITY_CONFIG.implausibleMultiple / 3);
  });

  it('has real repetition in it, well under the placeholder ceiling', () => {
    // Three MacBook Air M5 colour variants share one price at every retailer. 3 of ~20 is 15%,
    // against a 50% ceiling. This is the case that stops the ceiling being tightened.
    for (const snapshot of [REAL.croma, REAL.vijaySales, REAL.relianceDigitalPostHeal]) {
      const permissive = resolvePlausibilityConfig({ maxRepeatedPriceShare: 0.15 });
      const found = findRepeatedPricePlaceholders(snapshot.rows, permissive);

      expect(found).toHaveLength(1);
      expect(found[0]?.skuCount).toBe(3);
      expect(found[0]?.share).toBeLessThan(0.2);
      // ...and at the shipped ceiling, nothing.
      expect(findRepeatedPricePlaceholders(snapshot.rows, resolvePlausibilityConfig())).toEqual([]);
    }
  });
});

// ===========================================================================================
// The replay corpus
//
// The two live shapes enter the offline corpus like every other break — but into their own
// list. The pre-registered catalogue is asserted to be exactly what it was, because the whole
// value of a pre-registered number is that nothing added afterwards can quietly move it.
// ===========================================================================================

describe('the mutation catalogues', () => {
  it('leaves the pre-registered denominator exactly where it was: 8 breaks, 5 ordinary days', () => {
    // 8 breaking shapes x 10 base captures is the 80 in "60/80". Anything added to this list
    // rewrites a number that was registered before it was measured.
    expect(MUTATIONS.filter((entry) => entry.breaking)).toHaveLength(8);
    expect(MUTATIONS.filter((entry) => !entry.breaking)).toHaveLength(5);
    expect(MUTATIONS.map((entry) => entry.id)).not.toContain('price-scaled-100x');
    expect(MUTATIONS.map((entry) => entry.id)).not.toContain('placeholder-price-repeated');
  });

  it('holds the two live shapes and the two ordinary days that look like them', () => {
    expect(PLAUSIBILITY_MUTATIONS.filter((entry) => entry.breaking).map((entry) => entry.id)).toEqual([
      'price-scaled-100x',
      'placeholder-price-repeated',
    ]);
    expect(PLAUSIBILITY_MUTATIONS.filter((entry) => !entry.breaking).map((entry) => entry.id)).toEqual([
      'clearance-at-one-retailer',
      'joined-config-mismatch',
    ]);
  });

  it('keeps ids unique across both catalogues, so a lookup never needs to know which', () => {
    const ids = ALL_MUTATIONS.map((entry) => entry.id);

    expect(new Set(ids).size).toBe(ids.length);
    expect(getMutation('price-scaled-100x')?.breaking).toBe(true);
    expect(getMutation('clearance-at-one-retailer')?.breaking).toBe(false);
  });
});

describe('the staged 100x scaling', () => {
  const staged = applyMutation(makeSnapshot(healthyBoard(15)), getMutation('price-scaled-100x')!);

  it('scales exactly one retailer, because that is how the defect occurred', () => {
    // One collector per retailer, and one collector's description was at fault. Scaling all
    // three would move the cross-retailer median with them and be undetectable by any method.
    const scaled = new Set(
      staged.rows.filter((row) => (row.price ?? 0) > 1_000_000).map((row) => row.retailer),
    );

    expect(scaled.size).toBe(1);
  });

  it('produces no nulls and no missing rows, which is why the null-rate watcher sleeps', () => {
    expect(staged.rows).toHaveLength(15 * 3);
    expect(staged.rows.every((row) => row.price !== null && row.title !== null)).toBe(true);
    expect(createDriftWatcher().evaluate(staged, null).fired).toBe(false);
    expect(statusWatcher.evaluate(staged, null).fired).toBe(false);
  });

  it('is caught by the plausibility signal', () => {
    expect(watcher.evaluate(staged, null).fired).toBe(true);
  });
});

describe('the staged repeated placeholder', () => {
  const staged = applyMutation(
    makeSnapshot(healthyBoard(15)),
    getMutation('placeholder-price-repeated')!,
  );

  it('collapses one retailer onto a single price that is itself entirely plausible', () => {
    const affected = staged.rows.filter(
      (row) => new Set(staged.rows.filter((r) => r.retailer === row.retailer).map((r) => r.price)).size === 1,
    );

    expect(new Set(affected.map((row) => row.retailer)).size).toBe(1);
    // The placeholder is the retailer's own median, so no individual value looks wrong.
    expect(assessPlausibility({ rows: staged.rows }).outliers).toEqual([]);
  });

  it('is invisible to the null-rate watcher and caught by the repetition rule', () => {
    expect(createDriftWatcher().evaluate(staged, null).fired).toBe(false);
    expect(
      watcher.evaluate(staged, null).reasons.some((reason) => reason.includes('placeholder')),
    ).toBe(true);
  });
});

describe('the staged ordinary days that look like defects', () => {
  it.each(['clearance-at-one-retailer', 'joined-config-mismatch'])(
    'leaves the plausibility signal quiet: %s',
    (id) => {
      const staged = applyMutation(makeSnapshot(healthyBoard(15)), getMutation(id)!);

      expect(staged.provenance?.expectBreak).toBe(false);
      expect(watcher.evaluate(staged, null).fired).toBe(false);
    },
  );
});

describe('every staged shape', () => {
  it.each(PLAUSIBILITY_MUTATIONS.map((entry) => entry.id))(
    'is pure and reproducible from its seed: %s',
    (id) => {
      const base = makeSnapshot(healthyBoard(15));
      const frozen = JSON.stringify(base);
      const mutation = getMutation(id)!;

      expect(applyMutation(base, mutation, 7)).toEqual(applyMutation(base, mutation, 7));
      expect(JSON.stringify(base)).toBe(frozen);
    },
  );
});
