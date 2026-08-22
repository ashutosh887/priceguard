/**
 * Tests for the heal-vs-rebuild classifier (`src/heal/classify.ts`).
 *
 * Everything here runs offline against fabricated artifacts: an envelope fixture shaped like
 * the ones `docs/runs/` holds, snapshots built by hand, and one baseline. No process spawns,
 * nothing bills. The rule under test is narrow on purpose: verdicts may only be derived from
 * what the artifact says, so every case below states its evidence first and its verdict second.
 */

import { describe, expect, it } from 'vitest';

import {
  parseSnapshotEnvelope,
  REBUILD_ERROR_CODE,
} from '../src/brightdata/index.js';
import type { Baseline, Clock, ProductRow, Retailer, Snapshot } from '../src/core/types.js';
import { classifyHeal } from '../src/heal/classify.js';
import { healEventForResult } from '../src/archive/heal-record.js';
import { estimateLoopCost } from '../src/heal/index.js';
import type { HealLoopResult } from '../src/heal/index.js';

const COLLECTOR = 'c_mp7x8a9b2c0d1e2f';
const FROZEN = new Date('2026-08-21T02:14:00.000Z');
const frozenClock: Clock = () => FROZEN;

/* ------------------------------------------------------------------- fixtures -- */

const HOSTS: Record<Retailer, string> = {
  croma: 'https://www.croma.com/laptop/p/',
  reliance_digital: 'https://www.reliancedigital.in/laptop/p/',
  vijay_sales: 'https://www.vijaysales.com/p/laptop-',
};

const RETAILERS: Retailer[] = ['croma', 'reliance_digital', 'vijay_sales'];

const URLS = RETAILERS.flatMap((retailer) =>
  [1, 2, 3, 4].map((index) => `${HOSTS[retailer]}${retailer}-${index}`),
);

function retailerOf(url: string): Retailer {
  if (url.includes('croma.com')) return 'croma';
  if (url.includes('reliancedigital.in')) return 'reliance_digital';
  return 'vijay_sales';
}

function healthyRow(url: string, index: number): ProductRow {
  return {
    sku: `SKU-${index}`,
    retailer: retailerOf(url),
    url,
    title: `Laptop ${index}`,
    price: 84990 + index,
    listPrice: 99990,
    currency: 'INR',
    inStock: true,
  };
}

/** The selector-drift shape: rows still arrive, the fields inside them came back empty. */
function emptiedRow(url: string, index: number): ProductRow {
  return { ...healthyRow(url, index), title: null, price: null, currency: null };
}

function snapshot(id: string, rows: ProductRow[], overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    snapshotId: id,
    collectorId: COLLECTOR,
    capturedAt: '2026-08-21T02:14:00.000Z',
    status: 'ready',
    rows,
    job: { pageLoads: rows.length, errorCode: null, errorMessage: null },
    ...overrides,
  };
}

const BASELINE: Baseline = {
  collectorId: COLLECTOR,
  sampleIds: ['s_1', 's_2', 's_3', 's_4'],
  rowCount: { mean: 12, stdDev: 0, min: 12, max: 12 },
  rowCountByGroup: {
    croma: { mean: 4, stdDev: 0, min: 4, max: 4 },
    reliance_digital: { mean: 4, stdDev: 0, min: 4, max: 4 },
    vijay_sales: { mean: 4, stdDev: 0, min: 4, max: 4 },
  },
  nullRate: { title: 0, price: 0, listPrice: 0.2, currency: 0, inStock: 0 },
  computedAt: '2026-08-21T00:00:00.000Z',
};

/* ---------------------------------------------------------------- rebuild -- */

describe('classifyHeal, rebuild-required', () => {
  it('reads a fabricated envelope whose free-text message carries the worker token', () => {
    // The shape the pinned CLI can actually produce: dist/utils/client.js throws the raw
    // response body as prose on non-2xx, so the token arrives inside a message line. The
    // lift into `errorCode` happens in our own parsing layer.
    const envelope = {
      status: 'failed',
      data: [],
      error_message: `TypeError: page.click is ${REBUILD_ERROR_CODE}`,
    };
    const broken = parseSnapshotEnvelope(envelope, {
      snapshotId: 's_worker',
      collectorId: COLLECTOR,
      capturedAt: frozenClock().toISOString(),
    });

    expect(broken.job.errorCode).toBe(REBUILD_ERROR_CODE);

    const classification = classifyHeal(broken, BASELINE);

    expect(classification.verdict).toBe('rebuild-required');
    // The quote is verbatim, the whole argument, and present because the verdict says rebuild.
    expect(classification.evidenceLine).toBe(`TypeError: page.click is ${REBUILD_ERROR_CODE}`);
    expect(classification.reason).toContain('frozen');
    expect(classification.settle).toBeNull();
  });

  it('quotes the errorCode field itself when no message line was stored', () => {
    const broken = snapshot('s_code_only', [], {
      status: 'failed',
      job: { pageLoads: 0, errorCode: REBUILD_ERROR_CODE, errorMessage: null },
    });

    const classification = classifyHeal(broken, BASELINE);

    expect(classification.verdict).toBe('rebuild-required');
    expect(classification.evidenceLine).toBe(`job.errorCode '${REBUILD_ERROR_CODE}'`);
  });

  it('finds the token in prose even when errorCode holds something else', () => {
    const broken = snapshot(
      's_prose',
      URLS.map(healthyRow),
      {
        status: 'ready',
        job: {
          pageLoads: 12,
          errorCode: 'cli_exit_1',
          errorMessage: `scrape failed: window.scroll is ${REBUILD_ERROR_CODE}`,
        },
      },
    );

    const classification = classifyHeal(broken, BASELINE);

    // The named code is ours, namespaced, and wrong about the platform; the platform's own
    // words win because they are the only thing that means rebuild.
    expect(classification.verdict).toBe('rebuild-required');
  });

  it('outranks a row collapse: a rebuild is proved, the collapse needs no reading', () => {
    const broken = snapshot('s_both', [], {
      status: 'ready',
      job: { pageLoads: 0, errorCode: REBUILD_ERROR_CODE, errorMessage: null },
    });

    expect(classifyHeal(broken, BASELINE).verdict).toBe('rebuild-required');
  });
});

/* ------------------------------------------------------------ heal-eligible -- */

describe('classifyHeal, heal-eligible', () => {
  it('classifies field-emptying over stable rows as the shape a heal repairs', () => {
    const broken = snapshot('s_selectors', URLS.map(emptiedRow));

    const classification = classifyHeal(broken, BASELINE);

    expect(classification.verdict).toBe('heal-eligible');
    expect(classification.evidenceLine).toBeNull();
    expect(classification.reason).toContain('price');
    expect(classification.reason).toContain('kept arriving');
  });

  it('stays silent below the same margins the drift watcher defends', () => {
    // inStock null on 5 of 12 rows sits under the watcher's 0.45 margin for that field, so
    // the classifier must not call it a break either: one threshold table, two readers.
    const rows = URLS.map((url, index) => ({
      ...healthyRow(url, index),
      inStock: index < 5 ? null : true,
    }));
    const classification = classifyHeal(snapshot('s_churn', rows), BASELINE);

    expect(classification.verdict).not.toBe('heal-eligible');
  });

  it('never classifies a semantically optional field going empty', () => {
    // Every listPrice gone at once is a sale ending, not a selector moving.
    const rows = URLS.map((url, index) => ({ ...healthyRow(url, index), listPrice: null }));
    const classification = classifyHeal(snapshot('s_sale', rows), BASELINE);

    expect(classification.verdict).toBe('unclear');
    expect(classification.reason).toContain('no break');
  });
});

/* ------------------------------------------------------------------ unclear -- */

describe('classifyHeal, unclear', () => {
  it('refuses to pick between readings on a bare row collapse', () => {
    const broken = snapshot('s_empty', []);

    const classification = classifyHeal(broken, BASELINE);

    expect(classification.verdict).toBe('unclear');
    expect(classification.reason).toContain('either');
    expect(classification.settle).toContain(REBUILD_ERROR_CODE);
  });

  it('says what a cold start is missing instead of guessing', () => {
    const broken = snapshot('s_first_night', URLS.map(emptiedRow));

    const classification = classifyHeal(broken, null);

    expect(classification.verdict).toBe('unclear');
    expect(classification.reason).toContain('no baseline');
    expect(classification.settle).toContain('baseline');
  });

  it('names other error codes without mistaking them for a rebuild or a heal', () => {
    const broken = snapshot('s_exit', URLS.map(healthyRow), {
      status: 'failed',
      job: { pageLoads: 0, errorCode: 'cli_exit_1', errorMessage: null },
    });

    const classification = classifyHeal(broken, BASELINE);

    expect(classification.verdict).toBe('unclear');
    expect(classification.reason).toContain('cli_exit_1');
  });

  it('admits there is no break to classify on a quiet capture', () => {
    const classification = classifyHeal(snapshot('s_fine', URLS.map(healthyRow)), BASELINE);

    expect(classification.verdict).toBe('unclear');
    expect(classification.reason).toContain('no break');
  });
});

/* ------------------------------------------------------------------- ledger -- */

describe('the classification reaching the heal ledger row', () => {
  const loopResult: HealLoopResult = {
    collectorId: COLLECTOR,
    outcome: 'failed',
    mutation: 'none',
    cost: estimateLoopCost({ urlCount: 2 }),
    prompt: { text: 'p', length: 1, included: [], dropped: [], fields: [], droppedFields: [] },
    healEnvelope: null,
    approveEnvelope: null,
    diff: null,
    verify: null,
    envelopePaths: [],
    messages: [],
  };

  it('carries the verdict onto the event when the caller computed one', () => {
    const event = healEventForResult({
      result: loopResult,
      trigger: 'row-drift',
      classification: 'rebuild-required',
      startedAt: frozenClock().toISOString(),
      recordedAt: frozenClock().toISOString(),
    });

    expect(event.classification).toBe('rebuild-required');
  });

  it('leaves the column absent on events recorded without one', () => {
    const event = healEventForResult({
      result: loopResult,
      trigger: 'row-drift',
      startedAt: frozenClock().toISOString(),
      recordedAt: frozenClock().toISOString(),
    });

    // Absence means "recorded before the classifier shipped", which must stay readable as
    // itself rather than collapsing into any of the three verdicts.
    expect('classification' in event).toBe(false);
  });
});
