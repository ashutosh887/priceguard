/**
 * `npm run import` on a fresh clone.
 *
 * The regression these tests exist for: `docs/` is gitignored, so on a clone `docs/runs/`
 * does not exist, and the importer used to die inside `readdirSync` with a raw ENOENT stack.
 * Everything below is exercised against the repository's own committed `examples/`, because
 * that is exactly the path a judge takes.
 */

import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  EXAMPLES_DIR,
  ImportUsageError,
  captureFileNames,
  capturedAtFromFileName,
  importCaptures,
  parseCaptureManifest,
  resolveSourceDir,
  snapshotIdFor,
} from '../src/cli/import.js';
import { SnapshotStore } from '../src/store/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const COLLECTORS = {
  croma: 'c_msz0s41t1e9x7iko4o',
  reliance_digital: 'c_msz0s7tt1xi6d8igif',
  vijay_sales: 'c_msz0s665f574kacpo',
} as const;

/** The job collectors, from the `jobCollectors` map of the committed collectors.json. */
const JOBS = {
  dice: 'c_mt3rsa9421abdu6rmd',
  builtin: 'c_mt3rsbxs14odhzl3ra',
  wellfound: 'c_mt3rs8kw1vrmsw51ot',
} as const;

let workspace: string;

beforeEach(async () => {
  workspace = await mkdtemp(path.join(tmpdir(), 'priceguard-import-'));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

// ===========================================================================================
// Choosing a source directory
// ===========================================================================================

describe('resolveSourceDir', () => {
  it('falls back to examples/ when docs/runs/ is absent, which is every clone', async () => {
    await mkdir(path.join(workspace, EXAMPLES_DIR), { recursive: true });

    expect(resolveSourceDir(workspace)).toBe(path.join(workspace, EXAMPLES_DIR));
  });

  it('still prefers docs/runs/ when it exists, so the maintainer workflow is unchanged', async () => {
    await mkdir(path.join(workspace, EXAMPLES_DIR), { recursive: true });
    await mkdir(path.join(workspace, 'docs/runs'), { recursive: true });

    expect(resolveSourceDir(workspace)).toBe(path.join(workspace, 'docs/runs'));
  });

  it('takes --from over both, relative to the repo root', async () => {
    await mkdir(path.join(workspace, 'docs/runs'), { recursive: true });
    await mkdir(path.join(workspace, 'elsewhere'), { recursive: true });

    expect(resolveSourceDir(workspace, 'elsewhere')).toBe(path.join(workspace, 'elsewhere'));
  });

  it('takes an absolute --from unchanged', () => {
    expect(resolveSourceDir(workspace, workspace)).toBe(workspace);
  });

  it('explains a missing --from directory instead of throwing ENOENT at the user', () => {
    expect(() => resolveSourceDir(workspace, 'nope')).toThrow(ImportUsageError);
    expect(() => resolveSourceDir(workspace, 'nope')).toThrow(/No such directory/);
  });

  it('explains an empty repository rather than crashing in readdir', () => {
    expect(() => resolveSourceDir(workspace)).toThrow(ImportUsageError);
    expect(() => resolveSourceDir(workspace)).toThrow(/gitignored/);
  });
});

// ===========================================================================================
// Which files count as captures
// ===========================================================================================

describe('captureFileNames', () => {
  it('accepts any *.json, not only scraper-run- names', async () => {
    for (const name of ['croma-capture.json', 'scraper-run-x.json', 'README.md', '.hidden.json']) {
      await writeFile(path.join(workspace, name), '[]', 'utf8');
    }

    expect(captureFileNames(workspace)).toEqual(['croma-capture.json', 'scraper-run-x.json']);
  });

  it('reports an unreadable directory as a usage error', () => {
    expect(() => captureFileNames(path.join(workspace, 'missing'))).toThrow(ImportUsageError);
  });
});

// ===========================================================================================
// Identity the payload does not carry
// ===========================================================================================

describe('parseCaptureManifest', () => {
  it('reads the collector and instant out of the examples table', () => {
    const table = parseCaptureManifest(
      [
        '| File | Collector | Rows | Captured |',
        '|---|---|---|---|',
        '| `croma-capture.json` | `c_msz0s41t1e9x7iko4o` | 20 | 2026-08-18T18:58:49Z |',
      ].join('\n'),
    );

    expect(table.get('croma-capture.json')).toEqual({
      collectorId: COLLECTORS.croma,
      capturedAt: '2026-08-18T18:58:49.000Z',
    });
  });

  it('ignores table rows that are not captures', () => {
    const table = parseCaptureManifest(
      [
        '| Rule | What it says | Why |',
        '|---|---|---|',
        '| 01 · Product | `src/board/`, 21 SKUs | One category. |',
        '| `croma-capture.json` | not-a-collector-id | 20 | 2026-08-18T18:58:49Z |',
        '| `croma-capture.json` | `c_msz0s41t1e9x7iko4o` | 20 | not-a-date |',
      ].join('\n'),
    );

    expect(table.size).toBe(0);
  });

  it('is a no-op on a README with no table at all', () => {
    expect(parseCaptureManifest('# hello\n\nno tables here\n').size).toBe(0);
  });

  it('matches the table the repository ships, so identity is never guessed', () => {
    // The real file, read through the real parser.
    const table = parseCaptureManifest(
      readFileSync(path.join(REPO_ROOT, EXAMPLES_DIR, 'README.md'), 'utf8'),
    );

    expect(table.get('croma-capture.json')?.collectorId).toBe(COLLECTORS.croma);
    expect(table.get('reliance-digital-capture.json')?.collectorId).toBe(
      COLLECTORS.reliance_digital,
    );
    expect(table.get('vijay-sales-capture.json')?.collectorId).toBe(COLLECTORS.vijay_sales);
    expect(table.get('croma-capture.json')?.capturedAt).toBe('2026-08-18T18:58:49.000Z');
  });
});

describe('per-file identity', () => {
  it('recovers the instant from a run envelope filename', () => {
    expect(capturedAtFromFileName('scraper-run-2026-08-18T18-58-49-643Z.json')).toBe(
      '2026-08-18T18:58:49.643Z',
    );
  });

  it('returns null for a name that carries no timestamp, rather than inventing one', () => {
    expect(capturedAtFromFileName('croma-capture.json')).toBeNull();
  });

  it('keeps run envelope snapshot ids exactly as they were', () => {
    expect(snapshotIdFor('scraper-run-2026-08-18T18-58-49-643Z.json')).toBe(
      'run-2026-08-18T18-58-49-643Z',
    );
  });

  it('makes any other filename safe as a path segment', () => {
    expect(snapshotIdFor('croma capture (2).json')).toBe('croma-capture--2-');
  });
});

// ===========================================================================================
// End to end, from the committed examples, the clone path
// ===========================================================================================

describe('importCaptures from examples/', () => {
  it('rebuilds every committed capture with no docs/runs and no credits', async () => {
    const store = path.join(workspace, 'store');
    const outcome = await importCaptures({ root: REPO_ROOT, from: EXAMPLES_DIR, to: store });

    expect(outcome.skipped).toEqual([]);
    expect(outcome.imported.map((c) => c.file)).toEqual([
      'croma-capture.json',
      'job-builtin-capture.json',
      'job-dice-capture.json',
      'job-wellfound-capture.json',
      'reliance-digital-capture-BEFORE-HEAL.json',
      'reliance-digital-capture.json',
      'vijay-sales-capture.json',
    ]);

    const croma = outcome.imported.find((c) => c.file === 'croma-capture.json');
    expect(croma).toMatchObject({
      retailer: 'croma',
      collectorId: COLLECTORS.croma,
      capturedAt: '2026-08-18T18:58:49.000Z',
      rows: 20,
      priced: 20,
    });

    // The heal's whole point: two captures, one collector id.
    const reliance = outcome.imported.filter((c) => c.retailer === 'reliance_digital');
    expect(new Set(reliance.map((c) => c.collectorId))).toEqual(
      new Set([COLLECTORS.reliance_digital]),
    );
  });

  it('writes the snapshot-store layout the board reads', async () => {
    const store = path.join(workspace, 'store');
    await importCaptures({ root: REPO_ROOT, from: EXAMPLES_DIR, to: store });

    expect((await readdir(store)).sort()).toEqual(
      [
        COLLECTORS.croma,
        COLLECTORS.reliance_digital,
        COLLECTORS.vijay_sales,
        JOBS.builtin,
        JOBS.dice,
        JOBS.wellfound,
      ].sort(),
    );

    const loaded = await new SnapshotStore(store).list(COLLECTORS.croma);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.status).toBe('ready');
    // The SKU join is applied on import, so downstream code sees one vocabulary.
    expect(loaded[0]?.rows[0]?.sku).toBe('apple-macbook-air-m5-13-16gb-1tb-midnight');
  });

  it('is idempotent, re-importing overwrites rather than accumulating', async () => {
    const store = path.join(workspace, 'store');
    await importCaptures({ root: REPO_ROOT, from: EXAMPLES_DIR, to: store });
    await importCaptures({ root: REPO_ROOT, from: EXAMPLES_DIR, to: store });

    expect(await readdir(path.join(store, COLLECTORS.croma))).toHaveLength(1);
  });

  it('skips a JSON file that names no retailer instead of failing the run', async () => {
    const source = path.join(workspace, 'captures');
    await mkdir(source, { recursive: true });
    await writeFile(path.join(source, 'junk.json'), JSON.stringify([{ title: 'x' }]), 'utf8');

    const outcome = await importCaptures({
      root: REPO_ROOT,
      from: source,
      to: path.join(workspace, 'store'),
    });

    expect(outcome.imported).toEqual([]);
    expect(outcome.skipped).toEqual([
      { file: 'junk.json', reason: 'no recognisable retailer in its rows' },
    ]);
  });

  it('skips unparseable JSON with a reason', async () => {
    const source = path.join(workspace, 'captures');
    await mkdir(source, { recursive: true });
    await writeFile(path.join(source, 'broken.json'), '{ not json', 'utf8');

    const outcome = await importCaptures({
      root: REPO_ROOT,
      from: source,
      to: path.join(workspace, 'store'),
    });

    expect(outcome.skipped[0]?.file).toBe('broken.json');
    expect(outcome.skipped[0]?.reason).toMatch(/not readable JSON/);
  });
});

// ===========================================================================================
// The committed board fixture
// ===========================================================================================

describe('fixtures/live', () => {
  const LIVE = path.join(REPO_ROOT, 'fixtures/live');

  it('holds every real capture, committed because Bright Data expires results', async () => {
    const store = new SnapshotStore(LIVE);

    // Row count per collector is fixed by the seed list and does not move between nights. The
    // number of nights does move, and must: a baseline needs three of them, and the board cannot
    // show an overnight price move until there are two. So this asserts the shape, not the count.
    const rowsPerCollector: Array<[string, number]> = [
      [COLLECTORS.croma, 20],
      [COLLECTORS.reliance_digital, 19],
      [COLLECTORS.vijay_sales, 20],
    ];

    for (const [collectorId, rows] of rowsPerCollector) {
      const snapshots = await store.list(collectorId);
      expect(snapshots.length).toBeGreaterThanOrEqual(1);
      for (const snapshot of snapshots) {
        expect(snapshot.collectorId).toBe(collectorId);
        expect(snapshot.rows).toHaveLength(rows);
        expect(snapshot.provenance).toBeUndefined(); // not generated, not mutated
      }
    }
  });

  it('is in chronological order per collector, so a prior capture really is prior', async () => {
    const store = new SnapshotStore(LIVE);
    for (const collectorId of Object.values(COLLECTORS)) {
      const times = (await store.list(collectorId)).map((s) => Date.parse(s.capturedAt));
      expect(times).toEqual([...times].sort((a, b) => a - b));
    }
  });

  it('carries a real price on the large majority of rows, from the clone', async () => {
    const store = new SnapshotStore(LIVE);
    const snapshots = (
      await Promise.all(Object.values(COLLECTORS).map((id) => store.list(id)))
    ).flat();

    const rows = snapshots.flatMap((snapshot) => snapshot.rows);
    const priced = rows.filter((row) => row.price !== null);
    // Not an exact figure: a retailer that drops a price on a given night is an ordinary night,
    // and pinning the total would make every capture a code change.
    expect(priced.length / rows.length).toBeGreaterThan(0.9);
  });

  it('matches what the importer produces from examples/, byte for byte in the fields that matter', async () => {
    const rebuilt = path.join(workspace, 'store');
    await importCaptures({ root: REPO_ROOT, from: EXAMPLES_DIR, to: rebuilt });

    const committed = new SnapshotStore(LIVE);
    const fresh = new SnapshotStore(rebuilt);

    for (const collectorId of Object.values(COLLECTORS)) {
      const [before] = await committed.list(collectorId);
      const rebuiltForCollector = await fresh.list(collectorId);
      const after = rebuiltForCollector.find((s) => s.snapshotId === before?.snapshotId);

      expect(after?.capturedAt).toBe(before?.capturedAt);
      expect(after?.rows).toEqual(before?.rows);
    }
  });
});
