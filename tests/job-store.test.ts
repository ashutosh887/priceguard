/**
 * The second vertical's store path: job envelopes in, detector-readable snapshots out.
 *
 * Two regressions are guarded here. The importer used to skip all three job boards as
 * "no recognisable retailer", because their URLs name none of the retail domains; and
 * `schemas/job-board.json` used to measure fields that whole boards never return, which
 * is a permanent false alarm built into the schema rather than into any scraper. Both are
 * pinned against the committed first captures, so neither can quietly move.
 */

import { readFileSync, statSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  EXAMPLES_DIR,
  JOB_COLLECTORS_KEY,
  boardOf,
  capturedAtFromStat,
  importCaptures,
  jobBoardHosts,
  parseCaptureManifest,
} from '../src/cli/import.js';
import { measuredFields } from '../src/core/schema.js';
import type { DriftSchema } from '../src/core/schema.js';
import type { Baseline, Snapshot } from '../src/core/types.js';
import { loadDriftSchemaFile } from '../src/schema/index.js';
import { SnapshotStore, validateOpaqueRow } from '../src/store/index.js';
import { createDriftWatcher } from '../src/watch/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXAMPLES = path.join(REPO_ROOT, EXAMPLES_DIR);
const SCHEMA_FILE = path.join(REPO_ROOT, 'schemas/job-board.json');

/** The curated first-night copies, by board. Verbatim bytes of docs/runs envelopes. */
const CAPTURE_FILES = {
  dice: 'job-dice-capture.json',
  builtin: 'job-builtin-capture.json',
  wellfound: 'job-wellfound-capture.json',
} as const;

/** The job collectors, from the `jobCollectors` map of the committed collectors.json. */
const JOBS = {
  dice: 'c_mt3rsa9421abdu6rmd',
  builtin: 'c_mt3rsbxs14odhzl3ra',
  wellfound: 'c_mt3rs8kw1vrmsw51ot',
} as const;

type Row = Record<string, unknown>;

let workspace: string;

beforeEach(async () => {
  workspace = await mkdtemp(path.join(tmpdir(), 'priceguard-job-store-'));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

/** One envelope's rows, read back from the committed curated copy. */
function capturedRows(board: keyof typeof CAPTURE_FILES): Row[] {
  return JSON.parse(readFileSync(path.join(EXAMPLES, CAPTURE_FILES[board]), 'utf8')) as Row[];
}

/**
 * Per-field presence for one envelope: how many rows carry the key with a value.
 * This is the measurement the schema reconciliation encodes, recomputed from bytes.
 */
function presence(rows: Row[]): Map<string, number> {
  const seen = new Map<string, number>();
  for (const row of rows) {
    for (const [key, value] of Object.entries(row)) {
      if (value !== undefined && value !== null && value !== '') {
        seen.set(key, (seen.get(key) ?? 0) + 1);
      } else {
        seen.set(key, seen.get(key) ?? 0);
      }
    }
  }
  return seen;
}

// ===========================================================================================
// Board identity, resolved the way the importer resolves it
// ===========================================================================================

describe('boardOf', () => {
  const doc = JSON.parse(readFileSync(path.join(REPO_ROOT, 'collectors.json'), 'utf8'));
  const hosts = jobBoardHosts(REPO_ROOT, doc);

  it('maps each board from its seed file hosts, www stripped', () => {
    expect(hosts.get('dice.com')).toBe('dice');
    expect(hosts.get('wellfound.com')).toBe('wellfound');
    expect(hosts.get('builtin.com')).toBe('builtin');
  });

  it("names the board from a row's echoed input URL", () => {
    const [row] = capturedRows('dice');
    expect(boardOf([row], hosts)).toBe('dice');
  });

  it('returns null for a retail URL, leaving it to retailerOf', () => {
    expect(boardOf([{ url: 'https://www.croma.com/p/324346' }], hosts)).toBeNull();
  });

  it('returns null when no row carries any URL', () => {
    expect(boardOf([{ title: 'x' }], hosts)).toBeNull();
  });

  it('tolerates a job collector whose seed file is missing', () => {
    const partial = { collectors: {}, jobCollectors: { dice: { seedFile: 'seeds/absent.txt' } } };
    expect(jobBoardHosts(REPO_ROOT, partial).size).toBe(0);
  });
});

// ===========================================================================================
// Import: the envelopes land as snapshots the detector can read
// ===========================================================================================

describe('importCaptures of the job envelopes', () => {
  it('keys them by the jobCollectors ids, not by any retail name', async () => {
    const outcome = await importCaptures({
      root: REPO_ROOT,
      from: EXAMPLES,
      to: path.join(workspace, 'store'),
    });

    expect(outcome.skipped).toEqual([]);
    const jobs = outcome.imported.filter((c) => c.board !== undefined);
    expect(new Set(jobs.map((c) => c.collectorId))).toEqual(new Set(Object.values(JOBS)));
    // captureFileNames is sorted, so this order is the directory's order.
    expect(jobs.map((c) => [c.file, c.board, c.rows])).toEqual([
      ['job-builtin-capture.json', 'builtin', 18],
      ['job-dice-capture.json', 'dice', 17],
      ['job-wellfound-capture.json', 'wellfound', 18],
    ]);
  });

  it('stores rows byte-for-byte as captured, plus only the board key', async () => {
    const storeDir = path.join(workspace, 'store');
    await importCaptures({ root: REPO_ROOT, from: EXAMPLES, to: storeDir });

    const store = new SnapshotStore<Row>(storeDir, validateOpaqueRow);
    const [snapshot] = await store.list(JOBS.dice);
    const original = capturedRows('dice');

    expect(snapshot?.status).toBe('ready');
    // Bare array with rows is proof the run finished, the same rule the retail parser uses.
    expect(snapshot?.job).toEqual({ pageLoads: null, errorCode: null, errorMessage: null });
    expect(snapshot?.rows).toHaveLength(original.length);
    original.forEach((row, index) => {
      expect(snapshot?.rows[index]).toEqual({ ...row, board: 'dice' });
    });
  });

  it('takes identity from the examples table, the same table a human reads', async () => {
    const manifest = parseCaptureManifest(readFileSync(path.join(EXAMPLES, 'README.md'), 'utf8'));

    expect(manifest.get('job-dice-capture.json')).toEqual({
      collectorId: JOBS.dice,
      capturedAt: '2026-08-22T04:16:45.000Z',
    });
    expect(manifest.get('job-builtin-capture.json')).toEqual({
      collectorId: JOBS.builtin,
      capturedAt: '2026-08-22T04:16:35.000Z',
    });
    expect(manifest.get('job-wellfound-capture.json')).toEqual({
      collectorId: JOBS.wellfound,
      capturedAt: '2026-08-22T04:16:12.000Z',
    });
  });

  it("falls back to the envelope's write time when nothing else states an instant", async () => {
    // A docs/runs-style layout: no README manifest, a filename carrying no timestamp.
    const source = path.join(workspace, 'runs');
    const repo = path.join(workspace, 'repo');
    await mkdir(path.join(repo, 'seeds'), { recursive: true });
    await mkdir(source, { recursive: true });
    await copyFile(path.join(REPO_ROOT, 'seeds/skus.json'), path.join(repo, 'seeds/skus.json'));
    await writeFile(
      path.join(repo, 'collectors.json'),
      JSON.stringify({
        collectors: {},
        jobCollectors: { dice: { collectorId: JOBS.dice, seedFile: 'seeds/dice.txt' } },
      }),
      'utf8',
    );
    await writeFile(
      path.join(repo, 'seeds/dice.txt'),
      'https://www.dice.com/job-detail/01c29728-416e-4dba-b373-27d1b4515289\n',
      'utf8',
    );
    await copyFile(
      path.join(EXAMPLES, CAPTURE_FILES.dice),
      path.join(source, 'job-run-tonight.json'),
    );

    const outcome = await importCaptures({ root: repo, from: source, to: path.join(repo, 'store') });

    expect(outcome.skipped).toEqual([]);
    const expected = new Date(
      statSync(path.join(source, 'job-run-tonight.json')).mtime,
    ).toISOString();
    expect(outcome.imported[0]?.capturedAt).toBe(expected);
  });

  it('names the missing key when a board has no collector id', async () => {
    const source = path.join(workspace, 'runs');
    const repo = path.join(workspace, 'repo');
    await mkdir(path.join(repo, 'seeds'), { recursive: true });
    await mkdir(source, { recursive: true });
    await copyFile(path.join(REPO_ROOT, 'seeds/skus.json'), path.join(repo, 'seeds/skus.json'));
    await writeFile(
      path.join(repo, 'collectors.json'),
      // A board known by its seed but carrying no id yet.
      JSON.stringify({ collectors: {}, jobCollectors: { dice: { seedFile: 'seeds/dice.txt' } } }),
      'utf8',
    );
    await writeFile(path.join(repo, 'seeds/dice.txt'), 'https://www.dice.com/jobs/1\n', 'utf8');
    await copyFile(
      path.join(EXAMPLES, CAPTURE_FILES.dice),
      path.join(source, 'job-run-tonight.json'),
    );

    const outcome = await importCaptures({ root: repo, from: source, to: path.join(repo, 'store') });

    expect(outcome.skipped).toEqual([
      {
        file: 'job-run-tonight.json',
        reason: `no collector id for board dice under ${JOB_COLLECTORS_KEY} in collectors.json`,
      },
    ]);
  });

  it('is idempotent, re-importing overwrites rather than accumulating', async () => {
    const storeDir = path.join(workspace, 'store');
    await importCaptures({ root: REPO_ROOT, from: EXAMPLES, to: storeDir });
    await importCaptures({ root: REPO_ROOT, from: EXAMPLES, to: storeDir });

    expect(await readdir(path.join(storeDir, JOBS.wellfound))).toHaveLength(1);
  });
});

// ===========================================================================================
// Schema reconciliation, pinned against the capture it was decided from
// ===========================================================================================

describe('schemas/job-board.json', () => {
  let schema: DriftSchema<unknown>;

  beforeEach(async () => {
    schema = await loadDriftSchemaFile(SCHEMA_FILE);
  });

  /**
   * The mechanical rule this file encodes: a field is measured only if the first capture
   * populates it on every board. Only title does. Both sides are asserted so neither can
   * move without failing here: what the schema measures, and what the capture held.
   */
  it('measures exactly the fields the first capture populated on every board', () => {
    expect(measuredFields(schema)).toEqual(['title']);
    expect(schema.optionalFields).toEqual([
      'company',
      'locality',
      'employmentType',
      'postedAt',
      'salaryMin',
    ]);
  });

  it('rests on presence facts that still hold in the committed bytes', () => {
    const boards = {
      dice: { rows: capturedRows('dice').length, seen: presence(capturedRows('dice')) },
      builtin: { rows: capturedRows('builtin').length, seen: presence(capturedRows('builtin')) },
      wellfound: {
        rows: capturedRows('wellfound').length,
        seen: presence(capturedRows('wellfound')),
      },
    };

    expect(boards.dice.rows).toBe(17);
    expect(boards.builtin.rows).toBe(18);
    expect(boards.wellfound.rows).toBe(18);

    // Title, the one measured field, on every row of every board.
    for (const board of ['dice', 'builtin', 'wellfound'] as const) {
      expect(boards[board].seen.get('title')).toBe(boards[board].rows);
    }

    // Company and posted_at: full on Dice and Wellfound, one stray row on Built In.
    expect(boards.dice.seen.get('company')).toBe(17);
    expect(boards.wellfound.seen.get('company')).toBe(18);
    expect(boards.builtin.seen.get('company')).toBe(1);
    expect(boards.builtin.seen.get('posted_at')).toBe(1);

    // Locality and employment type: partially populated somewhere on every board.
    expect(boards.builtin.seen.get('location')).toBe(4);
    expect(boards.wellfound.seen.get('employment_type')).toBe(8);

    // Salary: about half of Dice and Built In, most of Wellfound.
    expect(boards.dice.seen.get('salary_min')).toBe(9);
    expect(boards.builtin.seen.get('salary_min')).toBe(9);
    expect(boards.wellfound.seen.get('salary_min')).toBe(16);

    // valid_through: nowhere except the same stray Built In row.
    expect(boards.dice.seen.get('valid_through')).toBeUndefined();
    expect(boards.wellfound.seen.get('valid_through')).toBeUndefined();
    expect(boards.builtin.seen.get('valid_through')).toBe(1);
  });

  it('never arrived a JSON null anywhere: absence is an omitted key', () => {
    for (const file of Object.values(CAPTURE_FILES)) {
      const rows = JSON.parse(readFileSync(path.join(EXAMPLES, file), 'utf8')) as Row[];
      for (const row of rows) {
        for (const value of Object.values(row)) expect(value).not.toBeNull();
      }
    }
  });

  it('projects the snake_case keys the boards actually emit', () => {
    const cases: Array<[keyof typeof CAPTURE_FILES, number]> = [
      ['dice', 2],
      ['builtin', 5],
      ['wellfound', 0],
    ];

    for (const [board, index] of cases) {
      const row = capturedRows(board)[index];
      if (row === undefined) continue;
      const projected = schema.project({ ...row, board });

      expect(projected.group).toBe(board);
      expect(projected.fields).toEqual({
        title: row['title'],
        company: row['company'],
        locality: row['location'],
        employmentType: row['employment_type'],
        postedAt: row['posted_at'],
        salaryMin: row['salary_min'],
      });
    }
  });

  /**
   * What the reconciliation buys, stated as behaviour: Built In returns company on one
   * stray row of eighteen. Against a baseline that still expects the field everywhere,
   * the reconciled schema sleeps through it; a schema measuring company would fire every
   * single night forever, which is the false alarm this file refuses to build.
   */
  it('stays quiet on a structurally absent field that a measured-field schema would fire on', async () => {
    const storeDir = path.join(workspace, 'store');
    await importCaptures({ root: REPO_ROOT, from: EXAMPLES, to: storeDir });
    const store = new SnapshotStore<Row>(storeDir, validateOpaqueRow);
    const [tonight] = await store.list(JOBS.builtin);

    const baseline: Baseline = {
      collectorId: JOBS.builtin,
      sampleIds: ['n1', 'n2', 'n3'],
      rowCount: { mean: 18, stdDev: 0, min: 18, max: 18 },
      rowCountByGroup: {
        dice: { mean: 0, stdDev: 0, min: 0, max: 0 },
        builtin: { mean: 0, stdDev: 0, min: 0, max: 0 },
        wellfound: { mean: 0, stdDev: 0, min: 0, max: 0 },
      },
      nullRate: { title: 0, company: 0 },
      computedAt: '2026-08-25T00:00:00.000Z',
    };

    const verdict = createDriftWatcher(undefined, schema).evaluate(
      tonight as Snapshot<Row>,
      baseline,
    );

    expect(verdict.fired).toBe(false);
    expect(verdict.evidence['nullRate.company']).toBeUndefined();
  });

  it('still fires on the measured field when it stops extracting', async () => {
    const storeDir = path.join(workspace, 'store');
    await importCaptures({ root: REPO_ROOT, from: EXAMPLES, to: storeDir });
    const store = new SnapshotStore<Row>(storeDir, validateOpaqueRow);
    const [tonight] = await store.list(JOBS.builtin);

    const titlesGone: Snapshot<Row> = {
      ...(tonight as Snapshot<Row>),
      rows: (tonight as Snapshot<Row>).rows.map((row, index) =>
        index < 6 ? { ...row, title: undefined } : row,
      ),
    };
    const baseline: Baseline = {
      collectorId: JOBS.builtin,
      sampleIds: ['n1', 'n2', 'n3'],
      rowCount: { mean: 18, stdDev: 0, min: 18, max: 18 },
      rowCountByGroup: {
        dice: { mean: 0, stdDev: 0, min: 0, max: 0 },
        builtin: { mean: 0, stdDev: 0, min: 0, max: 0 },
        wellfound: { mean: 0, stdDev: 0, min: 0, max: 0 },
      },
      nullRate: { title: 0 },
      computedAt: '2026-08-25T00:00:00.000Z',
    };

    const verdict = createDriftWatcher(undefined, schema).evaluate(titlesGone, baseline);

    expect(verdict.fired).toBe(true);
    expect(verdict.reasons.some((r) => r.startsWith('title null on'))).toBe(true);
  });
});

// ===========================================================================================
// Small helpers, kept honest
// ===========================================================================================

describe('capturedAtFromStat', () => {
  it("reads an envelope's write time as an ISO instant", async () => {
    const file = path.join(workspace, 'envelope.json');
    await writeFile(file, '[]', 'utf8');
    expect(capturedAtFromStat(file)).toBe(new Date(statSync(file).mtime).toISOString());
  });

  it('returns null rather than throwing on a missing file', () => {
    expect(capturedAtFromStat(path.join(workspace, 'absent.json'))).toBeNull();
  });
});
