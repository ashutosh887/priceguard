/**
 * The freshness watcher: tonight's rows against last night's.
 *
 * Two things are being checked here, and the second is the harder one.
 *
 * 1. It catches the repeat. A capture whose rows are the previous capture's, verbatim.
 * 2. **It stays silent on a quiet night**, which is the same shape seen from a summary and is why
 *    this rule did not exist for the first three days of the project. So the calibration itself is
 *    a test: every consecutive pair in the synthetic corpus is measured, and the *smallest*
 *    movement any of them shows has to sit clear of the threshold. If the corpus ever produces a
 *    night that genuinely did not move, this test fails rather than the detector crying wolf on it.
 */

import { describe, expect, it } from 'vitest';

import type { ProductRow, Snapshot } from '../src/core/types.js';
import { verdictClassOf } from '../src/core/types.js';
import type { JobRow } from '../src/core/domains.js';
import { JOB_BOARD_SCHEMA, PRICE_BOARD_SCHEMA } from '../src/core/domains.js';
import type { DriftSchema } from '../src/core/schema.js';
import {
  createDriftWatcher,
  createExpiryWatcher,
  createPlausibilityWatcher,
  createStalenessWatcher,
  DEFAULT_EXPIRY_CONFIG,
  DEFAULT_STALENESS_CONFIG,
  statusWatcher,
  valueDistance,
  valueSignature,
} from '../src/watch/index.js';
import {
  EXPIRY_MUTATIONS,
  applyMutation,
  generateSyntheticCorpus,
  generateSyntheticJobCorpus,
  getMutation,
  MUTATIONS,
  ORDINARY_MUTATIONS,
  replay,
  STALENESS_MUTATIONS,
} from '../src/replay/index.js';
import { computeBaseline } from '../src/store/index.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const RETAILERS = ['croma', 'reliance_digital', 'vijay_sales'] as const;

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
    snapshotId: 'snap-002',
    collectorId: 'c_test',
    capturedAt: '2026-08-18T02:14:00.000Z',
    status: 'ready',
    rows: Array.from({ length: 12 }, (_unused, index) => makeRow(index)),
    job: { pageLoads: 12, errorCode: null, errorMessage: null },
    ...overrides,
  };
}

/** Last night: the same board, every price a few rupees different. An ordinary night. */
function lastNight(overrides: Partial<Snapshot> = {}): Snapshot {
  const base = makeSnapshot({ snapshotId: 'snap-001', capturedAt: '2026-08-17T02:14:00.000Z' });
  return {
    ...base,
    rows: base.rows.map((row) => ({ ...row, price: (row.price ?? 0) + 20 })),
    ...overrides,
  };
}

/** Tonight, serving last night's cached page: identical rows, this capture's own timestamp. */
function repeatOf(prior: Snapshot, overrides: Partial<Snapshot> = {}): Snapshot {
  return makeSnapshot({ rows: structuredClone(prior.rows), ...overrides });
}

function verdictFor(snapshot: Snapshot, prior: Snapshot | null) {
  return createStalenessWatcher({ prior }).evaluate(snapshot, null);
}

// ---------------------------------------------------------------------------

describe('the freshness watcher catches the repeat', () => {
  it('fires when every row is value-identical to the previous capture', () => {
    const prior = lastNight();
    const verdict = verdictFor(repeatOf(prior), prior);

    expect(verdict.fired).toBe(true);
    expect(verdict.watcher).toBe('row-freshness');
    expect(verdictClassOf(verdict)).toBe('data-stale');
    expect(verdict.reasons[0]).toContain('value-identical to the previous capture snap-001');
    expect(verdict.evidence['valueDistance']).toBe(0);
    expect(verdict.evidence['unchangedRows']).toBe(12);
  });

  it('names the capture it is comparing against, so the alert is actionable', () => {
    const prior = lastNight();
    const verdict = verdictFor(repeatOf(prior), prior);
    expect(verdict.evidence['priorCapture']).toBe('snap-001');
    expect(verdict.evidence['priorCapturedAt']).toBe('2026-08-17T02:14:00.000Z');
    expect(verdict.evidence['hoursSincePrior']).toBe(24);
    // Both signatures print, because two identical prefixes are the fastest way for a human to
    // confirm the claim without trusting the arithmetic behind it.
    expect(verdict.evidence['valueSignature']).toBe(verdict.evidence['priorValueSignature']);
  });

  it('fires on a repeat where the only change is our own bookkeeping', () => {
    // Same rows, and the row *count* is normal, the null rate is normal, the values are all real
    // prices. Nothing but the comparison can see this.
    const prior = lastNight();
    const staged = repeatOf(prior);
    const baseline = computeBaseline([lastNight({ snapshotId: 'a' }), lastNight({ snapshotId: 'b' }), prior]);

    expect(createDriftWatcher().evaluate(staged, baseline).fired).toBe(false);
    expect(createPlausibilityWatcher().evaluate(staged, baseline).fired).toBe(false);
    expect(statusWatcher.evaluate(staged, baseline).fired).toBe(false);
    expect(verdictFor(staged, prior).fired).toBe(true);
  });

  it('reads only the previous capture, never the baseline', () => {
    // Handed a baseline and no prior it must be silent; handed a prior and no baseline it must
    // speak. That is the whole claim about where the evidence lives.
    const prior = lastNight();
    const staged = repeatOf(prior);
    const baseline = computeBaseline([prior]);

    expect(verdictFor(staged, null).fired).toBe(false);
    expect(createStalenessWatcher({ prior }).evaluate(staged, baseline).fired).toBe(true);
    expect(createStalenessWatcher({ prior }).evaluate(staged, null).fired).toBe(true);
  });
});

describe('the freshness watcher stays silent on a quiet night', () => {
  it('says nothing when the previous capture is genuinely different', () => {
    const prior = lastNight();
    const verdict = verdictFor(makeSnapshot(), prior);
    expect(verdict.fired).toBe(false);
    expect(verdict.reasons).toEqual([]);
    expect(verdict.evidence['valueDistance']).toBe(1);
  });

  it('says nothing when a single row moved anywhere on the board', () => {
    // The threshold argument, as a test. On a 12-row board one row changing scores ~0.15, and the
    // rule speaks only at zero, so the quietest imaginable real night still keeps it silent.
    const prior = lastNight();
    const rows = structuredClone(prior.rows);
    const first = rows[0];
    if (first === undefined) throw new Error('fixture has no rows');
    first.price = (first.price ?? 0) + 10;

    const verdict = verdictFor(makeSnapshot({ rows }), prior);
    expect(verdict.fired).toBe(false);
    expect(verdict.evidence['valueDistance']).toBeGreaterThan(DEFAULT_STALENESS_CONFIG.maxRepeatDistance);
  });

  it('counts a promotion starting as movement, because the digest covers the optional fields too', () => {
    // `listPrice` is skipped by the null-rate rule. Its absence is information, not breakage.
    // Here it is the opposite: a struck-through MRP appearing is proof the page is alive, and
    // every extra field in the digest can only make this watcher quieter.
    const prior = lastNight();
    const rows = structuredClone(prior.rows).map((row) => ({ ...row, listPrice: null }));
    expect(verdictFor(makeSnapshot({ rows }), prior).fired).toBe(false);
  });

  it('tells "out of stock" apart from "we could not read the stock badge"', () => {
    const prior = lastNight();
    const rows = structuredClone(prior.rows).map((row) => ({
      ...row,
      inStock: row.inStock === false ? null : row.inStock,
    }));
    expect(verdictFor(makeSnapshot({ rows }), prior).fired).toBe(false);
  });

  it('is silent at cold start, when there is no previous capture at all', () => {
    const verdict = verdictFor(makeSnapshot(), null);
    expect(verdict.fired).toBe(false);
    expect(verdict.evidence['priorCapture']).toContain('none');
  });

  it('refuses to compare a capture against itself', () => {
    const snapshot = makeSnapshot();
    const verdict = verdictFor(snapshot, structuredClone(snapshot));
    expect(verdict.fired).toBe(false);
    expect(String(verdict.evidence['priorCapture'])).toContain('that is this capture');
  });

  it('refuses a previous capture that was itself broken or empty', () => {
    const prior = lastNight();
    for (const unusable of [
      { ...prior, rows: [] },
      { ...prior, status: 'failed' as const },
      { ...prior, status: 'expired' as const },
    ]) {
      const verdict = verdictFor(repeatOf(prior), unusable);
      expect(verdict.fired).toBe(false);
      expect(String(verdict.evidence['priorCapture'])).toContain('not a healthy capture');
    }
  });

  it('refuses a "previous" capture that is actually newer', () => {
    const prior = lastNight({ capturedAt: '2026-08-19T02:14:00.000Z' });
    const verdict = verdictFor(repeatOf(prior), prior);
    expect(verdict.fired).toBe(false);
    expect(String(verdict.evidence['priorCapture'])).toContain('captured after this one');
  });

  it('says nothing on a snapshot that is not ready', () => {
    const prior = lastNight();
    for (const status of ['running', 'failed', 'expired', 'unknown'] as const) {
      const verdict = verdictFor(repeatOf(prior, { status }), prior);
      expect(verdict.fired).toBe(false);
      expect(verdict.evidence['rowsCompared']).toContain('status is not ready');
    }
  });

  it('leaves the empty-capture break to the row-count rule instead of scoring it twice', () => {
    // Zero rows against zero rows is a perfect repeat by arithmetic, and it is not this rule's
    // break: `row-drift` fires on `ready` with no rows, with or without any history.
    const prior = lastNight();
    const collapsed = makeSnapshot({ rows: [] });
    expect(verdictFor(collapsed, prior).fired).toBe(false);
    expect(verdictFor(collapsed, { ...prior, rows: [] }).fired).toBe(false);
    expect(createDriftWatcher().evaluate(collapsed, null).fired).toBe(true);
  });

  it('does not measure a board too small for the measure to mean anything', () => {
    const prior = lastNight({ rows: Array.from({ length: 4 }, (_u, index) => makeRow(index)) });
    const verdict = verdictFor(repeatOf(prior, { rows: structuredClone(prior.rows) }), prior);
    expect(verdict.fired).toBe(false);
    expect(verdict.evidence['rowsCompared']).toContain(
      `4 rows < ${DEFAULT_STALENESS_CONFIG.minComparableRows}`,
    );
  });

  it('is pure: it edits neither the capture nor the one before it', () => {
    const prior = lastNight();
    const staged = repeatOf(prior);
    const priorBefore = structuredClone(prior);
    const stagedBefore = structuredClone(staged);
    verdictFor(staged, prior);
    expect(prior).toEqual(priorBefore);
    expect(staged).toEqual(stagedBefore);
  });
});

/**
 * The calibration, measured rather than asserted.
 *
 * `maxRepeatDistance` is 0 because every ordinary night in every corpus we hold moves ~99% of its
 * rows. This is that claim, executed. If the corpus ever generates a night that stood still, this
 * fails: which is the correct place for that surprise to appear.
 */
describe('the threshold is calibrated against every consecutive pair we have', () => {
  const corpus = generateSyntheticCorpus();
  const project = (snapshot: Snapshot) => snapshot.rows.map((row) => PRICE_BOARD_SCHEMA.project(row));

  it('never sees an ordinary night move less than 98% of the board', () => {
    const distances: number[] = [];
    for (let i = 1; i < corpus.length; i += 1) {
      const tonight = corpus[i];
      const prior = corpus[i - 1];
      if (tonight === undefined || prior === undefined) continue;
      distances.push(valueDistance(project(tonight), project(prior), PRICE_BOARD_SCHEMA.fields));
    }

    expect(distances).toHaveLength(corpus.length - 1);
    expect(Math.min(...distances)).toBeGreaterThan(0.98);
    // And the margin is the whole point: the closest ordinary night is nowhere near the threshold.
    expect(Math.min(...distances)).toBeGreaterThan(DEFAULT_STALENESS_CONFIG.maxRepeatDistance);
  });

  it('is quiet on every consecutive pair of the corpus, and fires on every repeat of one', () => {
    for (let i = 1; i < corpus.length; i += 1) {
      const tonight = corpus[i];
      const prior = corpus[i - 1];
      if (tonight === undefined || prior === undefined) continue;

      expect(verdictFor(tonight, prior).fired).toBe(false);
      expect(verdictFor({ ...tonight, rows: structuredClone(prior.rows) }, prior).fired).toBe(true);
    }
  });
});

describe('the measure itself', () => {
  const rows = makeSnapshot().rows.map((row) => PRICE_BOARD_SCHEMA.project(row));
  const fields = PRICE_BOARD_SCHEMA.fields;

  it('is 0 for identical rows in any order, and 1 for nothing in common', () => {
    expect(valueDistance(rows, [...rows].reverse(), fields)).toBe(0);
    expect(valueDistance(rows, [], fields)).toBe(1);
  });

  it('counts duplicate rows rather than collapsing them into one cell', () => {
    const first = rows[0];
    if (first === undefined) throw new Error('fixture has no rows');
    // Two copies of one row against one copy: half of that cell is unmatched, so the distance is
    // not zero. A set-based measure would call this identical and let a repeat hide behind it.
    expect(valueDistance([first, first], [first], fields)).toBeGreaterThan(0);
  });

  it('hashes values, not presence: the same board with new prices signs differently', () => {
    const moved = makeSnapshot().rows.map((row) => ({ ...row, price: (row.price ?? 0) + 1 }));
    expect(valueSignature(rows, fields)).not.toBe(
      valueSignature(moved.map((row) => PRICE_BOARD_SCHEMA.project(row)), fields),
    );
  });

  it('reads only the fields the schema declares', () => {
    // A field nobody declared cannot join the comparison. One volatile undeclared value would
    // otherwise be enough to hide a repeat behind.
    const declared = valueSignature(rows, fields);
    const withExtra = rows.map((row) => ({ group: row.group, fields: { ...row.fields, seenAt: Math.random() } }));
    expect(valueSignature(withExtra, fields)).toBe(declared);
  });
});

/**
 * Generic over the domain, which the plausibility watcher could not be.
 *
 * Nothing in `staleness.ts` mentions a price, and this is the check rather than the claim: the same
 * watcher, the same threshold, a vertical that shares no field with the price board.
 */
describe('the same rule on a second domain', () => {
  const jobRow = (index: number): JobRow => ({
    jobKey: `job-${index}`,
    board: (JOB_BOARD_SCHEMA.groups[index % JOB_BOARD_SCHEMA.groups.length] ?? 'wellfound') as JobRow['board'],
    url: `https://example.test/j/${index}`,
    title: `Backend Engineer ${index}`,
    company: `Company ${index}`,
    locality: 'Bengaluru',
    employmentType: 'FULL_TIME',
    postedAt: '2026-08-01',
    salaryMin: index % 3 === 0 ? null : 120_000 + index * 1_000,
    salaryMax: null,
    salaryUnit: index % 3 === 0 ? null : 'YEAR',
    validThrough: '2026-09-30',
  });

  const jobs = (overrides: Partial<Snapshot<JobRow>> = {}): Snapshot<JobRow> => ({
    snapshotId: 'jobs-002',
    collectorId: 'c_jobs',
    capturedAt: '2026-08-18T02:14:00.000Z',
    status: 'ready',
    rows: Array.from({ length: 12 }, (_unused, index) => jobRow(index)),
    job: { pageLoads: 12, errorCode: null, errorMessage: null },
    ...overrides,
  });

  const watcherFor = (prior: Snapshot<JobRow> | null) =>
    createStalenessWatcher<JobRow>({ prior, schema: JOB_BOARD_SCHEMA as DriftSchema<JobRow> });

  it('fires on a repeated job board and stays quiet when a posting expired', () => {
    const prior = jobs({ snapshotId: 'jobs-001', capturedAt: '2026-08-17T02:14:00.000Z' });
    expect(watcherFor(prior).evaluate(jobs({ rows: structuredClone(prior.rows) }), null).fired).toBe(
      true,
    );

    const moved = structuredClone(prior.rows);
    const first = moved[0];
    if (first === undefined) throw new Error('fixture has no rows');
    // One real value movement must break the repeat. The field has to be one the schema
    // declares: `validThrough` was dropped from JOB_BOARD_SCHEMA's measured fields because it
    // is structurally null on Wellfound, so a change to it alone cannot count as movement.
    first.salaryMin = (first.salaryMin ?? 120_000) + 1;
    expect(watcherFor(prior).evaluate(jobs({ rows: moved }), null).fired).toBe(false);
  });
});

/**
 * The harness plumbing, end to end.
 *
 * A watcher that needs the previous capture cannot be built once for a whole run, it would hold
 * one night's rows for every trial. This is the factory path, scored over the real corpus.
 */
describe('scored through the replay harness', () => {
  const corpus = generateSyntheticCorpus();

  const report = replay({
    snapshots: corpus,
    baseline: computeBaseline(corpus.slice(0, 7)),
    watchers: ({ prior }) => [
      statusWatcher,
      createDriftWatcher(),
      createPlausibilityWatcher(),
      createStalenessWatcher({ prior }),
    ],
    mutations: [...STALENESS_MUTATIONS, ...ORDINARY_MUTATIONS],
    seed: 20260818,
    clock: () => new Date('2026-08-20T09:00:00.000Z'),
  });

  const score = (watcher: string) => {
    const found = report.watchers.find((entry) => entry.watcher === watcher);
    if (found === undefined) throw new Error(`no score for ${watcher}`);
    return found;
  };

  it('catches every staged repeat, on nine of the ten captures', () => {
    const stale = report.byMutation.find((entry) => entry.mutationId === 'stale-repeat');
    expect(stale).toMatchObject({ trials: 9, skippedTrials: 1 });
    expect(score('row-freshness')).toMatchObject({ caught: 9, totalBreaks: 9, catchRate: 1 });
  });

  it('cries wolf on none of the fifty ordinary days', () => {
    expect(score('row-freshness')).toMatchObject({ falseAlarms: 0, totalOrdinary: 50 });
  });

  it('is the only watcher that can see the condition at all', () => {
    for (const blind of ['status-polling', 'row-drift', 'value-plausibility']) {
      expect(score(blind).caught).toBe(0);
    }
  });

  it('keeps the repeat in the frozen catalogue, where it is still a miss', () => {
    const frozen = replay({
      snapshots: corpus,
      baseline: computeBaseline(corpus.slice(0, 7)),
      watchers: [statusWatcher, createDriftWatcher()],
      mutations: MUTATIONS,
      seed: 20260818,
    });
    const stale = frozen.byMutation.find((entry) => entry.mutationId === 'stale-repeat');
    expect(stale).toMatchObject({ trials: 9, firedByWatcher: { 'status-polling': 0, 'row-drift': 0 } });
    // 79, not 80: the ragged denominator is the honest cost of the mutation staging the failure it
    // names. The rate it is divided into is unchanged.
    expect(frozen.watchers.find((entry) => entry.watcher === 'row-drift')).toMatchObject({
      caught: 60,
      totalBreaks: 79,
    });
  });

  it('refuses a factory that returns a different watcher set per trial', () => {
    expect(() =>
      replay({
        snapshots: corpus,
        baseline: null,
        watchers: ({ prior }) =>
          prior === null ? [statusWatcher] : [statusWatcher, createDriftWatcher()],
        mutations: ORDINARY_MUTATIONS,
        seed: 1,
      }),
    ).toThrow(/same watchers, in the same order/);
  });
});

/**
 * The expiry watcher: what a row says about its own age.
 *
 * This is the fifth signal and the only one that needs no history. Where the freshness rule
 * above proves staleness by comparing captures, a job posting carries the proof inside itself:
 * `validThrough` in the past while the page still serves the row. The hard half of this watcher
 * is not catching the lapsed board, it is staying silent on the live one, because boards purge
 * lazily and a minority of expired-but-listed postings is an ordinary day. So most of this file
 * is about silence, exactly like the sections above.
 */
describe('the expiry watcher', () => {
  const CAPTURED_AT = '2026-08-18T02:14:00.000Z';

  const expiryJobRow = (index: number, validThrough: string | null): JobRow => ({
    jobKey: `job-${index}`,
    board: (JOB_BOARD_SCHEMA.groups[index % JOB_BOARD_SCHEMA.groups.length] ?? 'wellfound') as JobRow['board'],
    url: `https://example.test/j/${index}`,
    title: `Backend Engineer ${index}`,
    company: `Company ${index}`,
    locality: 'Bengaluru',
    employmentType: 'FULL_TIME',
    postedAt: '2026-08-01',
    salaryMin: 120_000 + index * 1_000,
    salaryMax: null,
    salaryUnit: index % 3 === 0 ? null : 'YEAR',
    validThrough,
  });

  const jobBoard = (
    validThrough: string | null | ((index: number) => string | null),
    overrides: Partial<Snapshot<JobRow>> = {},
  ): Snapshot<JobRow> => ({
    snapshotId: 'jobs-100',
    collectorId: 'c_jobs',
    capturedAt: CAPTURED_AT,
    status: 'ready',
    rows: Array.from({ length: 12 }, (_unused, index) =>
      expiryJobRow(index, typeof validThrough === 'function' ? validThrough(index) : validThrough),
    ),
    job: { pageLoads: 12, errorCode: null, errorMessage: null },
    ...overrides,
  });

  const verdictFor = (snapshot: Snapshot<JobRow>) =>
    createExpiryWatcher<JobRow>({ schema: JOB_BOARD_SCHEMA as DriftSchema<JobRow> }).evaluate(
      snapshot,
      null,
    );

  it('fires when every dated posting expired before this capture, needing no history at all', () => {
    // The whole point, stated as a call signature: the verdict arrives with `null` for a
    // baseline and no prior capture anywhere in the factory's options.
    const verdict = verdictFor(jobBoard('2026-08-17'));

    expect(verdict.fired).toBe(true);
    expect(verdict.watcher).toBe('row-expiry');
    expect(verdictClassOf(verdict)).toBe('data-stale');
    expect(verdict.reasons[0]).toContain('expires before this capture');
    expect(verdict.evidence).toMatchObject({ datedRows: 12, expiredRows: 12, expiredShare: 1 });
  });

  it('is the net the freshness rule cannot be on night one', () => {
    // Same capture, same absence of history: freshness has nothing to compare against and stays
    // quiet; expiry reads the proof out of the row.
    const staged = jobBoard('2026-08-17');
    expect(createStalenessWatcher<JobRow>({ prior: null }).evaluate(staged, null).fired).toBe(false);
    expect(verdictFor(staged).fired).toBe(true);
  });

  it('counts a date-only expiry as strict less-than, with zero grace', () => {
    // A date-only `validThrough` parses as midnight UTC of its day, so a posting expiring the
    // day this capture was taken is already past. That harshness is deliberate: grace belongs
    // in the share threshold, not in the clock. See ExpiryConfig.expiredShareToFire.
    const verdict = verdictFor(jobBoard('2026-08-18'));
    expect(verdict.fired).toBe(true);
    expect(verdict.evidence['expiredRows']).toBe(12);
  });

  it('says nothing while the advertised windows are still open', () => {
    const verdict = verdictFor(jobBoard('2026-09-30'));
    expect(verdict.fired).toBe(false);
    expect(verdict.reasons).toEqual([]);
    expect(verdict.evidence['expiredShare']).toBe(0);
  });

  it('sits through lazy-purge lag: some postings lapsed while most are live', () => {
    // THE false-alarm trap. Boards leave expired listings up for days; three of twelve past is
    // an ordinary Tuesday, not a cached template. Firing here would get the rule switched off.
    const lapsed = (index: number): string | null =>
      index % 4 === 0 ? '2026-08-14' : '2026-09-30';
    const verdict = verdictFor(jobBoard(lapsed));

    expect(verdict.fired).toBe(false);
    expect(verdict.evidence['datedRows']).toBe(12);
    expect(verdict.evidence['expiredRows']).toBe(3);
    expect(verdict.evidence['judged']).toContain('no');
  });

  it('says nothing about a board that publishes no expiries at all', () => {
    // Wellfound's ordinary Tuesday, structurally: zero dated rows is "cannot run", never
    // "all clear" dressed up as a measurement.
    const verdict = verdictFor(jobBoard(null));
    expect(verdict.fired).toBe(false);
    expect(verdict.evidence['datedRows']).toBe(0);
    expect(String(verdict.evidence['judged'])).toContain(
      `0 dated rows < ${DEFAULT_EXPIRY_CONFIG.minDatedRows}`,
    );
  });

  it('needs enough dated rows before the share means anything', () => {
    const few = jobBoard('2026-08-17', { rows: Array.from({ length: 6 }, (_u, i) => expiryJobRow(i, '2026-08-17')) });
    const verdict = verdictFor(few);
    expect(verdict.fired).toBe(false);
    expect(String(verdict.evidence['judged'])).toContain(
      `6 dated rows < ${DEFAULT_EXPIRY_CONFIG.minDatedRows}`,
    );
  });

  it('declares itself not applicable where the schema declares no expiry field', () => {
    // The price board declares none, so there is nothing to read. The evidence says so rather
    // than leaving a quiet verdict that looks like a clean bill of health.
    const verdict = createExpiryWatcher().evaluate(makeSnapshot(), null);

    expect(verdict.fired).toBe(false);
    expect(String(verdict.evidence['applicable'])).toMatch(/^no,/);
    expect(String(verdict.evidence['applicable'])).toContain('price-board');
  });

  it('names the field it reads when the schema does declare one', () => {
    const verdict = verdictFor(jobBoard('2026-09-30'));
    expect(verdict.evidence['applicable']).toBe('yes, via job-board.validThrough');
  });

  it('ignores dates it cannot parse rather than guessing', () => {
    const mixed = (index: number): string | null =>
      index === 0 ? 'not-a-date' : '2026-09-30';
    const verdict = verdictFor(jobBoard(mixed));

    expect(verdict.fired).toBe(false);
    expect(verdict.evidence['unreadableDates']).toBe(1);
    expect(verdict.evidence['datedRows']).toBe(11);
  });

  it('says nothing on a snapshot that is not ready', () => {
    for (const status of ['running', 'failed', 'expired', 'unknown'] as const) {
      const verdict = verdictFor(jobBoard('2026-08-17', { status }));
      expect(verdict.fired).toBe(false);
      expect(verdict.evidence['judged']).toContain('status is not ready');
    }
  });

  it('is pure: it edits neither the capture nor anything it was handed', () => {
    const staged = jobBoard('2026-08-17');
    const before = structuredClone(staged);
    verdictFor(staged);
    expect(staged).toEqual(before);
  });
});

/**
 * Block 4, scored through the harness.
 *
 * One break, three ordinary days, ten nights of a synthetic job board. The gate the CLI enforces
 * on exit code is asserted here directly: the expiry watcher catches every lapsed board with no
 * history, the other four score zero because none of them can read validity dates off rows, and
 * thirty ordinary days produce no false alarms, including the lazy-purge days that make firing
 * on any expired row unusable.
 */
describe('the expiry block scored through the replay harness', () => {
  const corpus = generateSyntheticJobCorpus();

  const report = replay<JobRow>({
    snapshots: corpus,
    baseline: computeBaseline(corpus.slice(0, 7)),
    watchers: ({ prior }) => [
      statusWatcher,
      createDriftWatcher(),
      createPlausibilityWatcher(),
      createStalenessWatcher<JobRow>({ prior, schema: JOB_BOARD_SCHEMA as DriftSchema<JobRow> }),
      createExpiryWatcher<JobRow>({ schema: JOB_BOARD_SCHEMA as DriftSchema<JobRow> }),
    ],
    mutations: EXPIRY_MUTATIONS,
    seed: 20260818,
    clock: () => new Date('2026-08-22T09:00:00.000Z'),
  });

  const score = (watcher: string) => {
    const found = report.watchers.find((entry) => entry.watcher === watcher);
    if (found === undefined) throw new Error(`no score for ${watcher}`);
    return found;
  };

  it('catches every staged lapsed board, and stages all ten trials', () => {
    const staged = report.byMutation.find((entry) => entry.mutationId === 'expired-listing-served');
    // Nothing prior-relative here: the proof needs no previous capture, so no trial is skipped.
    expect(staged).toMatchObject({ trials: 10, skippedTrials: 0 });
    expect(score('row-expiry')).toMatchObject({ caught: 10, totalBreaks: 10, catchRate: 1 });
  });

  it('cries wolf on none of the thirty ordinary job-board days', () => {
    expect(score('row-expiry')).toMatchObject({ falseAlarms: 0, totalOrdinary: 30 });
  });

  it('is the only watcher that can see the condition at all', () => {
    for (const blind of ['status-polling', 'row-drift', 'value-plausibility', 'row-freshness']) {
      expect(score(blind).caught).toBe(0);
    }
  });

  it('keeps the corpus honest: ordinary nights carry live windows and structural nulls', () => {
    // Measured, not assumed. If the generator ever produces a night where every dated window
    // has closed, the false-alarm claim above is an artefact and this fails first.
    for (const night of corpus) {
      const dated = night.rows.filter((row) => row.validThrough !== null && !Number.isNaN(Date.parse(row.validThrough)));
      const expired = dated.filter((row) => Date.parse(row.validThrough ?? '') < Date.parse(night.capturedAt));
      expect(dated.length).toBeGreaterThanOrEqual(DEFAULT_EXPIRY_CONFIG.minDatedRows);
      expect(expired.length).toBeLessThan(dated.length);
      // Wellfound never publishes the field, so every night exercises the absent-as-information path too.
      expect(night.rows.some((row) => row.board === 'wellfound' && row.validThrough === null)).toBe(true);
    }
  });

  it('stages purely, like every mutation in the catalogue', () => {
    const base = corpus[1];
    if (base === undefined) throw new Error('corpus is empty');
    const mutation = EXPIRY_MUTATIONS.find((entry) => entry.id === 'expired-listing-served');
    if (mutation === undefined) throw new Error('expiry catalogue lost its break');
    const before = structuredClone(base);
    applyMutation(base, mutation, 99, null);
    expect(base).toEqual(before);
  });

  it('leaves the price-board catalogues untouched by the second domain', () => {
    // The job shapes must never be stageable onto price rows: `getMutation`, `--break` and the
    // site's break explorer all resolve ids through ALL_MUTATIONS, which stays ProductRow-only.
    expect(getMutation('expired-listing-served')).toBeUndefined();
    expect(MUTATIONS.flatMap((entry) => entry.id)).not.toContain('live-listings');
  });
});
