/**
 * The archive, tested without an archive.
 *
 * `src/archive/` and `src/cli/archive.ts` had zero tests, and the reason was structural: the only
 * implementation talked to an Atlas cluster over the network with a password in a `.env` file. So
 * the first thing here is `createMemoryArchive`, which the interface was plainly designed for and
 * which was never written — everything below runs against it.
 *
 * Two properties this file is here to keep true, beyond the behaviour of each function:
 *
 * 1. **Nothing in this suite needs the `mongodb` driver.** Not installed, not imported, not
 *    mocked. `mongodb` is an optional dependency and every command except `npm run archive` must
 *    work with it absent; a test suite that could not run without it would quietly make that false.
 * 2. **Nothing in this suite needs `MONGODB_URI`.** The CLI takes its archive and its configuration
 *    as injected dependencies, so a test can exercise the whole flag surface — including both
 *    refusals and all four exit codes — without a cluster to point at.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  ArchiveUnavailableError,
  archiveReader,
  canonicalJson,
  createMemoryArchive,
  createRedactor,
  describeConflict,
  digestOf,
  documentId,
  planPush,
  REDACTED,
} from '../src/archive/index.js';
import type { SnapshotArchive } from '../src/archive/index.js';
import type { ProductRow, Snapshot } from '../src/core/types.js';
import {
  DEFAULT_PULL_LIMIT,
  UsageError,
  chooseStore,
  parseOptions,
  run,
} from '../src/cli/archive.js';
import { MalformedSnapshotError, SnapshotStore } from '../src/store/index.js';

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
function deps(archive: SnapshotArchive, root: string, env: Record<string, string | null> = {}) {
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
// planPush — the arithmetic both implementations share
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

  it('reports — and never writes — an id held with different bytes', () => {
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
    // The one that failed is genuinely not there — which is why it must not be counted as held.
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
    expect(options).toEqual({ direction: 'push', root: undefined, collector: undefined, limit: DEFAULT_PULL_LIMIT });
  });

  it('reads every flag it documents', () => {
    const options = parseOptions(['--pull', '--root', 'snapshots', '--collector', COLLECTOR, '--limit', '5']);

    expect(options).toEqual({ direction: 'pull', root: 'snapshots', collector: COLLECTOR, limit: 5 });
  });

  it('refuses both directions at once', () => {
    expect(() => parseOptions(['--push', '--pull'])).toThrow(UsageError);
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
    expect(context.err()).toContain('not both');
  });

  it('exits 2 when the driver is missing, and says how to install it', async () => {
    const context = deps(createMemoryArchive(), root);
    const code = await run([], {
      ...context.options,
      openArchive: () => {
        throw new ArchiveUnavailableError(
          'the `mongodb` driver is not installed. It is an optional dependency, because everything ' +
            'except `npm run archive` works without it — run `npm install --save-optional mongodb`.',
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
      // changed — so an overwrite here can silently replace committed evidence, and a pull can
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
