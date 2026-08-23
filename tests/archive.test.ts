/**
 * The archive, tested without an archive.
 *
 * `src/archive/` and `src/cli/archive.ts` had zero tests, and the reason was structural: the only
 * implementation talked to an Atlas cluster over the network with a password in a `.env` file. So
 * the first thing here is `createMemoryArchive`, which the interface was plainly designed for and
 * which was never written, everything below runs against it.
 *
 * Two properties this file is here to keep true, beyond the behaviour of each function:
 *
 * 1. **Nothing in this suite needs the `mongodb` driver.** Not installed, not imported, not
 *    mocked. `mongodb` is an optional dependency and every command except `npm run archive` must
 *    work with it absent; a test suite that could not run without it would quietly make that false.
 * 2. **Nothing in this suite needs `MONGODB_URI`.** The CLI takes its archive and its configuration
 *    as injected dependencies, so a test can exercise the whole flag surface, including both
 *    refusals and all four exit codes, without a cluster to point at.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  ArchiveUnavailableError,
  archiveReader,
  buildHealEvent,
  buildNightEvent,
  classificationOf,
  describeEvent,
  healEventId,
  nightEventId,
  nightOf,
  canonicalJson,
  createMemoryArchive,
  createRedactor,
  describeConflict,
  digestOf,
  documentId,
  isDuplicateKeyError,
  planPush,
  REDACTED,
} from '../src/archive/index.js';
import type { MemoryArchive, NightEvent } from '../src/archive/index.js';
import type { Baseline, ProductRow, Snapshot, Verdict } from '../src/core/types.js';
import {
  DEFAULT_PULL_LIMIT,
  UsageError,
  chooseStore,
  parseOptions,
  run,
} from '../src/cli/archive.js';
import { BASELINE_WINDOW, MalformedSnapshotError, SnapshotStore } from '../src/store/index.js';

const COLLECTOR = 'c_morning_price_line';
const OTHER = 'c_evening_price_line';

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

/** `night` 1 becomes 2026-08-01T02:00:00.000Z, so ids and timestamps sort together. */
function makeSnapshot(night: number, overrides: Partial<Snapshot> = {}): Snapshot {
  const day = String(night).padStart(2, '0');
  return {
    snapshotId: `snap-${day}`,
    collectorId: COLLECTOR,
    capturedAt: `2026-08-${day}T02:00:00.000Z`,
    status: 'ready',
    rows: [makeRow(1), makeRow(2)],
    job: { pageLoads: 2, errorCode: null, errorMessage: null },
    ...overrides,
  };
}

function nights(count: number, overrides: Partial<Snapshot> = {}): Snapshot[] {
  return Array.from({ length: count }, (_unused, index) => makeSnapshot(index + 1, overrides));
}

/** Everything `run` needs, with the archive and the environment supplied rather than found. */
function deps(archive: MemoryArchive, root: string, env: Record<string, string | null> = {}) {
  const stdout: string[] = [];
  const stderr: string[] = [];

  return {
    stdout,
    stderr,
    out: () => stdout.join(''),
    err: () => stderr.join(''),
    options: {
      root,
      env: (key: string) => (key in env ? (env[key] ?? null) : key === 'MONGODB_URI' ? 'mongodb://x/y' : null),
      openArchive: async () => archive,
      out: (text: string) => void stdout.push(text),
      err: (text: string) => void stderr.push(text),
      // Fixed, so a recorded event's timestamps are assertable.
      now: () => new Date('2026-08-09T03:00:00.000Z'),
    },
  };
}

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

describe('documentId', () => {
  it('joins the two ids that identify a capture', () => {
    expect(documentId(COLLECTOR, 'snap-01')).toBe(`${COLLECTOR}:snap-01`);
  });

  it('refuses an id containing the separator, which is how two captures collide on one document', () => {
    // ("a:b", "c") and ("a", "b:c") both join to "a:b:c". Unchecked, the second capture pushed
    // would be reported as "already held" and silently never stored.
    expect(() => documentId('a:b', 'c')).toThrow(/Unsafe collectorId/);
    expect(() => documentId('a', 'b:c')).toThrow(/Unsafe snapshotId/);
  });

  it('refuses ids that would escape a store root, the same rule the disk side enforces', () => {
    expect(() => documentId('..', 'snap-01')).toThrow();
    expect(() => documentId(COLLECTOR, '../../etc/passwd')).toThrow();
    expect(() => documentId(COLLECTOR, 'snap 01')).toThrow();
  });
});

describe('digestOf', () => {
  it('is stable across key order, so a re-serialised capture is not mistaken for a changed one', () => {
    const one = makeSnapshot(1);
    const reordered = JSON.parse(
      JSON.stringify({ job: one.job, rows: one.rows, status: one.status, capturedAt: one.capturedAt, collectorId: one.collectorId, snapshotId: one.snapshotId }),
    ) as Snapshot;

    expect(digestOf(reordered)).toBe(digestOf(one));
  });

  it('changes when a single price changes', () => {
    const before = makeSnapshot(1);
    const after = { ...before, rows: [makeRow(1, { price: 74991 }), makeRow(2)] };

    expect(digestOf(after)).not.toBe(digestOf(before));
  });

  it('canonicalises nested objects and leaves arrays in order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
    expect(canonicalJson([3, 1, 2])).toBe('[3,1,2]');
    expect(canonicalJson({ a: undefined, b: null })).toBe('{"b":null}');
  });
});

describe('createRedactor', () => {
  const uri = 'mongodb+srv://priceguard:s3cr3t-pass@cluster0.abcd.mongodb.net/?retryWrites=true';

  it('takes the password out of a driver message that quotes the whole URI', () => {
    const redact = createRedactor(uri);
    const scrubbed = redact(`connection <monitor> to ${uri} timed out`);

    expect(scrubbed).not.toContain('s3cr3t-pass');
    expect(scrubbed).toContain(REDACTED);
  });

  it('takes it out when only the credentials are quoted', () => {
    const redact = createRedactor(uri);
    expect(redact('auth failed for priceguard:s3cr3t-pass')).not.toContain('s3cr3t-pass');
  });

  it('keeps the username, because "authentication failed for <redacted>" helps nobody', () => {
    expect(createRedactor(uri)('authentication failed for user priceguard')).toContain('priceguard');
  });

  it('scrubs a second connection string the driver mentions, not just ours', () => {
    const scrubbed = createRedactor(uri)('replica member mongodb://other:hunter2@node2:27017 is down');

    expect(scrubbed).not.toContain('hunter2');
    expect(scrubbed).toContain('mongodb://<redacted>@node2:27017');
  });

  it('leaves an ordinary message alone', () => {
    expect(createRedactor(uri)('index not found')).toBe('index not found');
  });
});

// ---------------------------------------------------------------------------
// planPush: the arithmetic both implementations share
// ---------------------------------------------------------------------------

describe('planPush', () => {
  it('plans an insert for every capture the archive does not hold', () => {
    const plan = planPush(nights(3), new Map());

    expect(plan.toInsert).toHaveLength(3);
    expect(plan.skipped).toBe(0);
    expect(plan.conflicts).toEqual([]);
    expect(plan.toInsert[0]?._id).toBe(`${COLLECTOR}:snap-01`);
    expect(plan.toInsert[0]?.digest).toBe(digestOf(makeSnapshot(1)));
  });

  it('skips an id held with identical bytes rather than rewriting it', () => {
    const held = new Map([[`${COLLECTOR}:snap-01`, digestOf(makeSnapshot(1))]]);
    const plan = planPush(nights(2), held);

    expect(plan.skipped).toBe(1);
    expect(plan.toInsert.map((document) => document.snapshotId)).toEqual(['snap-02']);
  });

  it('reports, and never writes, an id held with different bytes', () => {
    const held = new Map([[`${COLLECTOR}:snap-01`, digestOf(makeSnapshot(1))]]);
    const changed = { ...makeSnapshot(1), rows: [makeRow(1, { price: 1 })] };

    const plan = planPush([changed], held);

    expect(plan.toInsert).toEqual([]);
    expect(plan.skipped).toBe(0);
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.conflicts[0]).toMatchObject({ collectorId: COLLECTOR, snapshotId: 'snap-01' });
    expect(plan.conflicts[0]?.held).not.toBe(plan.conflicts[0]?.arriving);
  });

  it('treats a document held without a digest as held, not as a conflict', () => {
    // Captures archived before digests were stored. A conflict invented from an absence would cry
    // wolf on every legacy document, every night, forever.
    const plan = planPush(nights(1), new Map([[`${COLLECTOR}:snap-01`, null]]));

    expect(plan.conflicts).toEqual([]);
    expect(plan.skipped).toBe(1);
    expect(plan.toInsert).toEqual([]);
  });

  it('counts the same capture twice in one batch as one insert and one skip', () => {
    const plan = planPush([makeSnapshot(1), makeSnapshot(1)], new Map());

    expect(plan.toInsert).toHaveLength(1);
    expect(plan.skipped).toBe(1);
  });

  it('describes a conflict as a line naming both digests', () => {
    const line = describeConflict({ collectorId: COLLECTOR, snapshotId: 'snap-01', held: 'a'.repeat(64), arriving: 'b'.repeat(64) });

    expect(line).toContain(`${COLLECTOR}/snap-01`);
    expect(line).toContain('nothing written');
  });
});

// ---------------------------------------------------------------------------
// The archive interface, against the in-memory implementation
// ---------------------------------------------------------------------------

describe('the archive', () => {
  it('is idempotent: a second push of the same captures inserts nothing', async () => {
    const archive = createMemoryArchive();

    const first = await archive.push(nights(3));
    const second = await archive.push(nights(3));

    expect(first).toMatchObject({ inserted: 3, skipped: 0, conflicts: [], failures: [] });
    expect(second).toMatchObject({ inserted: 0, skipped: 3, conflicts: [], failures: [] });
    expect(archive.documents()).toHaveLength(3);
  });

  it('never rewrites a stored capture, and says so instead', async () => {
    const archive = createMemoryArchive({ seed: nights(1) });
    const changed = { ...makeSnapshot(1), rows: [makeRow(1, { price: 9_699_000 })] };

    const result = await archive.push([changed]);

    expect(result.inserted).toBe(0);
    expect(result.conflicts).toHaveLength(1);
    // The stored bytes are the original ones: the 100x price never entered the archive.
    const stored = await archive.load(COLLECTOR, 'snap-01');
    expect(stored?.rows[0]?.price).toBe(74990);
  });

  it('reports a refused write as a failure and not as "already held"', async () => {
    const archive = createMemoryArchive({
      rejectWrite: (document) => (document.snapshotId === 'snap-02' ? 'quota exceeded' : null),
    });

    const result = await archive.push(nights(3));

    expect(result.inserted).toBe(2);
    expect(result.skipped).toBe(0);
    expect(result.failures).toEqual(['quota exceeded']);
    // The one that failed is genuinely not there, which is why it must not be counted as held.
    expect(await archive.load(COLLECTOR, 'snap-02')).toBeNull();
  });

  it('returns an empty result for an empty push without touching anything', async () => {
    const archive = createMemoryArchive();
    expect(await archive.push([])).toEqual({ inserted: 0, skipped: 0, conflicts: [], failures: [] });
  });

  it('reads the most recent n captures, oldest first', async () => {
    const archive = createMemoryArchive({ seed: nights(9) });

    const recent = await archive.recent(COLLECTOR, 3);

    expect(recent.map((snapshot) => snapshot.snapshotId)).toEqual(['snap-07', 'snap-08', 'snap-09']);
  });

  it('orders by capture time and not by insertion order', async () => {
    const archive = createMemoryArchive();
    await archive.push([makeSnapshot(3), makeSnapshot(1), makeSnapshot(2)]);

    expect((await archive.recent(COLLECTOR, 10)).map((s) => s.capturedAt)).toEqual([
      '2026-08-01T02:00:00.000Z',
      '2026-08-02T02:00:00.000Z',
      '2026-08-03T02:00:00.000Z',
    ]);
  });

  it('bounds every read: a non-positive n reads nothing at all', async () => {
    const archive = createMemoryArchive({ seed: nights(3) });

    expect(await archive.recent(COLLECTOR, 0)).toEqual([]);
    expect(await archive.since(COLLECTOR, '2026-01-01T00:00:00.000Z', 0)).toEqual([]);
  });

  it('reads a window the platform has already deleted, by timestamp', async () => {
    const archive = createMemoryArchive({ seed: nights(9) });

    const window = await archive.since(COLLECTOR, '2026-08-05T00:00:00.000Z', 3);

    expect(window.map((snapshot) => snapshot.snapshotId)).toEqual(['snap-05', 'snap-06', 'snap-07']);
  });

  it('counts without materialising rows', async () => {
    const archive = createMemoryArchive({ seed: [...nights(4), makeSnapshot(1, { collectorId: OTHER, snapshotId: 'other-01' })] });

    expect(await archive.count(COLLECTOR)).toBe(4);
    expect(await archive.count(OTHER)).toBe(1);
    expect(await archive.count('c_nothing')).toBe(0);
  });

  it('sorts the collector ids it reports', async () => {
    const archive = createMemoryArchive();
    await archive.push([
      makeSnapshot(1, { collectorId: 'zeta', snapshotId: 'z-1' }),
      makeSnapshot(1, { collectorId: 'alpha', snapshotId: 'a-1' }),
      makeSnapshot(2, { collectorId: 'alpha', snapshotId: 'a-2' }),
    ]);

    expect(await archive.collectorIds()).toEqual(['alpha', 'zeta']);
  });

  it('loads one capture by id, and null for one it does not hold', async () => {
    const archive = createMemoryArchive({ seed: nights(2) });

    expect((await archive.load(COLLECTOR, 'snap-02'))?.snapshotId).toBe('snap-02');
    expect(await archive.load(COLLECTOR, 'snap-99')).toBeNull();
  });

  it('validates on the way out, so a corrupt document cannot reach a baseline or a fixture', async () => {
    const archive = createMemoryArchive({ seed: nights(1) });
    archive.seedRaw({
      _id: `${COLLECTOR}:snap-bad`,
      collectorId: COLLECTOR,
      snapshotId: 'snap-bad',
      capturedAt: '2026-08-02T02:00:00.000Z',
      digest: 'whatever',
      // `rows` is an object rather than an array: exactly what a half-written document looks like.
      snapshot: { ...makeSnapshot(2), rows: {} } as unknown as Snapshot,
    });

    await expect(archive.recent(COLLECTOR, 5)).rejects.toThrow(MalformedSnapshotError);
    await expect(archive.load(COLLECTOR, 'snap-bad')).rejects.toThrow(/rows.*must be an array/);
  });

  it('counts its closes, so a caller can prove it released the connection', async () => {
    const archive = createMemoryArchive();

    expect(archive.closes).toBe(0);
    await archive.close();
    expect(archive.closes).toBe(1);
  });
});

describe('archiveReader', () => {
  it('gives the archive the three-method read surface the baseline consumes', async () => {
    const reader = archiveReader(createMemoryArchive({ seed: nights(9) }));

    expect((await reader.recent(COLLECTOR, 2)).map((s) => s.snapshotId)).toEqual(['snap-08', 'snap-09']);
    expect((await reader.load(COLLECTOR, 'snap-03'))?.snapshotId).toBe('snap-03');
    expect(await reader.list(COLLECTOR)).toHaveLength(9);
  });

  it('caps list(), because an archive that outgrows retention only ever gets bigger', async () => {
    const reader = archiveReader(createMemoryArchive({ seed: nights(9) }), 4);

    const listed = await reader.list(COLLECTOR);
    expect(listed).toHaveLength(4);
    // The cap keeps the newest, which is the half a baseline is about.
    expect(listed.at(-1)?.snapshotId).toBe('snap-09');
  });
});

// ---------------------------------------------------------------------------
// The command
// ---------------------------------------------------------------------------

describe('parseOptions', () => {
  it('defaults to a push with a bounded read and no collector filter', () => {
    const options = parseOptions([]);

    expect(options).not.toBe('help');
    if (options === 'help') return;
    expect(options).toMatchObject({
      mode: 'push',
      root: undefined,
      collector: undefined,
      limit: DEFAULT_PULL_LIMIT,
      window: BASELINE_WINDOW,
      exitCode: undefined,
    });
  });

  it('reads every flag it documents', () => {
    const options = parseOptions([
      '--pull', '--root', 'snapshots', '--collector', COLLECTOR, '--limit', '5', '--since', '2026-08-01T00:00:00.000Z',
    ]);

    expect(options).toMatchObject({
      mode: 'pull',
      root: 'snapshots',
      collector: COLLECTOR,
      limit: 5,
      since: '2026-08-01T00:00:00.000Z',
    });
  });

  it('reads the ledger flags too', () => {
    const options = parseOptions([
      '--record-heal', '--collector', COLLECTOR, '--gate', 'approved', '--outcome', 'healed',
      '--prompt', 'observed 9699000, expected 96990', '--page-loads', '12', '--trigger', 'value-plausibility',
    ]);

    expect(options).toMatchObject({
      mode: 'record-heal',
      gate: 'approved',
      outcome: 'healed',
      prompt: 'observed 9699000, expected 96990',
      pageLoads: 12,
      trigger: 'value-plausibility',
    });
  });

  it('refuses two modes at once', () => {
    expect(() => parseOptions(['--push', '--pull'])).toThrow(UsageError);
    expect(() => parseOptions(['--events', '--record-night'])).toThrow(UsageError);
  });

  it('refuses a heal event that would record that something happened without saying what', () => {
    expect(() => parseOptions(['--record-heal'])).toThrow(/needs --collector/);
    expect(() => parseOptions(['--record-heal', '--collector', COLLECTOR])).toThrow(/needs --gate/);
    expect(() => parseOptions(['--record-heal', '--collector', COLLECTOR, '--gate', 'approved'])).toThrow(/needs --outcome/);
  });

  it('refuses a gate, outcome or kind it does not know', () => {
    expect(() => parseOptions(['--record-heal', '--collector', COLLECTOR, '--gate', 'maybe', '--outcome', 'healed'])).toThrow(UsageError);
    expect(() => parseOptions(['--record-heal', '--collector', COLLECTOR, '--gate', 'approved', '--outcome', 'fine'])).toThrow(UsageError);
    expect(() => parseOptions(['--events', '--kind', 'nights'])).toThrow(UsageError);
  });

  it('turns an unknown flag into a usage error rather than an unexplained exit 1', () => {
    expect(() => parseOptions(['--psuh'])).toThrow(UsageError);
  });

  it('refuses a limit that is not a positive whole number', () => {
    for (const bad of ['0', '-3', 'lots', '2.5']) {
      expect(() => parseOptions(['--limit', bad])).toThrow(UsageError);
    }
  });

  it('answers --help without needing anything else to be valid', () => {
    expect(parseOptions(['--help', '--psuh'])).toBe('help');
  });
});

describe('chooseStore', () => {
  let root = '';

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'priceguard-root-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('falls back to the committed fixtures when no real captures are on disk', async () => {
    await mkdir(path.join(root, 'snapshots'), { recursive: true });
    await mkdir(path.join(root, 'fixtures/snapshots', COLLECTOR), { recursive: true });

    expect(await chooseStore(root, undefined)).toBe(path.join(root, 'fixtures/snapshots'));
  });

  it('prefers the live store once it holds a collector', async () => {
    await mkdir(path.join(root, 'snapshots', COLLECTOR), { recursive: true });

    expect(await chooseStore(root, undefined)).toBe(path.join(root, 'snapshots'));
  });

  it('honours an explicit --root outside the tree', async () => {
    expect(await chooseStore(root, '/tmp/somewhere-else')).toBe(path.resolve('/tmp/somewhere-else'));
  });
});

describe('npm run archive', () => {
  let root = '';
  let store: SnapshotStore;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'priceguard-archive-'));
    store = new SnapshotStore(path.join(root, 'snapshots'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('prints usage and exits 0 for --help', async () => {
    const archive = createMemoryArchive();
    const context = deps(archive, root);

    expect(await run(['--help'], context.options)).toBe(0);
    expect(context.out()).toContain('npm run archive');
    expect(context.out()).toContain('Exit codes');
  });

  it('exits 2 with a sentence when there is no MONGODB_URI', async () => {
    const archive = createMemoryArchive();
    const context = deps(archive, root, { MONGODB_URI: null });

    expect(await run([], context.options)).toBe(2);
    expect(context.err()).toContain('no MONGODB_URI');
    // Nothing was opened, so there is nothing to have closed.
    expect(archive.closes).toBe(0);
  });

  it('exits 2 when the flags conflict', async () => {
    const context = deps(createMemoryArchive(), root);

    expect(await run(['--push', '--pull'], context.options)).toBe(2);
    expect(context.err()).toContain('not several');
  });

  it('exits 2 when the driver is missing, and says how to install it', async () => {
    const context = deps(createMemoryArchive(), root);
    const code = await run([], {
      ...context.options,
      openArchive: () => {
        throw new ArchiveUnavailableError(
          'the `mongodb` driver is not installed. It is an optional dependency, because everything ' +
            'except `npm run archive` works without it. Run `npm install --save-optional mongodb`.',
        );
      },
    });

    expect(code).toBe(2);
    expect(context.err()).toContain('npm install --save-optional mongodb');
  });

  it('exits 2 when the cluster cannot be reached, without quoting the URI', async () => {
    const context = deps(createMemoryArchive(), root);
    const code = await run([], {
      ...context.options,
      openArchive: () => {
        throw new ArchiveUnavailableError(
          'could not reach the MongoDB cluster. Check that MONGODB_URI is right and that this ' +
            "machine's IP is on the Atlas access list.",
        );
      },
    });

    expect(code).toBe(2);
    expect(context.err()).toContain('Atlas access list');
    expect(context.err()).not.toContain('mongodb://x/y');
  });

  describe('--push', () => {
    it('archives what is on disk and exits 0', async () => {
      for (const snapshot of nights(3)) await store.save(snapshot);
      const archive = createMemoryArchive();
      const context = deps(archive, root);

      expect(await run(['--push'], context.options)).toBe(0);
      expect(await archive.count(COLLECTOR)).toBe(3);
      expect(context.out()).toContain('archived 3 new capture(s)');
      expect(archive.closes).toBe(1);
    });

    it('exits 1 the second time, because there is nothing left to move', async () => {
      for (const snapshot of nights(2)) await store.save(snapshot);
      const archive = createMemoryArchive();
      const context = deps(archive, root);

      expect(await run(['--push'], context.options)).toBe(0);
      expect(await run(['--push'], context.options)).toBe(1);
      expect(context.out()).toContain('2 already held');
    });

    it('exits 1 when the store is empty rather than reporting a successful no-op', async () => {
      const context = deps(createMemoryArchive(), root);

      expect(await run(['--push'], context.options)).toBe(1);
      expect(context.err()).toContain('nothing under');
    });

    it('exits 2 for a collector that does not exist, instead of reporting "0 new"', async () => {
      await store.save(makeSnapshot(1));
      const context = deps(createMemoryArchive(), root);

      const code = await run(['--push', '--collector', 'c_typo'], context.options);

      expect(code).toBe(2);
      expect(context.err()).toContain('no collector c_typo');
      expect(context.err()).toContain(COLLECTOR);
    });

    it('pushes one collector when asked, and leaves the other alone', async () => {
      await store.save(makeSnapshot(1));
      await store.save(makeSnapshot(2, { collectorId: OTHER, snapshotId: 'other-02' }));
      const archive = createMemoryArchive();
      const context = deps(archive, root);

      expect(await run(['--push', '--collector', COLLECTOR], context.options)).toBe(0);
      expect(await archive.collectorIds()).toEqual([COLLECTOR]);
    });

    it('exits 3 and writes nothing when the archive holds different bytes for a capture id', async () => {
      await store.save({ ...makeSnapshot(1), rows: [makeRow(1, { price: 9_699_000 })] });
      const archive = createMemoryArchive({ seed: nights(1) });
      const context = deps(archive, root);

      const code = await run(['--push'], context.options);

      expect(code).toBe(3);
      expect(context.err()).toContain('different bytes');
      expect(context.err()).toContain('Nothing was overwritten');
      expect((await archive.load(COLLECTOR, 'snap-01'))?.rows[0]?.price).toBe(74990);
    });

    it('exits 3 when the cluster refuses a write', async () => {
      for (const snapshot of nights(2)) await store.save(snapshot);
      const archive = createMemoryArchive({ rejectWrite: () => 'not authorized on priceguard' });
      const context = deps(archive, root);

      expect(await run(['--push'], context.options)).toBe(3);
      expect(context.err()).toContain('refused');
    });

    it('reads the fixture corpus when the live store is empty, like every other command', async () => {
      const fixtureStore = new SnapshotStore(path.join(root, 'fixtures/snapshots'));
      await fixtureStore.save(makeSnapshot(1));
      await mkdir(path.join(root, 'snapshots'), { recursive: true });
      const archive = createMemoryArchive();
      const context = deps(archive, root);

      expect(await run(['--push'], context.options)).toBe(0);
      expect(await archive.count(COLLECTOR)).toBe(1);
    });

    it('closes the archive even when the store throws mid-run', async () => {
      await mkdir(path.join(root, 'snapshots', COLLECTOR), { recursive: true });
      await writeFile(path.join(root, 'snapshots', COLLECTOR, '2026-08-01T02-00-00.000Z-snap-01.json'), '{ not json', 'utf8');
      const archive = createMemoryArchive();
      const context = deps(archive, root);

      await expect(run(['--push'], context.options)).rejects.toThrow(MalformedSnapshotError);
      expect(archive.closes).toBe(1);
    });
  });

  describe('--pull', () => {
    it('writes what the archive holds and exits 0', async () => {
      const archive = createMemoryArchive({ seed: nights(3) });
      const context = deps(archive, root);

      expect(await run(['--pull', '--root', path.join(root, 'snapshots')], context.options)).toBe(0);
      expect(await store.list(COLLECTOR)).toHaveLength(3);
      expect(context.out()).toContain('wrote 3 capture(s)');
      expect(archive.closes).toBe(1);
    });

    it('exits 1 when every capture is already on disk', async () => {
      for (const snapshot of nights(2)) await store.save(snapshot);
      const archive = createMemoryArchive({ seed: nights(2) });
      const context = deps(archive, root);

      // The old command always exited 0 here, which contradicted its own usage block.
      expect(await run(['--pull', '--root', path.join(root, 'snapshots')], context.options)).toBe(1);
      expect(context.out()).toContain('wrote 0 capture(s)');
    });

    it('exits 1 when the archive is empty', async () => {
      const context = deps(createMemoryArchive(), root);

      expect(await run(['--pull'], context.options)).toBe(1);
      expect(context.err()).toContain('the archive is empty');
    });

    it('exits 2 for a collector the archive knows nothing about', async () => {
      const archive = createMemoryArchive({ seed: nights(1) });
      const context = deps(archive, root);

      const code = await run(['--pull', '--collector', 'c_typo'], context.options);

      expect(code).toBe(2);
      expect(context.err()).toContain('holds nothing for c_typo');
    });

    it('reads at most --limit captures per collector', async () => {
      const archive = createMemoryArchive({ seed: nights(9) });
      const context = deps(archive, root);

      await run(['--pull', '--limit', '2', '--root', path.join(root, 'snapshots')], context.options);

      // The newest two, which is what a baseline and a board both want.
      expect((await store.list(COLLECTOR)).map((s) => s.snapshotId)).toEqual(['snap-08', 'snap-09']);
      expect(context.out()).toContain('2 read of 9 held');
    });

    it('exits 3 rather than overwriting a capture on disk that differs from the archive', async () => {
      // `SnapshotStore.save` keys on snapshotId and deletes a same-id file whose capturedAt
      // changed: so an overwrite here can silently replace committed evidence, and a pull can
      // land inside fixtures/, which is what the deployed site is built from.
      await store.save({ ...makeSnapshot(1), rows: [makeRow(1, { price: 1 })] });
      const archive = createMemoryArchive({ seed: nights(1) });
      const context = deps(archive, root);

      const code = await run(['--pull', '--root', path.join(root, 'snapshots')], context.options);

      expect(code).toBe(3);
      expect(context.err()).toContain('different bytes');
      const [onDisk] = await store.list(COLLECTOR);
      expect(onDisk?.rows[0]?.price).toBe(1);
    });

    it('refuses to write a corrupt archived document into the store at all', async () => {
      const archive = createMemoryArchive();
      archive.seedRaw({
        _id: `${COLLECTOR}:snap-bad`,
        collectorId: COLLECTOR,
        snapshotId: 'snap-bad',
        capturedAt: '2026-08-01T02:00:00.000Z',
        digest: 'x',
        snapshot: { ...makeSnapshot(1), status: 'finished' } as unknown as Snapshot,
      });
      const context = deps(archive, root);

      await expect(
        run(['--pull', '--root', path.join(root, 'snapshots')], context.options),
      ).rejects.toThrow(MalformedSnapshotError);
      expect(await store.list(COLLECTOR)).toEqual([]);
      expect(archive.closes).toBe(1);
    });
  });
});

// ---------------------------------------------------------------------------
// The event ledger
// ---------------------------------------------------------------------------

function makeVerdict(overrides: Partial<Verdict> = {}): Verdict {
  return {
    watcher: 'row-drift',
    snapshotId: 'snap-09',
    fired: false,
    reasons: [],
    evidence: { rows: 20 },
    ...overrides,
  };
}

const BASELINE: Baseline = {
  collectorId: COLLECTOR,
  sampleIds: ['snap-06', 'snap-07', 'snap-08'],
  rowCount: { mean: 20, stdDev: 0.5, min: 19, max: 21 },
  rowCountByGroup: {},
  nullRate: { price: 0 },
  computedAt: '2026-08-09T03:00:00.000Z',
};

describe('the ledger schema', () => {
  it('keys a night on the collector and the night, so a re-run does not duplicate it', () => {
    expect(nightEventId(COLLECTOR, '2026-08-09')).toBe(`night:${COLLECTOR}:2026-08-09`);
    expect(nightOf('2026-08-09T02:14:00.000Z')).toBe('2026-08-09');
  });

  it('keys a heal on the moment it started, because a night can hold two attempts', () => {
    expect(healEventId(COLLECTOR, '2026-08-09T03:00:00.000Z')).toBe(`heal:${COLLECTOR}:2026-08-09T03:00:00.000Z`);
  });

  it('refuses an event id built from an unsafe collector id', () => {
    expect(() => nightEventId('a:b', '2026-08-09')).toThrow();
  });

  it('names the night after the strongest signal that fired, the way the exit code does', () => {
    expect(classificationOf([makeVerdict()])).toBe('quiet');
    expect(classificationOf([makeVerdict({ fired: true })])).toBe('extraction-break');
    expect(
      classificationOf([
        makeVerdict({ fired: true, watcher: 'value-plausibility', kind: 'value-implausible' }),
      ]),
    ).toBe('value-implausible');
    // A break outranks an implausible value: there is nothing to trust in a broken run's numbers.
    expect(
      classificationOf([
        makeVerdict({ fired: true }),
        makeVerdict({ fired: true, watcher: 'value-plausibility', kind: 'value-implausible' }),
      ]),
    ).toBe('extraction-break');
  });

  it('records every watcher verbatim, plus what the nightly run exited with', () => {
    const event = buildNightEvent({
      snapshot: makeSnapshot(9),
      baseline: BASELINE,
      verdicts: [makeVerdict(), makeVerdict({ watcher: 'status-polling' })],
      recordedAt: '2026-08-09T03:00:00.000Z',
      exitCode: 1,
    });

    expect(event).toMatchObject({
      kind: 'night',
      night: '2026-08-09',
      collectorId: COLLECTOR,
      snapshotId: 'snap-09',
      rowCount: 2,
      classification: 'quiet',
      nightly: { exitCode: 1, meaning: 'extraction break, heal it' },
    });
    expect(event.verdicts.map((verdict) => verdict.watcher)).toEqual(['row-drift', 'status-polling']);
    expect(event.baseline).toEqual({ sampleSize: 3, rowCountMean: 20, computedAt: BASELINE.computedAt });
  });

  it('records "no baseline yet" as null rather than inventing one', () => {
    const event = buildNightEvent({
      snapshot: makeSnapshot(1),
      baseline: null,
      verdicts: [],
      recordedAt: '2026-08-01T03:00:00.000Z',
      exitCode: null,
    });

    expect(event.baseline).toBeNull();
    expect(event.nightly).toEqual({ exitCode: null, meaning: 'not recorded' });
  });

  it('makes the hackathon thesis a field: the collector id survived the heal', () => {
    const event = buildHealEvent({
      collectorIdBefore: COLLECTOR,
      collectorIdAfter: COLLECTOR,
      startedAt: '2026-08-09T03:00:00.000Z',
      recordedAt: '2026-08-09T03:00:00.000Z',
      trigger: 'value-plausibility',
      prompt: 'observed 9699000, expected 96990',
      gate: 'approved',
      outcome: 'healed',
      pageLoads: 12,
    });

    expect(event.collectorIdChanged).toBe(false);
    expect(event.prompt.length).toBe('observed 9699000, expected 96990'.length);
    expect(describeEvent(event)).toContain('id unchanged');
  });

  it('says how a page-load figure was arrived at, so an estimate cannot read as an invoice', () => {
    const measured = buildHealEvent({
      collectorIdBefore: COLLECTOR,
      collectorIdAfter: COLLECTOR,
      startedAt: '2026-08-09T03:00:00.000Z',
      recordedAt: '2026-08-09T03:00:00.000Z',
      trigger: 'row-drift',
      prompt: 'observed nulls in price',
      gate: 'approved',
      outcome: 'healed',
      // What a human read off `bdata budget` before and after. The default for a number, because a
      // caller who has one has counted something.
      pageLoads: 12,
    });
    const ceiling = buildHealEvent({
      collectorIdBefore: COLLECTOR,
      collectorIdAfter: COLLECTOR,
      startedAt: '2026-08-09T04:00:00.000Z',
      recordedAt: '2026-08-09T04:00:00.000Z',
      trigger: 'row-drift',
      prompt: 'observed nulls in price',
      gate: 'approved',
      outcome: 'healed',
      pageLoads: 38,
      pageLoadsBasis: 'upper-bound',
    });
    const silent = { ...measured, pageLoads: null, pageLoadsBasis: 'unknown' as const };

    expect(measured.pageLoadsBasis).toBe('measured');
    expect(describeEvent(measured)).toContain('12 page loads');
    expect(describeEvent(measured)).not.toContain('<=');
    // The README's credit figures are partly derived by subtraction; a row that laundered the
    // loop's ceiling into a measurement would make that worse rather than better.
    expect(describeEvent(ceiling)).toContain('<= 38 page loads (ceiling)');
    expect(describeEvent(silent)).not.toContain('page loads');
  });

  it('would report a changed id rather than hide it, which is what makes the claim falsifiable', () => {
    const event = buildHealEvent({
      collectorIdBefore: COLLECTOR,
      collectorIdAfter: 'c_something_else',
      startedAt: '2026-08-09T03:00:00.000Z',
      recordedAt: '2026-08-09T03:00:00.000Z',
      trigger: 'row-drift',
      prompt: '',
      gate: 'approved',
      outcome: 'healed',
      pageLoads: null,
    });

    expect(event.collectorIdChanged).toBe(true);
    expect(describeEvent(event)).toContain('id CHANGED');
  });
});

describe('the ledger', () => {
  const night = (overrides: Partial<NightEvent> = {}): NightEvent => ({
    ...buildNightEvent({
      snapshot: makeSnapshot(9),
      baseline: null,
      verdicts: [makeVerdict()],
      recordedAt: '2026-08-09T03:00:00.000Z',
      exitCode: 0,
    }),
    ...overrides,
  });

  it('re-evaluates a night rather than duplicating it, and keeps when it was first recorded', async () => {
    const archive = createMemoryArchive();

    const first = await archive.ledger.record([night()]);
    const second = await archive.ledger.record([
      night({ recordedAt: '2026-08-09T04:00:00.000Z', rowCount: 0, classification: 'extraction-break' }),
    ]);

    expect(first).toEqual({ inserted: 1, updated: 0, skipped: 0 });
    expect(second).toEqual({ inserted: 0, updated: 1, skipped: 0 });

    const [held] = await archive.ledger.recent({ limit: 10 });
    expect(held).toMatchObject({ classification: 'extraction-break', firstRecordedAt: '2026-08-09T03:00:00.000Z' });
  });

  it('never rewrites a heal, because a heal is an attempt that happened', async () => {
    const archive = createMemoryArchive();
    const heal = buildHealEvent({
      collectorIdBefore: COLLECTOR,
      collectorIdAfter: COLLECTOR,
      startedAt: '2026-08-09T03:00:00.000Z',
      recordedAt: '2026-08-09T03:00:00.000Z',
      trigger: 'row-drift',
      prompt: 'first',
      gate: 'approved',
      outcome: 'healed',
      pageLoads: 12,
    });

    await archive.ledger.record([heal]);
    const again = await archive.ledger.record([{ ...heal, outcome: 'failed' as const }]);

    expect(again).toEqual({ inserted: 0, updated: 0, skipped: 1 });
    const [held] = await archive.ledger.recent({ limit: 10, kind: 'heal' });
    expect(held).toMatchObject({ outcome: 'healed' });
  });

  it('reads newest first, filtered and bounded', async () => {
    const archive = createMemoryArchive();
    await archive.ledger.record([
      night({ _id: 'night:a:2026-08-07', collectorId: 'a', night: '2026-08-07', recordedAt: '2026-08-07T03:00:00.000Z' }),
      night({ _id: 'night:a:2026-08-08', collectorId: 'a', night: '2026-08-08', recordedAt: '2026-08-08T03:00:00.000Z' }),
      night({ _id: 'night:b:2026-08-09', collectorId: 'b', night: '2026-08-09', recordedAt: '2026-08-09T03:00:00.000Z' }),
    ]);

    expect((await archive.ledger.recent({ limit: 10 })).map((event) => event._id)).toEqual([
      'night:b:2026-08-09',
      'night:a:2026-08-08',
      'night:a:2026-08-07',
    ]);
    expect(await archive.ledger.recent({ limit: 1 })).toHaveLength(1);
    expect(await archive.ledger.recent({ limit: 10, collectorId: 'a' })).toHaveLength(2);
    expect(await archive.ledger.recent({ limit: 10, since: '2026-08-08T00:00:00.000Z' })).toHaveLength(2);
    expect(await archive.ledger.recent({ limit: 10, kind: 'heal' })).toEqual([]);
    expect(await archive.ledger.recent({ limit: 0 })).toEqual([]);
  });
});

describe('npm run archive -- --record-night', () => {
  let root = '';
  let store: SnapshotStore;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'priceguard-ledger-'));
    store = new SnapshotStore(path.join(root, 'snapshots'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('scores the newest capture per collector and writes one event each', async () => {
    for (const snapshot of nights(9)) await store.save(snapshot);
    await store.save(makeSnapshot(9, { collectorId: OTHER, snapshotId: 'other-09' }));
    const archive = createMemoryArchive();
    const context = deps(archive, root);

    expect(await run(['--record-night', '--exit-code', '0'], context.options)).toBe(0);

    const events = await archive.ledger.recent({ limit: 10 });
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.collectorId).sort()).toEqual([OTHER, COLLECTOR].sort());
    const [first] = events;
    expect(first?.kind).toBe('night');
    if (first?.kind !== 'night') return;
    // Every watcher's reading, not a summary of them.
    expect(first.verdicts.map((verdict) => verdict.watcher).sort()).toEqual(
      ['row-drift', 'status-polling', 'value-plausibility'].sort(),
    );
    expect(first.nightly).toEqual({ exitCode: 0, meaning: 'quiet' });
    expect(archive.closes).toBe(1);
  });

  it('records a null baseline on the first night rather than refusing to record', async () => {
    await store.save(makeSnapshot(1));
    const archive = createMemoryArchive();

    expect(await run(['--record-night'], deps(archive, root).options)).toBe(0);

    const [event] = await archive.ledger.recent({ limit: 1 });
    expect(event?.kind === 'night' ? event.baseline : 'wrong shape').toBeNull();
  });

  it('classifies a night the drift watcher fires on', async () => {
    for (const snapshot of nights(8)) await store.save(snapshot);
    // Tonight: ready, no error, no rows, the break a status poller sleeps through.
    await store.save(makeSnapshot(9, { rows: [] }));
    const archive = createMemoryArchive();

    await run(['--record-night', '--exit-code', '1'], deps(archive, root).options);

    const [event] = await archive.ledger.recent({ limit: 1 });
    expect(event?.kind === 'night' ? event.classification : 'wrong shape').toBe('extraction-break');
  });

  it('exits 1 when there is nothing to score', async () => {
    const context = deps(createMemoryArchive(), root);

    expect(await run(['--record-night'], context.options)).toBe(1);
    expect(context.err()).toContain('nothing under');
  });
});

describe('npm run archive -- --record-heal and --events', () => {
  let root = '';

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'priceguard-heal-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('records a heal and says out loud that the collector id survived it', async () => {
    const archive = createMemoryArchive();
    const context = deps(archive, root);

    const code = await run(
      ['--record-heal', '--collector', COLLECTOR, '--gate', 'approved', '--outcome', 'healed',
       '--prompt', 'observed 9699000, expected 96990', '--page-loads', '12', '--trigger', 'value-plausibility'],
      context.options,
    );

    expect(code).toBe(0);
    expect(context.out()).toContain('is unchanged, which is the thesis');
    const [event] = await archive.ledger.recent({ limit: 1, kind: 'heal' });
    expect(event).toMatchObject({
      collectorIdChanged: false,
      trigger: 'value-plausibility',
      pageLoads: 12,
      // Typed by a human off `bdata budget`, which is the one thing that counts as measured.
      pageLoadsBasis: 'measured',
    });
  });

  it('exits 1 rather than 0 when the same attempt is recorded twice', async () => {
    const archive = createMemoryArchive();
    const argv = ['--record-heal', '--collector', COLLECTOR, '--gate', 'dry-run', '--outcome', 'planned'];

    expect(await run(argv, deps(archive, root).options)).toBe(0);
    expect(await run(argv, deps(archive, root).options)).toBe(1);
  });

  it('prints the ledger newest first and counts the claim at the bottom', async () => {
    const archive = createMemoryArchive();
    await run(['--record-heal', '--collector', COLLECTOR, '--gate', 'approved', '--outcome', 'healed'], deps(archive, root).options);
    const context = deps(archive, root);

    expect(await run(['--events'], context.options)).toBe(0);
    expect(context.out()).toContain('1 heal(s), collector id changed in 0');
  });

  it('exits 1 on an empty ledger', async () => {
    const context = deps(createMemoryArchive(), root);

    expect(await run(['--events'], context.options)).toBe(1);
    expect(context.err()).toContain('the ledger holds nothing');
  });

  it('filters by kind and by collector', async () => {
    const archive = createMemoryArchive();
    await run(['--record-heal', '--collector', COLLECTOR, '--gate', 'approved', '--outcome', 'healed'], deps(archive, root).options);

    const heals = deps(archive, root);
    expect(await run(['--events', '--kind', 'heal'], heals.options)).toBe(0);

    const nightsOnly = deps(archive, root);
    expect(await run(['--events', '--kind', 'night'], nightsOnly.options)).toBe(1);

    const other = deps(archive, root);
    expect(await run(['--events', '--collector', OTHER], other.options)).toBe(1);
  });
});

describe('npm run archive -- --baseline', () => {
  let root = '';
  let store: SnapshotStore;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'priceguard-baseline-'));
    store = new SnapshotStore(path.join(root, 'snapshots'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('computes a baseline over a window longer than anything on this disk', async () => {
    // 30 archived nights, 2 of them still on the laptop. Bright Data deleted its side after 16
    // days; this is the window that only exists because the archive does.
    const archive = createMemoryArchive({ seed: nights(30) });
    await store.save(makeSnapshot(29));
    await store.save(makeSnapshot(30));
    const context = deps(archive, root);

    const code = await run(['--baseline', '--window', '30', '--collector', COLLECTOR], context.options);

    expect(code).toBe(0);
    expect(context.out()).toContain('30 healthy night(s) of 30 archived');
    expect(context.out()).toContain('2 of them on this disk');
    expect(context.out()).toContain('rows  mean 2.0');
    expect(archive.closes).toBe(1);
  });

  it('takes a window by timestamp, for "the same fortnight last month"', async () => {
    const archive = createMemoryArchive({ seed: nights(30) });
    const context = deps(archive, root);

    expect(await run(['--baseline', '--since', '2026-08-20T00:00:00.000Z', '--window', '30'], context.options)).toBe(0);
    expect(context.out()).toContain('11 healthy night(s)');
  });

  it('reports "no healthy night" rather than a confident baseline of zero', async () => {
    // Every archived capture is ready-but-empty, which the platform cannot distinguish from
    // expired: so it is never evidence of a healthy day.
    const archive = createMemoryArchive({ seed: nights(9, { rows: [] }) });
    const context = deps(archive, root);

    expect(await run(['--baseline'], context.options)).toBe(1);
    expect(context.out()).toContain('none of them a healthy night');
  });

  it('exits 1 on an empty archive and 2 on a collector it does not hold', async () => {
    const empty = deps(createMemoryArchive(), root);
    expect(await run(['--baseline'], empty.options)).toBe(1);

    const seeded = deps(createMemoryArchive({ seed: nights(2) }), root);
    expect(await run(['--baseline', '--collector', 'c_typo'], seeded.options)).toBe(2);
  });
});

// ===========================================================================================
// The rate limiter behind the site's one live control
// ===========================================================================================

describe('a held lock is a refusal, not a fault', () => {
  /**
   * The deployed bug this pins. The Mongo limiter narrows its upsert filter to a document whose
   * `at` is older than the cutoff, so while the window is open nothing matches and `upsert: true`
   * makes the driver attempt an insert carrying an `_id` that already exists. E11000. The one
   * branch the limiter exists to express arrived as a thrown error.
   *
   * What made it costly is where the throw went: `guard` rewraps anything thrown as
   * ArchiveUnavailableError, `refreshLive` reads an unavailable archive as licence to fall back to
   * the committed captures, and that fallback path is deliberately unlimited. So the refusal became
   * a successful unlimited refresh and the shared hour stopped existing. Observed in production as
   * `source: "fixtures"` with `E11000 duplicate key error ... _id: "refresh-lock"` in `reason`.
   *
   * The in-memory limiter returns `false` for the same case, which is exactly why the suite was
   * green: one contract, two implementations, and only the untested one was on the request path.
   */
  it('recognises the driver\'s duplicate-key error, however it is shaped', () => {
    expect(isDuplicateKeyError({ code: 11000 })).toBe(true);
    expect(isDuplicateKeyError(Object.assign(new Error('E11000 duplicate key error'), { code: 11000 }))).toBe(true);
  });

  it('does not swallow anything else as a refusal', () => {
    expect(isDuplicateKeyError({ code: 121 })).toBe(false);
    expect(isDuplicateKeyError(new Error('connection refused'))).toBe(false);
    expect(isDuplicateKeyError({ code: '11000' })).toBe(false);
    expect(isDuplicateKeyError(null)).toBe(false);
    expect(isDuplicateKeyError(undefined)).toBe(false);
  });

  it('agrees with the in-memory limiter, which is the contract both implement', async () => {
    // The behaviour the Mongo path now matches: taken once, refused for the rest of the window.
    const archive = createMemoryArchive({ seed: [] });
    const window = 60 * 60 * 1000;
    expect(await archive.limiter.take('refresh-lock', new Date('2026-08-23T10:00:00Z'), window)).toBe(true);
    expect(await archive.limiter.take('refresh-lock', new Date('2026-08-23T10:30:00Z'), window)).toBe(false);
    expect(await archive.limiter.take('refresh-lock', new Date('2026-08-23T11:00:01Z'), window)).toBe(true);
  });
});

describe('the rate limiter', () => {
  const WINDOW = 60 * 60 * 1000;
  const at = (iso: string): Date => new Date(iso);

  it('lets the first caller through and reports when it was taken', async () => {
    const archive = createMemoryArchive();
    expect(await archive.limiter.lastTakenAt('refresh-lock')).toBeNull();

    expect(await archive.limiter.take('refresh-lock', at('2026-08-20T10:00:00Z'), WINDOW)).toBe(true);
    expect(await archive.limiter.lastTakenAt('refresh-lock')).toBe('2026-08-20T10:00:00.000Z');
  });

  it('refuses a second caller inside the window, whoever they are', async () => {
    const archive = createMemoryArchive();
    await archive.limiter.take('refresh-lock', at('2026-08-20T10:00:00Z'), WINDOW);

    // The point of a shared limit: the second caller is a different visitor and is still refused.
    expect(await archive.limiter.take('refresh-lock', at('2026-08-20T10:00:01Z'), WINDOW)).toBe(false);
    expect(await archive.limiter.take('refresh-lock', at('2026-08-20T10:59:59Z'), WINDOW)).toBe(false);
    // And the refusal did not move the clock forward, or a stream of callers would hold it open.
    expect(await archive.limiter.lastTakenAt('refresh-lock')).toBe('2026-08-20T10:00:00.000Z');
  });

  it('lets the next caller through once the window has elapsed', async () => {
    const archive = createMemoryArchive();
    await archive.limiter.take('refresh-lock', at('2026-08-20T10:00:00Z'), WINDOW);
    expect(await archive.limiter.take('refresh-lock', at('2026-08-20T11:00:01Z'), WINDOW)).toBe(true);
    expect(await archive.limiter.lastTakenAt('refresh-lock')).toBe('2026-08-20T11:00:01.000Z');
  });

  it('keeps separate names separate', async () => {
    const archive = createMemoryArchive();
    await archive.limiter.take('refresh-lock', at('2026-08-20T10:00:00Z'), WINDOW);
    expect(await archive.limiter.take('something-else', at('2026-08-20T10:00:00Z'), WINDOW)).toBe(true);
  });
});
