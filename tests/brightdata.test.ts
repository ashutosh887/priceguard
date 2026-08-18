/**
 * Adapter tests. Every fixture here is hand-written: no collector has been generated yet,
 * and nothing in this file may spawn a process or touch the network.
 */

import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { Clock, ProductRow, Snapshot } from '../src/core/types.js';
import {
  BrightDataCli,
  classifyFailure,
  CliInvocationError,
  EnvelopeParseError,
  InvalidArgumentError,
  isReadyButEmpty,
  mapSnapshotStatus,
  parseRupees,
  parseSnapshotEnvelope,
  parseStock,
  PINNED_CLI_PACKAGE,
  retailerFromUrl,
  UnknownRetailerError,
  type CommandResult,
  type CommandRunner,
} from '../src/brightdata/index.js';

const CTX = { snapshotId: 's_1', collectorId: 'c_mp7x8a9b2c0d1e2f', capturedAt: '2026-08-18T02:14:00.000Z' };

const CROMA_URL = 'https://www.croma.com/laptop/p/302145';
const RELIANCE_URL = 'https://www.reliancedigital.in/laptop/p/49302145';
const VIJAY_URL = 'https://www.vijaysales.com/p/198432/laptop';

/* ------------------------------------------------------------------ fixtures -- */

/** A healthy run: the bare array `bdata scraper run -o` actually writes. */
const HEALTHY_RUN: unknown = [
  {
    sku: 'HP-14S-FQ1089AU',
    url: CROMA_URL,
    title: 'HP 14s AMD Ryzen 5 Laptop',
    price: '₹84,990',
    mrp: '₹1,04,990',
    currency: 'INR',
    availability: 'In stock',
  },
  {
    sku: 'HP-14S-FQ1089AU',
    url: RELIANCE_URL,
    title: 'HP 14s Ryzen 5 Thin & Light Laptop',
    price: 'Rs. 1,04,990',
    mrp: '',
    availability: 'Sold Out',
  },
];

/** The thesis: the job says `ready` and the rows are gone. */
const READY_BUT_EMPTY: unknown = { status: 'ready', data: [], page_loads: 3 };

/** A genuinely failed run. */
const FAILED_RUN: unknown = {
  status: 'failed',
  data: [],
  error_code: 'zone_blocked',
  error_message: 'Web Unlocker zone rejected the request',
};

/** The rebuild signal, arriving only as free text inside the message. */
const CODE_WORKER_FAILURE: unknown = {
  status: 'failed',
  results: [],
  message: 'TypeError: page.click is not_supported_in_code_worker',
};

/** HTTP 200 with a not-found template: the row exists, every field is empty. */
const NOT_FOUND_TEMPLATE: unknown = {
  status: 'ready',
  data: [{ sku: 'DELL-3520', url: VIJAY_URL, title: null, price: '', mrp: null, availability: '-' }],
};

/** A status word nobody documented. Must never crash the nightly run. */
const UNRECOGNISED_STATUS: unknown = { status: 'quiescing', data: [] };

/* ----------------------------------------------------------------- parseRupees -- */

describe('parseRupees', () => {
  it('reads Indian retail price strings, lakh grouping included', () => {
    expect(parseRupees('₹84,990')).toBe(84990);
    expect(parseRupees('84,990.00')).toBe(84990);
    expect(parseRupees('Rs. 1,04,990')).toBe(104990);
    expect(parseRupees('₹1,04,990/-')).toBe(104990);
    expect(parseRupees('INR 84990')).toBe(84990);
    expect(parseRupees('₹ 84,990')).toBe(84990);
    expect(parseRupees('84990')).toBe(84990);
    expect(parseRupees(84990)).toBe(84990);
    expect(parseRupees(84990.4)).toBe(84990);
  });

  it('reads the { value, currency } pair Scraper Studio sometimes emits', () => {
    expect(parseRupees({ value: 51.77, currency: 'GBP' })).toBe(52);
  });

  it('returns null — never 0, never NaN — for everything it cannot read', () => {
    const unreadable: unknown[] = [
      '',
      '   ',
      'N/A',
      'n/a',
      '-',
      '—',
      null,
      undefined,
      NaN,
      Infinity,
      -1,
      '₹84,990 – ₹99,990', // a range is two candidate prices, so we know none of them
      'Save ₹5,000', // a label leaked into the price field: a break, not a price
      'Price on request',
      true,
      [],
      {},
      { value: 'N/A' },
    ];
    for (const input of unreadable) {
      const parsed = parseRupees(input);
      expect(parsed, `input: ${String(input)}`).toBeNull();
      expect(Number.isNaN(parsed as number)).toBe(false);
      expect(parsed).not.toBe(0);
    }
  });

  it('keeps a literal zero, because "₹0" is data and null is absence', () => {
    expect(parseRupees('₹0')).toBe(0);
  });
});

/* ------------------------------------------------------------------ parseStock -- */

describe('parseStock', () => {
  it('maps availability text to a boolean where it can', () => {
    expect(parseStock('In stock')).toBe(true);
    expect(parseStock('in_stock')).toBe(true);
    expect(parseStock('Available')).toBe(true);
    expect(parseStock(true)).toBe(true);
    expect(parseStock('Out of Stock')).toBe(false);
    expect(parseStock('Out-of-Stock')).toBe(false);
    expect(parseStock('Sold Out')).toBe(false);
    expect(parseStock('Notify Me')).toBe(false);
    expect(parseStock(false)).toBe(false);
  });

  it('returns null for anything unfamiliar rather than guessing', () => {
    for (const input of ['', '  ', 'N/A', '-', 'Preorder', 'backordered', null, undefined, 3, {}]) {
      expect(parseStock(input), `input: ${String(input)}`).toBeNull();
    }
  });
});

/* --------------------------------------------------------------- retailer map -- */

describe('retailerFromUrl', () => {
  it('maps the three retailers on the board', () => {
    expect(retailerFromUrl(CROMA_URL)).toBe('croma');
    expect(retailerFromUrl(RELIANCE_URL)).toBe('reliance_digital');
    expect(retailerFromUrl(VIJAY_URL)).toBe('vijay_sales');
    expect(retailerFromUrl('https://croma.com/x')).toBe('croma');
    expect(retailerFromUrl('https://m.vijaysales.com/x')).toBe('vijay_sales');
  });

  it('throws on an unknown host instead of defaulting a column', () => {
    expect(() => retailerFromUrl('https://www.amazon.in/dp/B0C1')).toThrow(UnknownRetailerError);
    expect(() => retailerFromUrl('not a url')).toThrow(UnknownRetailerError);
    expect(() => retailerFromUrl(undefined)).toThrow(UnknownRetailerError);
  });
});

/* ------------------------------------------------------------------- statuses -- */

describe('mapSnapshotStatus', () => {
  it('maps the vocabulary we know', () => {
    expect(mapSnapshotStatus('ready')).toBe('ready');
    expect(mapSnapshotStatus('done')).toBe('ready');
    expect(mapSnapshotStatus('BUILDING')).toBe('running');
    expect(mapSnapshotStatus('collecting')).toBe('running');
    expect(mapSnapshotStatus('failed')).toBe('failed');
    expect(mapSnapshotStatus('ai_trigger_failed')).toBe('failed');
    expect(mapSnapshotStatus('expired')).toBe('expired');
  });

  it('maps anything else to unknown without throwing', () => {
    for (const input of ['quiescing', '', null, undefined, 42, {}]) {
      expect(mapSnapshotStatus(input), `input: ${String(input)}`).toBe('unknown');
    }
  });
});

/* ------------------------------------------------------- parseSnapshotEnvelope -- */

describe('parseSnapshotEnvelope', () => {
  it('parses a healthy run from the bare array the CLI writes', () => {
    const snapshot = parseSnapshotEnvelope(HEALTHY_RUN, CTX);

    expect(snapshot.status).toBe('ready');
    expect(snapshot.snapshotId).toBe('s_1');
    expect(snapshot.collectorId).toBe(CTX.collectorId);
    expect(snapshot.capturedAt).toBe(CTX.capturedAt);
    expect(snapshot.rows).toHaveLength(2);

    const [croma, reliance] = snapshot.rows as [ProductRow, ProductRow];
    expect(croma).toEqual({
      sku: 'HP-14S-FQ1089AU',
      retailer: 'croma',
      url: CROMA_URL,
      title: 'HP 14s AMD Ryzen 5 Laptop',
      price: 84990,
      listPrice: 104990,
      currency: 'INR',
      inStock: true,
    });
    expect(reliance.retailer).toBe('reliance_digital');
    expect(reliance.price).toBe(104990);
    expect(reliance.listPrice).toBeNull();
    expect(reliance.currency).toBeNull();
    expect(reliance.inStock).toBe(false);
  });

  it('parses ready-with-empty-rows faithfully instead of calling it an error', () => {
    const snapshot = parseSnapshotEnvelope(READY_BUT_EMPTY, CTX);

    expect(snapshot.status).toBe('ready');
    expect(snapshot.rows).toEqual([]);
    expect(snapshot.job.pageLoads).toBe(3);
    expect(snapshot.job.errorCode).toBeNull();
    expect(isReadyButEmpty(snapshot)).toBe(true);
  });

  it('records a failed run with its error verbatim', () => {
    const snapshot = parseSnapshotEnvelope(FAILED_RUN, CTX);

    expect(snapshot.status).toBe('failed');
    expect(snapshot.job.errorCode).toBe('zone_blocked');
    expect(snapshot.job.errorMessage).toBe('Web Unlocker zone rejected the request');
  });

  it('lifts not_supported_in_code_worker out of a free-text message into errorCode', () => {
    const snapshot = parseSnapshotEnvelope(CODE_WORKER_FAILURE, CTX);

    expect(snapshot.job.errorCode).toBe('not_supported_in_code_worker');
    expect(classifyFailure(snapshot)).toBe('rebuild');
  });

  it('keeps a not-found-template row, with null fields, rather than rejecting it', () => {
    const snapshot = parseSnapshotEnvelope(NOT_FOUND_TEMPLATE, CTX);

    expect(snapshot.rows).toHaveLength(1);
    const row = snapshot.rows[0] as ProductRow;
    expect(row.retailer).toBe('vijay_sales');
    expect(row.title).toBeNull();
    expect(row.price).toBeNull();
    expect(row.listPrice).toBeNull();
    expect(row.inStock).toBeNull();
  });

  it('maps an unrecognised status to unknown and keeps going', () => {
    const snapshot = parseSnapshotEnvelope(UNRECOGNISED_STATUS, CTX);
    expect(snapshot.status).toBe('unknown');
    expect(snapshot.rows).toEqual([]);
  });

  it('leaves the bare [] ambiguity unresolved: no rows, and no invented status', () => {
    // `[]` means *no rows* or *expired* and the payload cannot say which, so we do not pick.
    const snapshot = parseSnapshotEnvelope([], CTX);
    expect(snapshot.rows).toEqual([]);
    expect(snapshot.status).toBe('unknown');

    // Given an out-of-band status, we use it — but we still never guess one ourselves.
    const informed = parseSnapshotEnvelope([], { ...CTX, platformStatus: 'ready' });
    expect(informed.status).toBe('ready');
  });

  it('reads the running poll bodies the CLI documents', () => {
    expect(parseSnapshotEnvelope({ pending: true }, CTX).status).toBe('running');
    expect(parseSnapshotEnvelope({ status: 'building' }, CTX).status).toBe('running');
  });

  it('derives a sku from the URL when the template does not echo ours back', () => {
    const snapshot = parseSnapshotEnvelope([{ url: CROMA_URL, price: '₹1,000' }], CTX);
    expect((snapshot.rows[0] as ProductRow).sku).toBe('croma:302145');
  });

  it('rejects a malformed envelope, naming what was missing', () => {
    expect(() => parseSnapshotEnvelope('not json at all', CTX)).toThrow(EnvelopeParseError);
    expect(() => parseSnapshotEnvelope(null, CTX)).toThrow(/expected an array of rows or an envelope object/);
    expect(() => parseSnapshotEnvelope([{ title: 'no url here' }], CTX)).toThrow(/rows\[0\]\.url/);
    expect(() => parseSnapshotEnvelope([42], CTX)).toThrow(/rows\[0\]/);
    expect(() => parseSnapshotEnvelope(HEALTHY_RUN, { ...CTX, collectorId: '' })).toThrow(/ctx\.collectorId/);
  });
});

/* ----------------------------------------------------------- classifyFailure -- */

describe('classifyFailure (one-hour spike)', () => {
  const snapshotWith = (rows: ProductRow[], errorCode: string | null): Snapshot => ({
    snapshotId: 's', collectorId: 'c', capturedAt: CTX.capturedAt, status: 'ready', rows,
    job: { pageLoads: null, errorCode, errorMessage: null },
  });

  const emptiedRow: ProductRow = {
    sku: 'x', retailer: 'croma', url: CROMA_URL,
    title: null, price: null, listPrice: null, currency: null, inStock: null,
  };

  it('calls the frozen-worker error a rebuild', () => {
    expect(classifyFailure(snapshotWith([], 'not_supported_in_code_worker'))).toBe('rebuild');
  });

  it('calls emptied fields on surviving rows a heal', () => {
    expect(classifyFailure(snapshotWith([emptiedRow], null))).toBe('heal');
  });

  it('says unknown for everything else, including a perfectly healthy snapshot', () => {
    expect(classifyFailure(snapshotWith([{ ...emptiedRow, price: 84990 }], null))).toBe('unknown');
    expect(classifyFailure(snapshotWith([], null))).toBe('unknown');
    expect(classifyFailure(snapshotWith([], 'zone_blocked'))).toBe('unknown');
  });
});

/* ---------------------------------------------------------------- the wrapper -- */

const FROZEN = new Date('2026-08-18T02:14:00.000Z');
const frozenClock: Clock = () => FROZEN;
const STAMP = '2026-08-18T02-14-00-000Z';

const tempDirs: string[] = [];

async function makeRunsDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'scrapeverse-runs-'));
  tempDirs.push(dir);
  return path.join(dir, 'runs');
}

/** Records argv and replies with canned stdout. Nothing is ever spawned. */
function fakeRunner(stdout: string, code = 0): { runner: CommandRunner; calls: string[][] } {
  const calls: string[][] = [];
  const runner: CommandRunner = async (argv): Promise<CommandResult> => {
    calls.push([...argv]);
    return { stdout, stderr: code === 0 ? '' : 'boom', code };
  };
  return { runner, calls };
}

afterEach(() => {
  tempDirs.length = 0;
});

describe('BrightDataCli', () => {
  it('spawns the pinned package and nothing else', async () => {
    const runsDir = await makeRunsDir();
    const { runner, calls } = fakeRunner(JSON.stringify({ balance: 41.2, pending_balance: 0 }));
    const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

    await cli.budget();

    // `budget` takes no -o flag, so no output path is passed.
    expect(calls[0]).toEqual(['npx', '-p', PINNED_CLI_PACKAGE, 'bdata', 'budget', '--json']);
  });

  it('writes the raw envelope to runsDir under a deterministic name', async () => {
    const runsDir = await makeRunsDir();
    const payload = JSON.stringify({ balance: 41.2, pending_balance: 1.5 });
    const { runner } = fakeRunner(payload);
    const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

    const result = await cli.budget();

    expect(result.value).toEqual({ balanceUsd: 41.2, pendingUsd: 1.5 });
    expect(result.envelopePath).toBe(path.join(runsDir, `budget-${STAMP}.json`));
    expect(await readFile(result.envelopePath, 'utf8')).toBe(payload);
    expect(await readdir(runsDir)).toEqual([`budget-${STAMP}.json`]);
  });

  it('passes -o to every subcommand that supports it', async () => {
    const runsDir = await makeRunsDir();
    const { runner, calls } = fakeRunner(JSON.stringify([]));
    const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

    await cli.scraperRun({ collectorId: 'c_1', url: CROMA_URL, timeoutSeconds: 1200 });

    expect(calls[0]).toEqual([
      'npx', '-p', PINNED_CLI_PACKAGE, 'bdata',
      'scraper', 'run', 'c_1', CROMA_URL, '--timeout', '1200', '--json',
      '-o', path.join(runsDir, `scraper-run-${STAMP}.json`),
    ]);
  });

  it('batches multiple URLs through --urls', async () => {
    const runsDir = await makeRunsDir();
    const { runner, calls } = fakeRunner(JSON.stringify([]));
    const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

    await cli.scraperRun({ collectorId: 'c_1', urls: [CROMA_URL, VIJAY_URL] });

    expect(calls[0]).toContain('--urls');
    expect(calls[0]?.[calls[0].indexOf('--urls') + 1]).toBe(`${CROMA_URL},${VIJAY_URL}`);
  });

  it('parses a run into a Snapshot and names it after its envelope', async () => {
    const runsDir = await makeRunsDir();
    const { runner } = fakeRunner(JSON.stringify(HEALTHY_RUN));
    const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

    const { value } = await cli.scraperRun({ collectorId: 'c_1', url: CROMA_URL });

    expect(value.snapshotId).toBe(`scraper-run-${STAMP}`);
    expect(value.collectorId).toBe('c_1');
    expect(value.capturedAt).toBe(FROZEN.toISOString());
    expect(value.rows).toHaveLength(2);
  });

  describe('run status derivation — the naive baseline must be able to fire', () => {
    it('records exit 0 with rows as ready', async () => {
      const runsDir = await makeRunsDir();
      const { runner } = fakeRunner(JSON.stringify(HEALTHY_RUN));
      const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

      const { value } = await cli.scraperRun({ collectorId: 'c_1', url: CROMA_URL });

      expect(value.status).toBe('ready');
      expect(value.rows).toHaveLength(2);
      expect(value.job.errorCode).toBeNull();
    });

    it('records exit 0 with an empty array as ready with zero rows — the thesis', async () => {
      // This is the headline case, and it is only real because the status is honest:
      // the CLI succeeded, the platform reported nothing wrong, and the rows are gone.
      // A status-polling watcher looking at this snapshot sees `ready` and stays silent.
      const runsDir = await makeRunsDir();
      const { runner } = fakeRunner('[]');
      const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

      const { value } = await cli.scraperRun({ collectorId: 'c_1', url: CROMA_URL });

      expect(value.status).toBe('ready');
      expect(value.rows).toEqual([]);
      expect(value.job.errorCode).toBeNull();
      expect(isReadyButEmpty(value)).toBe(true);
    });

    it('records a non-zero exit as failed, with the error carried through', async () => {
      const runsDir = await makeRunsDir();
      const { runner } = fakeRunner('Failed to trigger scraper (collector c_1): HTTP 401', 1);
      const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

      const { value } = await cli.scraperRun({ collectorId: 'c_1', url: CROMA_URL });

      expect(value.status).toBe('failed');
      expect(value.rows).toEqual([]);
      expect(value.job.errorCode).toBe('cli_exit_1');
      expect(value.job.errorMessage).toBe('boom');
    });

    it('lifts a code-worker failure off stderr into a rebuild verdict', async () => {
      const runsDir = await makeRunsDir();
      const runner: CommandRunner = async () => ({
        stdout: '',
        stderr: 'Error: page.click is not_supported_in_code_worker',
        code: 1,
      });
      const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

      const { value } = await cli.scraperRun({ collectorId: 'c_1', url: CROMA_URL });

      expect(value.status).toBe('failed');
      expect(value.job.errorCode).toBe('not_supported_in_code_worker');
      expect(classifyFailure(value)).toBe('rebuild');
    });

    it('never stores a run we watched as unknown, whatever the payload says', async () => {
      const runsDir = await makeRunsDir();
      const { runner } = fakeRunner(JSON.stringify({ status: 'quiescing', data: [] }));
      const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

      const { value } = await cli.scraperRun({ collectorId: 'c_1', url: CROMA_URL });

      expect(value.status).toBe('ready');
    });

    it('keeps a failure the payload reported, even when the CLI exits 0', async () => {
      const runsDir = await makeRunsDir();
      const { runner } = fakeRunner(JSON.stringify(FAILED_RUN));
      const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

      const { value } = await cli.scraperRun({ collectorId: 'c_1', url: CROMA_URL });

      expect(value.status).toBe('failed');
      expect(value.job.errorCode).toBe('zone_blocked');
    });
  });

  it('reads back the file the CLI wrote, so archive and parse cannot diverge', async () => {
    const runsDir = await makeRunsDir();
    const onDisk = JSON.stringify(READY_BUT_EMPTY);
    // The real CLI writes the file itself and prints a human table to stdout.
    const runner: CommandRunner = async (argv) => {
      const outIndex = argv.indexOf('-o');
      const { writeFile, mkdir } = await import('node:fs/promises');
      const target = argv[outIndex + 1] as string;
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, onDisk, 'utf8');
      return { stdout: 'a pretty table nobody can parse', stderr: '', code: 0 };
    };
    const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

    const { value, raw } = await cli.scraperRun({ collectorId: 'c_1', url: CROMA_URL });

    expect(raw).toEqual(READY_BUT_EMPTY);
    expect(isReadyButEmpty(value)).toBe(true);
  });

  it('builds the create argv and parses the v0.3 envelope', async () => {
    const runsDir = await makeRunsDir();
    const envelope = {
      collector_id: 'c_mp7x8a9b2c0d1e2f',
      name: 'morning-price-line',
      status: 'done',
      completed_steps: ['planner', 'codegen'],
      view_url: 'https://brightdata.com/cp/scrapers/c_mp7x8a9b2c0d1e2f',
      created_at: '2026-08-18T07:28:30Z',
    };
    const { runner, calls } = fakeRunner(JSON.stringify(envelope));
    const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

    const { value } = await cli.scraperCreate({
      url: CROMA_URL,
      description: 'one row per input URL: title, price, currency, availability',
      name: 'morning-price-line',
      timeoutSeconds: 1200,
    });

    expect(calls[0]?.slice(4)).toEqual([
      'scraper', 'create', CROMA_URL,
      'one row per input URL: title, price, currency, availability',
      '--json', '--name', 'morning-price-line', '--timeout', '1200',
      '-o', path.join(runsDir, `scraper-create-${STAMP}.json`),
    ]);
    expect(value.collectorId).toBe('c_mp7x8a9b2c0d1e2f');
    expect(value.status).toBe('done');
    expect(value.completedSteps).toEqual(['planner', 'codegen']);
    expect(value.error).toBeNull();
  });

  it('keeps the collector id off a failed create envelope', async () => {
    const runsDir = await makeRunsDir();
    const envelope = {
      collector_id: 'c_half_built',
      name: 'x',
      status: 'ai_trigger_failed',
      completed_steps: [],
      view_url: 'https://brightdata.com/cp/scrapers/c_half_built',
      error: 'AI flow returned 429',
    };
    const { runner } = fakeRunner(JSON.stringify(envelope), 1);
    const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

    const { value } = await cli.scraperCreate({ url: CROMA_URL, description: 'anything' });

    expect(value.collectorId).toBe('c_half_built');
    expect(value.error).toBe('AI flow returned 429');
  });

  it('stops at the approval gate by default and surfaces the diff', async () => {
    const runsDir = await makeRunsDir();
    const envelope = {
      collector_id: 'c_1',
      status: 'awaiting_approval',
      completed_steps: ['refactor'],
      prompt: 'Price returns null — the selector moved',
      view_url: 'https://brightdata.com/cp/scrapers/c_1',
      next_step: 'bdata scraper approve c_1 --url ...',
      preview_result: [{ title: 'HP 14s', price: { value: 84990, currency: 'INR' } }],
      diff_summary: 'proposed template has 1 step(s)',
    };
    const { runner, calls } = fakeRunner(JSON.stringify(envelope));
    const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

    const { value } = await cli.scraperHeal({
      collectorId: 'c_1',
      prompt: 'Price returns null — the selector moved',
      url: CROMA_URL,
    });

    expect(calls[0]?.slice(4)).toEqual([
      'scraper', 'heal', 'c_1', 'Price returns null — the selector moved',
      '--json', '--url', CROMA_URL,
      '-o', path.join(runsDir, `scraper-heal-${STAMP}.json`),
    ]);
    expect(calls[0]).not.toContain('--auto-approve');
    expect(value.status).toBe('awaiting_approval');
    expect(value.diffSummary).toBe('proposed template has 1 step(s)');
    expect(value.previewResult).toEqual(envelope.preview_result);
  });

  it('builds the approve argv, including --reject', async () => {
    const runsDir = await makeRunsDir();
    const envelope = { collector_id: 'c_1', status: 'done', completed_steps: [], next_step: 'run it' };
    const { runner, calls } = fakeRunner(JSON.stringify(envelope));
    const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

    await cli.scraperApprove('c_1', { url: CROMA_URL });
    await cli.scraperApprove('c_1', { reject: true });

    expect(calls[0]?.slice(4, 9)).toEqual(['scraper', 'approve', 'c_1', '--json', '--url']);
    expect(calls[1]?.slice(4, 9)).toEqual(['scraper', 'approve', 'c_1', '--json', '--reject']);
  });

  it('fetches a snapshot by id through bdata status', async () => {
    const runsDir = await makeRunsDir();
    const { runner, calls } = fakeRunner(JSON.stringify({ status: 'ready', records: [] }));
    const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

    const { value } = await cli.snapshot('j_abc123', { collectorId: 'c_1' });

    expect(calls[0]?.slice(4, 8)).toEqual(['status', 'j_abc123', '--json', '-o']);
    expect(value.snapshotId).toBe('j_abc123');
    expect(value.collectorId).toBe('c_1');
    expect(isReadyButEmpty(value)).toBe(true);
  });

  it('lists pipeline types so we can prove our targets are not pre-built', async () => {
    const runsDir = await makeRunsDir();
    const { runner, calls } = fakeRunner(JSON.stringify([{ type: 'amazon_product' }, 'linkedin_person_profile']));
    const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

    const { value } = await cli.pipelinesList();

    expect(calls[0]?.slice(4, 7)).toEqual(['pipelines', 'list', '--json']);
    expect(value).toEqual(['amazon_product', 'linkedin_person_profile']);
    expect(value).not.toContain('croma_product');
  });

  it('archives the raw output even when the command dies, then throws', async () => {
    const runsDir = await makeRunsDir();
    const { runner } = fakeRunner('Invalid or expired API key', 1);
    const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

    await expect(cli.budget()).rejects.toThrow(CliInvocationError);
    expect(await readFile(path.join(runsDir, `budget-${STAMP}.json`), 'utf8')).toBe(
      'Invalid or expired API key',
    );
  });

  it('rejects arguments the platform would reject, before spending anything', async () => {
    const runsDir = await makeRunsDir();
    const { runner, calls } = fakeRunner('{}');
    const cli = new BrightDataCli({ runner, runsDir, clock: frozenClock });

    await expect(
      cli.scraperCreate({ url: CROMA_URL, description: 'x'.repeat(501) }),
    ).rejects.toThrow(InvalidArgumentError);
    await expect(
      cli.scraperHeal({ collectorId: 'c_1', prompt: 'x'.repeat(1001) }),
    ).rejects.toThrow(InvalidArgumentError);

    expect(calls).toHaveLength(0);
  });
});
