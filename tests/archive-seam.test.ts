/**
 * The seam the detector reaches the archive through — and the ledger row a real heal now writes.
 *
 * Two things were true before this file existed. The archive was well tested and nothing on a
 * default path consulted it, so `BASELINE_WINDOW` was still seven nights of whatever one laptop
 * happened to hold. And the heal ledger's only writer was a human typing
 * `npm run archive -- --record-heal` afterwards, which made the hackathon's central claim — the
 * collector id never changes across a heal — a claim recorded by the person making it.
 *
 * Same two invariants as `tests/archive.test.ts`, and they are the reason this is testable at all:
 *
 * 1. **Nothing here needs the `mongodb` driver.** `openArchiveReader` takes its opener as a
 *    dependency, so the whole path runs against `createMemoryArchive`.
 * 2. **Nothing here needs `MONGODB_URI`, and nothing here dials a cluster.** The two spawned cases
 *    pass `MONGODB_URI=''`, which wins over `.env` — so they exercise the real refusal on a machine
 *    that has a real archive configured.
 */

import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

import { describe, expect, it } from 'vitest';

import { createMemoryArchive, healGateOf, healOutcomeOf } from '../src/archive/index.js';
import type { MemoryArchive } from '../src/archive/index.js';
import {
  ARCHIVE_FLAG_WHY,
  archiveFlagHelp,
  ArchiveNotUsableError,
  noArchiveConfigured,
  noLedgerConfigured,
  openArchiveIfConfigured,
  openArchiveReader,
  recordHealIdChange,
  recordHealResult,
} from '../src/cli/archive-seam.js';
import { run as runArchiveCli } from '../src/cli/archive.js';
import { intoLedger } from '../src/cli/heal.js';
import type { ProductRow, Snapshot } from '../src/core/types.js';
import { estimateLoopCost } from '../src/heal/index.js';
import type { HealLoopResult, HealOutcome } from '../src/heal/index.js';
import { validateOpaqueRow } from '../src/store/index.js';

const COLLECTOR = 'c_msz0s7tt1xi6d8igif';
const ROOT = path.resolve(import.meta.dirname, '..');

function makeRow(index: number): ProductRow {
  return {
    sku: `sku-${index}`,
    retailer: 'croma',
    url: `https://example.test/p/${index}`,
    title: `Laptop ${index}`,
    price: 74_990,
    listPrice: 89_990,
    currency: 'INR',
    inStock: true,
  };
}

function night(day: number): Snapshot {
  const stamp = String(day).padStart(2, '0');
  return {
    snapshotId: `snap-${stamp}`,
    collectorId: COLLECTOR,
    capturedAt: `2026-08-${stamp}T02:00:00.000Z`,
    status: 'ready',
    rows: [makeRow(1), makeRow(2)],
    job: { pageLoads: 2, errorCode: null, errorMessage: null },
  };
}

/** Everything `openArchiveReader` needs, with the environment and the opener supplied. */
function seamDeps(archive: MemoryArchive, env: Record<string, string | null> = {}) {
  return {
    root: ROOT,
    env: (key: string): string | null =>
      key in env ? (env[key] ?? null) : key === 'MONGODB_URI' ? 'mongodb://injected/none' : null,
    openArchive: async (): Promise<MemoryArchive> => archive,
  };
}

/** A finished loop, as the recorder sees it. Only the fields a ledger row reads are populated. */
function loopResult(overrides: Partial<HealLoopResult> = {}): HealLoopResult {
  return {
    collectorId: COLLECTOR,
    outcome: 'healed',
    mutation: 'applied',
    cost: estimateLoopCost({ urlCount: 19, detectRunAlreadySpent: true }),
    prompt: {
      text: 'observed 9699000, expected 96990, cause: a divide by 100 that is not there',
      length: 74,
      included: [],
      dropped: [],
      fields: [],
      droppedFields: [],
    },
    healEnvelope: null,
    approveEnvelope: null,
    diff: null,
    verify: null,
    envelopePaths: [],
    messages: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Opening the archive from a detector
// ---------------------------------------------------------------------------

describe('openArchiveReader', () => {
  it('gives the detector the same three-method reader the store offers', async () => {
    const archive = createMemoryArchive({ seed: [night(1), night(2), night(3)] });

    const handle = await openArchiveReader(seamDeps(archive));

    expect((await handle.reader.recent(COLLECTOR, 2)).map((s) => s.snapshotId)).toEqual([
      'snap-02',
      'snap-03',
    ]);
    expect(await handle.reader.load(COLLECTOR, 'snap-01')).not.toBeNull();
    await handle.close();
    expect(archive.closes).toBe(1);
  });

  it('refuses with a sentence and a next step when there is no MONGODB_URI', async () => {
    const archive = createMemoryArchive();

    await expect(openArchiveReader(seamDeps(archive, { MONGODB_URI: null }))).rejects.toThrow(
      ArchiveNotUsableError,
    );

    // The shape `npm run archive` already prints: what is missing, what to do, and the reassurance
    // that everything else works without it. Never a stack trace.
    const message = noArchiveConfigured();
    expect(message).toContain('MONGODB_URI');
    expect(message).toContain('Drop --archive');
    expect(message).toContain('npm run archive -- --push');
  });

  it('never falls back to disk — the refusal is the feature', async () => {
    const archive = createMemoryArchive({ seed: [night(1)] });
    let opened = false;

    await expect(
      openArchiveReader({
        root: ROOT,
        env: () => null,
        openArchive: async () => {
          opened = true;
          return archive;
        },
      }),
    ).rejects.toThrow(/MONGODB_URI/);

    // A silent fallback would be exactly the class of quiet wrongness this detector exists to
    // catch: the same numbers, computed over a shorter history, with nothing on screen saying so.
    expect(opened).toBe(false);
  });

  it('names the flag that asked, so the refusal is about what the operator typed', async () => {
    const archive = createMemoryArchive();

    await expect(
      openArchiveReader({ ...seamDeps(archive, { MONGODB_URI: null }), flag: '--archive' }),
    ).rejects.toThrow(/Drop --archive/);
  });

  it('passes the row validator through, so --schema can read a foreign collector\'s captures', async () => {
    // An archive of opaque rows, like the one `watch:once --schema` reads: a capture from a
    // collector this repo has never seen is not a price-board row and must not be validated as one.
    const archive = createMemoryArchive<Record<string, unknown>>({ parseRow: validateOpaqueRow });
    let received: unknown;

    await openArchiveReader<Record<string, unknown>>({
      root: ROOT,
      env: (key) => (key === 'MONGODB_URI' ? 'mongodb://injected/none' : null),
      openArchive: async (_uri, _db, options) => {
        received = options.parseRow;
        return archive;
      },
      parseRow: validateOpaqueRow,
    });

    expect(received).toBe(validateOpaqueRow);
  });

  it('reads the database name from the environment, defaulting to the one the CLI uses', async () => {
    const archive = createMemoryArchive();
    const seen: string[] = [];
    const open = async (_uri: string, dbName: string): Promise<MemoryArchive> => {
      seen.push(dbName);
      return archive;
    };

    await openArchiveReader({
      root: ROOT,
      env: (key) => (key === 'MONGODB_URI' ? 'mongodb://injected/none' : null),
      openArchive: open,
    });
    await openArchiveReader({
      root: ROOT,
      env: (key) => (key === 'MONGODB_DB' ? 'other' : 'mongodb://injected/none'),
      openArchive: open,
    });

    expect(seen).toEqual(['priceguard', 'other']);
  });
});

describe('openArchiveIfConfigured', () => {
  it('returns the reason rather than throwing, for the path that did not ask for an archive', async () => {
    const archive = createMemoryArchive();

    const attempt = await openArchiveIfConfigured(seamDeps(archive, { MONGODB_URI: null }));

    expect('unavailable' in attempt).toBe(true);
    expect('unavailable' in attempt ? attempt.unavailable : '').toContain('MONGODB_URI');
  });

  it('says the heal is unaffected, because by then the credits are already spent', () => {
    expect(noLedgerConfigured()).toContain('Nothing above is affected');
    expect(noLedgerConfigured()).toContain('--record-heal');
  });
});

describe('archiveFlagHelp', () => {
  it('says why the flag exists, in the one sentence that justifies it', () => {
    expect(ARCHIVE_FLAG_WHY).toContain('16 days');
    expect(ARCHIVE_FLAG_WHY).toContain('7');
    expect(ARCHIVE_FLAG_WHY).toContain('September');
  });

  it('lays out to whichever column the calling usage block uses', () => {
    const lines = archiveFlagHelp(23).split('\n');

    expect(lines[0]?.startsWith('--archive')).toBe(true);
    expect(lines[0]?.slice(0, 23).trimEnd()).toBe('--archive');
    for (const line of lines.slice(1)) expect(line.slice(0, 23)).toBe(' '.repeat(23));
  });
});

// ---------------------------------------------------------------------------
// The heal, as a ledger row
// ---------------------------------------------------------------------------

describe('the loop result in the ledger\'s vocabulary', () => {
  const gates: Array<[HealOutcome, string]> = [
    ['healed', 'approved'],
    ['not-fixed', 'approved'],
    ['rejected', 'rejected'],
    ['planned', 'dry-run'],
    ['failed', 'refused'],
  ];

  it.each(gates)('maps the %s loop outcome to the %s gate', (outcome, gate) => {
    expect(healGateOf({ outcome, approveEnvelope: null })).toBe(gate);
  });

  it('distinguishes a heal that died at the gate from one that never reached it', () => {
    const envelope = {
      collectorId: COLLECTOR,
      status: 'approved',
      completedSteps: [],
      prompt: null,
      viewUrl: null,
      nextStep: null,
      previewResult: null,
      diffSummary: null,
      error: null,
    };

    expect(healGateOf({ outcome: 'failed', approveEnvelope: envelope })).toBe('approved');
    expect(healGateOf({ outcome: 'failed', approveEnvelope: null })).toBe('refused');
  });

  it('keeps the five outcomes distinct rather than collapsing two into one row', () => {
    expect(healOutcomeOf('healed')).toBe('healed');
    expect(healOutcomeOf('planned')).toBe('planned');
    // The board is still wrong, and that is not the same fact as the loop falling over.
    expect(healOutcomeOf('not-fixed')).toBe('unverified');
    expect(healOutcomeOf('rejected')).toBe('refused');
    expect(healOutcomeOf('failed')).toBe('failed');
  });
});

describe('recordHealResult', () => {
  it('writes the thesis as a field, on the real path, from the loop\'s own result', async () => {
    const archive = createMemoryArchive();

    const attempt = await recordHealResult(archive, {
      result: loopResult(),
      trigger: 'value-plausibility',
      startedAt: '2026-08-19T03:00:00.000Z',
      recordedAt: '2026-08-19T03:41:00.000Z',
    });

    expect(attempt.recorded).toBe(true);
    const [event] = await archive.ledger.recent({ limit: 5, kind: 'heal' });
    expect(event).toMatchObject({
      kind: 'heal',
      collectorId: COLLECTOR,
      collectorIdBefore: COLLECTOR,
      collectorIdAfter: COLLECTOR,
      collectorIdChanged: false,
      trigger: 'value-plausibility',
      gate: 'approved',
      outcome: 'healed',
      night: '2026-08-19',
    });
  });

  it('reads the id afterwards off the platform\'s envelope, not off the id we sent', async () => {
    const archive = createMemoryArchive();
    const envelope = {
      collectorId: COLLECTOR,
      status: 'approved',
      completedSteps: [],
      prompt: null,
      viewUrl: null,
      nextStep: null,
      previewResult: null,
      diffSummary: null,
      error: null,
    };

    await recordHealResult(archive, {
      result: loopResult({ approveEnvelope: { ...envelope, collectorId: 'c_something_else' } }),
      trigger: 'row-drift',
      startedAt: '2026-08-19T03:00:00.000Z',
      recordedAt: '2026-08-19T03:00:00.000Z',
    });

    // A field assigned from the value it is compared against proves nothing. This is the only
    // reason `collectorIdChanged: false` on every other row means anything.
    const [event] = await archive.ledger.recent({ limit: 5, kind: 'heal' });
    expect(event).toMatchObject({ collectorIdAfter: 'c_something_else', collectorIdChanged: true });
  });

  it('records page loads as the loop ceiling, labelled as one — never as a measurement', async () => {
    const archive = createMemoryArchive();

    await recordHealResult(archive, {
      result: loopResult(),
      trigger: 'row-drift',
      startedAt: '2026-08-19T03:00:00.000Z',
      recordedAt: '2026-08-19T03:00:00.000Z',
    });

    const [event] = await archive.ledger.recent({ limit: 5, kind: 'heal' });
    // 19 URLs: the verify re-run is 19 certain page loads and the heal is a range the platform
    // decides, so what is knowable in advance is the ceiling. The basis says which it is, because a
    // ledger that laundered an estimate into a measurement would be worse than no ledger.
    expect(event).toMatchObject({ pageLoads: 38, pageLoadsBasis: 'upper-bound' });
  });

  it('records a dry run as the one exactly-known figure: nothing', async () => {
    const archive = createMemoryArchive();

    await recordHealResult(archive, {
      result: loopResult({ outcome: 'planned', mutation: 'none' }),
      trigger: 'row-drift',
      startedAt: '2026-08-19T03:00:00.000Z',
      recordedAt: '2026-08-19T03:00:00.000Z',
    });

    const [event] = await archive.ledger.recent({ limit: 5, kind: 'heal' });
    expect(event).toMatchObject({ gate: 'dry-run', outcome: 'planned', pageLoads: 0, pageLoadsBasis: 'measured' });
  });

  it('never rewrites a heal, and says so rather than reporting a write', async () => {
    const archive = createMemoryArchive();
    const input = {
      result: loopResult(),
      trigger: 'row-drift',
      startedAt: '2026-08-19T03:00:00.000Z',
      recordedAt: '2026-08-19T03:00:00.000Z',
    };

    await recordHealResult(archive, input);
    const again = await recordHealResult(archive, input);

    expect(again.recorded).toBe(false);
    expect(again.note).toContain('never rewritten');
  });

  it('turns an unreachable ledger into a warning, because a heal already spent the credits', async () => {
    const exploding = {
      ledger: {
        record: async (): Promise<never> => {
          throw new Error('connection <monitor> to 10.0.0.1:27017 closed');
        },
        recent: async () => [],
      },
    };

    const attempt = await recordHealResult(exploding, {
      result: loopResult(),
      trigger: 'row-drift',
      startedAt: '2026-08-19T03:00:00.000Z',
      recordedAt: '2026-08-19T03:00:00.000Z',
    });

    expect(attempt.recorded).toBe(false);
    expect(attempt.note).toContain('the ledger did not take it');
    // And it says how to put the row back by hand, since the attempt itself is unrepeatable.
    expect(attempt.note).toContain('--record-heal');
  });
});

describe('recordHealIdChange', () => {
  it('writes the event that would falsify the claim, before the failure propagates', async () => {
    const archive = createMemoryArchive();

    const attempt = await recordHealIdChange(archive, {
      collectorIdBefore: COLLECTOR,
      observed: 'c_a_brand_new_collector',
      startedAt: '2026-08-19T03:00:00.000Z',
      recordedAt: '2026-08-19T03:10:00.000Z',
      trigger: 'row-drift',
      prompt: 'observed nulls in price',
      pageLoads: 38,
    });

    expect(attempt.recorded).toBe(true);
    const [event] = await archive.ledger.recent({ limit: 5, kind: 'heal' });
    expect(event).toMatchObject({
      collectorIdBefore: COLLECTOR,
      collectorIdAfter: 'c_a_brand_new_collector',
      collectorIdChanged: true,
      outcome: 'failed',
      gate: 'refused',
    });
  });
});

describe('npm run archive -- --events, over rows the heal loop wrote itself', () => {
  it('surfaces the collector id per heal, and counts the ones that changed', async () => {
    const archive = createMemoryArchive();
    const stdout: string[] = [];

    await recordHealResult(archive, {
      result: loopResult(),
      trigger: 'value-plausibility',
      startedAt: '2026-08-19T03:00:00.000Z',
      recordedAt: '2026-08-19T03:00:00.000Z',
    });

    const code = await runArchiveCli(['--events', '--kind', 'heal'], {
      root: ROOT,
      env: (key: string) => (key === 'MONGODB_URI' ? 'mongodb://injected/none' : null),
      openArchive: async () => archive,
      out: (text: string) => void stdout.push(text),
      err: () => undefined,
    });

    const printed = stdout.join('');
    expect(code).toBe(0);
    expect(printed).toContain('heal healed');
    expect(printed).toContain('id unchanged');
    // The ceiling prints as a ceiling. `12 page loads` and `<= 38 page loads` are different claims.
    expect(printed).toContain('<= 38 page loads (ceiling)');
    expect(printed).toContain('1 heal(s), collector id changed in 0.');
  });
});

describe('intoLedger — the guarantee that a heal never dies of bookkeeping', () => {
  const printed = (): { lines: string[]; out: (line: string) => void } => {
    const lines: string[] = [];
    return { lines, out: (line: string) => void lines.push(line) };
  };

  it('records through the connection --archive already opened, and leaves it open', async () => {
    const archive = createMemoryArchive();
    const out = printed();
    const err = printed();

    const written = await intoLedger({
      root: ROOT,
      handle: { reader: (await openArchiveReader(seamDeps(archive))).reader, ledger: archive.ledger, close: archive.close },
      record: (handle) =>
        recordHealResult(handle, {
          result: loopResult(),
          trigger: 'row-drift',
          startedAt: '2026-08-19T03:00:00.000Z',
          recordedAt: '2026-08-19T03:00:00.000Z',
        }),
      out: out.out,
      err: err.out,
    });

    expect(written.recorded).toBe(true);
    expect(out.lines.join('')).toContain('recorded to the heal ledger');
    expect(err.lines).toEqual([]);
    // Closing a handle it did not open would pull the socket out from under the command.
    expect(archive.closes).toBe(0);
  });

  it('opens and closes its own connection when the heal did not ask for --archive', async () => {
    const archive = createMemoryArchive();
    const out = printed();

    // The auto-record path: `npm run heal --go` on a machine that has MONGODB_URI set never has to
    // be told twice. A real heal is unrepeatable, so a forgotten flag must not cost the row.
    const written = await intoLedger({
      root: ROOT,
      handle: null,
      open: async () => ({ reader: (await openArchiveReader(seamDeps(archive))).reader, ledger: archive.ledger, close: archive.close }),
      record: (handle) =>
        recordHealResult(handle, {
          result: loopResult(),
          trigger: 'row-drift',
          startedAt: '2026-08-19T03:00:00.000Z',
          recordedAt: '2026-08-19T03:00:00.000Z',
        }),
      out: out.out,
    });

    expect(written.recorded).toBe(true);
    expect(archive.closes).toBe(1);
    expect((await archive.ledger.recent({ limit: 5, kind: 'heal' })).length).toBe(1);
  });

  it('skips with a printed reason when no archive is configured, which is the fresh-clone case', async () => {
    const out = printed();
    const err = printed();

    const written = await intoLedger({
      root: ROOT,
      handle: null,
      open: async (options) => ({ unavailable: options.absentMessage }),
      record: async () => {
        throw new Error('must not be reached');
      },
      out: out.out,
      err: err.out,
    });

    expect(written.recorded).toBe(false);
    expect(out.lines.join('')).toContain('not recorded');
    expect(out.lines.join('')).toContain('Nothing above is affected');
    expect(err.lines).toEqual([]);
  });

  it('warns rather than throwing when the connection dies mid-write', async () => {
    const err = printed();

    const written = await intoLedger({
      root: ROOT,
      handle: null,
      open: async () => {
        throw new Error('server selection timed out after 10000 ms');
      },
      record: async () => ({ recorded: true, note: 'unreachable' }),
      err: err.out,
    });

    // Not a rejected promise: the heal above it has already spent credits and rewritten a template,
    // and the exit code has to keep describing that rather than this.
    expect(written.recorded).toBe(false);
    expect(err.lines.join('')).toContain('warning:');
    expect(err.lines.join('')).toContain('server selection timed out');
  });

  it('reports a refused write on stderr and still resolves', async () => {
    const err = printed();

    const written = await intoLedger({
      root: ROOT,
      handle: null,
      open: async () => ({
        reader: { load: async () => null, list: async () => [], recent: async () => [] },
        ledger: {
          record: async (): Promise<never> => {
            throw new Error('not authorized on priceguard to execute command');
          },
          recent: async () => [],
        },
        close: async () => undefined,
      }),
      record: (handle) =>
        recordHealResult(handle, {
          result: loopResult(),
          trigger: 'row-drift',
          startedAt: '2026-08-19T03:00:00.000Z',
          recordedAt: '2026-08-19T03:00:00.000Z',
        }),
      err: err.out,
    });

    expect(written.recorded).toBe(false);
    expect(err.lines.join('')).toContain('the ledger did not take it');
  });
});

// ---------------------------------------------------------------------------
// The two commands, refusing
//
// Spawned with `MONGODB_URI=''`, which wins over `.env`. Neither case can reach a cluster, and
// neither passes `--go`, so nothing is billed and nothing is written.
// ---------------------------------------------------------------------------

const execFileAsync = promisify(execFile);

interface Run {
  stdout: string;
  stderr: string;
  code: number;
}

async function command(entry: string, args: readonly string[], env: Record<string, string> = {}): Promise<Run> {
  const tsx = path.join(ROOT, 'node_modules', '.bin', 'tsx');
  try {
    const { stdout, stderr } = await execFileAsync(tsx, [entry, ...args], {
      cwd: ROOT,
      env: { ...process.env, BRIGHTDATA_API_KEY: '', MONGODB_URI: '', ...env },
    });
    return { stdout, stderr, code: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: failure.stdout ?? '', stderr: failure.stderr ?? '', code: failure.code ?? 1 };
  }
}

describe('--archive with no archive', () => {
  it('refuses in watch:once with a sentence, and exits on bad input', async () => {
    const result = await command('src/cli/watch.ts', ['--archive']);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain('no MONGODB_URI in .env');
    expect(result.stderr).toContain('Drop --archive');
    expect(result.stderr).not.toContain('at Object.');
  }, 60_000);

  it('refuses in heal the same way, before anything is read or spent', async () => {
    const result = await command('src/cli/heal.ts', ['--archive', '--root', 'fixtures/snapshots']);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain('no MONGODB_URI in .env');
    expect(result.stderr).not.toContain('at Object.');
    // The refusal comes before the plan: nothing about the store is printed, because nothing was read.
    expect(result.stdout).not.toContain('HEAL PROMPT');
  }, 60_000);

  it('catches the flag npm swallowed, which would have run the wrong history quietly', async () => {
    const result = await command('src/cli/watch.ts', [], { npm_config_archive: 'true' });

    expect(result.code).toBe(2);
    expect(result.stderr).toContain('npm swallowed --archive');
    expect(result.stderr).toContain('npm run watch:once -- --archive');
  }, 60_000);
});

describe('every run says where its baseline came from', () => {
  it('names the store and the number of nights with no --archive at all', async () => {
    const result = await command('src/cli/watch.ts', []);

    // Printed whether or not the flag was passed: "normal" is only as meaningful as the history
    // behind it, and a reader who cannot see how many nights that was cannot judge the verdict.
    expect(result.stdout).toContain('baseline ');
    expect(result.stdout).toMatch(/baseline (no nights|\d+ nights?) from this disk/);
  }, 60_000);

  it('prints the same line under a heal plan, before anything is spent', async () => {
    const result = await command('src/cli/heal.ts', ['--root', 'fixtures/snapshots', '--force']);

    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/nights {6}\d+ nights? from this disk/);
  }, 60_000);
});
