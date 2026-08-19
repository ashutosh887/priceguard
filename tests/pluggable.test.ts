/**
 * The claim this file exists to check: the drift watcher measures *drift*, not prices.
 *
 * Everything here runs a second domain — job postings, whose row shape shares not one field
 * with the price board — through the **same** `createDriftWatcher` and `computeBaseline` the
 * price board uses. Nothing in `src/watch/` is imported differently, subclassed, or branched on.
 *
 * If a future change makes any test below need a line altered inside `src/watch/`, the schema
 * seam has stopped being real and the abstraction has become decoration. That is the point of
 * asserting it here rather than claiming it in the README.
 */

import { describe, expect, it } from 'vitest';

import { JOB_BOARD_SCHEMA, type JobRow } from '../src/core/domains.js';
import type { Baseline, Snapshot } from '../src/core/types.js';
import { computeBaseline } from '../src/store/baseline.js';
import { createDriftWatcher } from '../src/watch/drift-watcher.js';

const CLOCK = (): Date => new Date('2026-08-19T02:14:00.000Z');

function posting(board: string, n: number, overrides: Partial<JobRow> = {}): JobRow {
  return {
    jobKey: `${board}-${n}`,
    board,
    url: `https://${board}.example/jobs/${n}`,
    title: 'Senior Backend Engineer',
    company: 'Acme',
    locality: 'Bengaluru',
    employmentType: 'FULL_TIME',
    salaryMonthlyMin: 180000,
    validThrough: '2026-10-01',
    ...overrides,
  };
}

/** A night with `perBoard` postings from each of the three boards. */
function night(id: string, perBoard: number, overrides: Partial<JobRow> = {}): Snapshot<JobRow> {
  const rows = JOB_BOARD_SCHEMA.groups.flatMap((board) =>
    Array.from({ length: perBoard }, (_, i) => posting(board, i, overrides)),
  );
  return {
    snapshotId: id,
    collectorId: 'JOBS-1',
    capturedAt: `2026-08-${id.padStart(2, '0')}T02:00:00.000Z`,
    status: 'ready',
    rows,
    job: { pageLoads: null, errorCode: null, errorMessage: null },
  };
}

function jobBaseline(): Baseline {
  const window = ['10', '11', '12', '13', '14', '15', '16'].map((d) => night(d, 10));
  return computeBaseline(window, CLOCK, JOB_BOARD_SCHEMA);
}

const watcher = createDriftWatcher(undefined, JOB_BOARD_SCHEMA);

describe('a second domain through the unmodified drift watcher', () => {
  it('learns a baseline over a vocabulary with no price in it', () => {
    const baseline = jobBaseline();

    expect(baseline.rowCount.mean).toBe(30);
    expect(baseline.rowCountByGroup['apna']?.mean).toBe(10);
    // Every declared field gets a rate, and none of them is a price.
    expect(Object.keys(baseline.nullRate).sort()).toEqual(
      ['company', 'employmentType', 'locality', 'salaryMonthlyMin', 'title', 'validThrough'],
    );
  });

  it('fires on a ready snapshot that returned nothing', () => {
    const verdict = watcher.evaluate(night('17', 0), jobBaseline());

    expect(verdict.fired).toBe(true);
    expect(verdict.reasons.join(' ')).toContain('zero rows on a ready snapshot');
  });

  it('fires when one board goes dark, and names it in that domain the words', () => {
    const broken = night('17', 10);
    broken.rows = broken.rows.filter((row) => row.board !== 'apna');

    const verdict = watcher.evaluate(broken, jobBaseline());

    expect(verdict.fired).toBe(true);
    const reasons = verdict.reasons.join(' ');
    expect(reasons).toContain('apna returned 0 rows');
    // The consequence sentence comes from the schema, not from a literal in the watcher.
    expect(reasons).toContain('that board contributes nothing to the shortlist');
    expect(reasons).not.toContain('column on the board is blank');
    expect(verdict.evidence['boardRowCount.apna']).toBe(0);
  });

  it('fires when a field stops extracting while the rows keep arriving', () => {
    const verdict = watcher.evaluate(night('17', 10, { company: null }), jobBaseline());

    expect(verdict.fired).toBe(true);
    expect(verdict.reasons.join(' ')).toContain('company null on 30/30 rows');
  });

  it('stays quiet when the semantically optional field goes null across the catalogue', () => {
    // Most Indian postings do not publish a salary. A null rate over `salaryMonthlyMin`
    // measures employer disclosure habits, never extraction health — the same argument
    // `listPrice` forced on the price board, now carried by the schema rather than by a
    // constant the watcher imports.
    const verdict = watcher.evaluate(night('17', 10, { salaryMonthlyMin: null }), jobBaseline());

    expect(verdict.fired).toBe(false);
    expect(verdict.reasons).toEqual([]);
  });

  it('stays quiet on an ordinary night', () => {
    expect(watcher.evaluate(night('17', 10), jobBaseline()).fired).toBe(false);
  });
});
