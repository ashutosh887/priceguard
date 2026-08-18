/**
 * Heal-path tests.
 *
 * Every Bright Data call in here goes through an injected `CommandRunner` that returns canned
 * bytes. Nothing spawns a process, nothing touches the network, and nothing in this file can
 * bill a page load — which matters more here than anywhere else in the repo, because the
 * commands under test are the three most expensive ones the platform has.
 *
 * The canned envelopes are shaped from the pinned CLI's own `build_heal_envelope` in
 * `dist/commands/scraper.js`, including the detail that `preview_result` and `diff_summary`
 * appear **only** on an `awaiting_approval` envelope.
 */

import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';

import { BrightDataCli, PINNED_CLI_PACKAGE, type CommandResult, type CommandRunner } from '../src/brightdata/index.js';
import type { Baseline, Clock, ProductRow, Retailer, Snapshot } from '../src/core/types.js';
import { createDriftWatcher } from '../src/watch/index.js';
import {
  alwaysApprove,
  alwaysReject,
  approveIfClean,
  assertSameCollectorId,
  buildHealPrompt,
  CollectorIdChangedError,
  createTerminalApprover,
  diffPreview,
  estimateLoopCost,
  formatCostEstimate,
  HealRefusedError,
  MAX_HEAL_PROMPT_CHARS,
  renderHealResult,
  renderPreviewDiff,
  runHealLoop,
  type Approver,
  type HealLoopResult,
} from '../src/heal/index.js';

const COLLECTOR = 'c_mp7x8a9b2c0d1e2f';
const FROZEN = new Date('2026-08-19T02:14:00.000Z');
const frozenClock: Clock = () => FROZEN;
const STAMP = '2026-08-19T02-14-00-000Z';

/* ------------------------------------------------------------------- fixtures -- */

const HOSTS: Record<Retailer, string> = {
  croma: 'https://www.croma.com/laptop/p/',
  reliance_digital: 'https://www.reliancedigital.in/laptop/p/',
  vijay_sales: 'https://www.vijaysales.com/p/laptop-',
};

const RETAILERS: Retailer[] = ['croma', 'reliance_digital', 'vijay_sales'];

/** 12 URLs: four per retailer, which is the shape of the real board at a twelfth of the size. */
const URLS = RETAILERS.flatMap((retailer) =>
  [1, 2, 3, 4].map((index) => `${HOSTS[retailer]}${retailer}-${index}`),
);

function retailerOf(url: string): Retailer {
  if (url.includes('croma.com')) return 'croma';
  if (url.includes('reliancedigital.in')) return 'reliance_digital';
  return 'vijay_sales';
}

/** A healthy extracted row. */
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

/** The classic selector break: rows still arrive, the fields inside them are empty. */
function brokenRow(url: string, index: number): ProductRow {
  return { ...healthyRow(url, index), title: null, price: null, currency: null };
}

/** The raw payload shape `bdata scraper run -o` writes: a bare array, no envelope. */
function rawRow(url: string, index: number): Record<string, unknown> {
  return {
    sku: `SKU-${index}`,
    url,
    title: `Laptop ${index}`,
    price: `₹84,9${String(90 + index).slice(-2)}`,
    mrp: '₹99,990',
    currency: 'INR',
    availability: 'In stock',
  };
}

function snapshot(id: string, rows: ProductRow[], overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    snapshotId: id,
    collectorId: COLLECTOR,
    capturedAt: '2026-08-19T02:14:00.000Z',
    status: 'ready',
    rows,
    job: { pageLoads: rows.length, errorCode: null, errorMessage: null },
    ...overrides,
  };
}

const HEALTHY = snapshot('s_healthy', URLS.map(healthyRow));
const BROKEN = snapshot('s_broken', URLS.map(brokenRow));
/** The headline case: the platform says `ready` and the rows are gone. */
const EMPTY_READY = snapshot('s_empty', []);

const BASELINE: Baseline = {
  collectorId: COLLECTOR,
  sampleIds: ['s_1', 's_2', 's_3', 's_4'],
  rowCount: { mean: 12, stdDev: 0, min: 12, max: 12 },
  rowCountByRetailer: {
    croma: { mean: 4, stdDev: 0, min: 4, max: 4 },
    reliance_digital: { mean: 4, stdDev: 0, min: 4, max: 4 },
    vijay_sales: { mean: 4, stdDev: 0, min: 4, max: 4 },
  },
  nullRate: { title: 0, price: 0, listPrice: 0.2, currency: 0, inStock: 0 },
  computedAt: '2026-08-19T00:00:00.000Z',
};

const watcher = createDriftWatcher();
const BROKEN_VERDICT = watcher.evaluate(BROKEN, BASELINE);

/* ------------------------------------------------------------- prompt building -- */

describe('buildHealPrompt', () => {
  it('names the fields, the rates, the baseline and one correct row', () => {
    const prompt = buildHealPrompt({
      broken: BROKEN,
      baseline: BASELINE,
      verdict: BROKEN_VERDICT,
      healthy: HEALTHY,
    });

    expect(prompt.text).toContain('price null on 12/12 rows (baseline 0%)');
    expect(prompt.text).toContain('title null on 12/12 rows (baseline 0%)');
    expect(prompt.text).toContain('ROWS: 12 returned, baseline mean 12 over 4 runs');
    // The distinction that tells the model where to look: rows fine, fields empty.
    expect(prompt.text).toContain('Row selection still works');
    expect(prompt.text).toContain('"price":84990');
    expect(prompt.text).toContain('ONE AFFECTED PAGE: https://www.croma.com');
    expect(prompt.text).toContain('not the struck-through MRP');
    expect(prompt.included).toEqual(['instruction', 'fields', 'rows', 'expected', 'url', 'guard']);
    expect(prompt.dropped).toEqual([]);
  });

  it('never exceeds the platform cap, and records what it dropped to stay under it', () => {
    // A pathological input: a 400-char URL and a 300-char title, which together are half the
    // budget on their own.
    const longUrl = `https://www.croma.com/laptop/p/${'x'.repeat(400)}`;
    const broken = snapshot('s_long', [brokenRow(longUrl, 1), ...URLS.map(brokenRow)]);
    const healthy = snapshot('s_long_ok', [
      { ...healthyRow(longUrl, 1), title: 'T'.repeat(300) },
      ...URLS.map(healthyRow),
    ]);

    const prompt = buildHealPrompt({ broken, baseline: BASELINE, healthy, url: longUrl });

    expect(prompt.length).toBeLessThanOrEqual(MAX_HEAL_PROMPT_CHARS);
    expect(prompt.text.length).toBe(prompt.length);
    // The evidence survives; the long URL is what gets sacrificed.
    expect(prompt.included).toContain('fields');
    expect(prompt.dropped).toContain('url');
    // Nothing is ever half-emitted: every included section is present in full.
    expect(prompt.text).toContain('Keep the existing output field names');
  });

  it('shrinks the field list rather than dropping the evidence entirely', () => {
    const prompt = buildHealPrompt({
      broken: BROKEN,
      baseline: BASELINE,
      healthy: HEALTHY,
      // Just enough budget for the instruction plus a single field.
      maxChars: 230,
    });

    expect(prompt.length).toBeLessThanOrEqual(230);
    expect(prompt.included).toEqual(['instruction', 'fields']);
    expect(prompt.fields).toHaveLength(1);
    expect(prompt.text).toContain('+2 more fields');
    // Everything broke at once, so the tie-break decides: the board is a price board.
    expect(prompt.fields[0]?.field).toBe('price');
    expect(prompt.droppedFields).toEqual(['title', 'currency']);
  });

  it('keeps only the instruction when the budget leaves room for nothing else', () => {
    const prompt = buildHealPrompt({ broken: BROKEN, baseline: BASELINE, maxChars: 160 });

    expect(prompt.included).toEqual(['instruction']);
    expect(prompt.dropped).toContain('fields');
    expect(prompt.length).toBeLessThanOrEqual(160);
  });

  it('refuses rather than emitting a prompt the platform would reject', () => {
    expect(() => buildHealPrompt({ broken: BROKEN, baseline: BASELINE, maxChars: 10 })).toThrow(
      HealRefusedError,
    );
  });

  it('never asks the model to fix a semantically optional field', () => {
    // Every listPrice gone: a sale ending, not a break. The watcher ignores it and so must the
    // prompt — asking for a fix here is how a heal makes a working scraper worse.
    const rows = URLS.map((url, index) => ({ ...healthyRow(url, index), listPrice: null }));
    const prompt = buildHealPrompt({ broken: snapshot('s_sale', rows), baseline: BASELINE });

    expect(prompt.text).not.toContain('listPrice null');
    expect(prompt.fields).toEqual([]);
  });

  it('describes a zero-row snapshot as a row-selection failure, not a field failure', () => {
    const prompt = buildHealPrompt({
      broken: EMPTY_READY,
      baseline: BASELINE,
      verdict: watcher.evaluate(EMPTY_READY, BASELINE),
    });

    expect(prompt.text).toContain('ZERO rows on a run the platform reported as successful');
    expect(prompt.text).toContain('ROWS: 0 returned');
    expect(prompt.text).toContain('Nothing was extracted at all.');
    expect(prompt.text).not.toContain('field selectors that moved');
  });

  it('says so plainly when there is no baseline to compare against', () => {
    const prompt = buildHealPrompt({ broken: BROKEN, baseline: null, healthy: HEALTHY });

    expect(prompt.text).toContain('(no baseline)');
    expect(prompt.text).toContain('ROWS: 12 returned.');
  });

  it('names a retailer that returned nothing while the others kept working', () => {
    const rows = URLS.filter((url) => !url.includes('croma.com')).map(brokenRow);
    const prompt = buildHealPrompt({ broken: snapshot('s_dark', rows), baseline: BASELINE });

    expect(prompt.text).toContain('No rows at all from: croma.');
  });

  it('ranks fields by how far they moved from their baseline, not by raw rate', () => {
    // `inStock` is null on 6/12 against a 0% baseline. `title` is null on 8/12 against a 60%
    // baseline — a bigger number, a smaller change, and not the field that broke tonight.
    const rows = URLS.map((url, index) => ({
      ...healthyRow(url, index),
      title: index < 8 ? null : 'Laptop',
      inStock: index < 6 ? null : true,
    }));
    const baseline: Baseline = { ...BASELINE, nullRate: { ...BASELINE.nullRate, title: 0.6 } };

    const prompt = buildHealPrompt({ broken: snapshot('s_rank', rows), baseline });

    expect(prompt.fields.map((entry) => entry.field)).toEqual(['inStock', 'title']);
  });

  it('forwards platform-level trouble the rows cannot express, and nothing else', () => {
    const broken = snapshot('s_err', URLS.map(brokenRow), {
      job: { pageLoads: 12, errorCode: 'zone_blocked', errorMessage: 'blocked' },
    });
    const prompt = buildHealPrompt({
      broken,
      baseline: BASELINE,
      verdict: watcher.evaluate(broken, BASELINE),
    });

    expect(prompt.text).toContain("PLATFORM: job reported errorCode 'zone_blocked'");
    // The row/field reasons are already stated far more densely above; they must not be repeated.
    expect(prompt.text).not.toContain('null on 12/12 rows (baseline 0.0%)');
  });
});

/* ------------------------------------------------------------------------ cost -- */

describe('estimateLoopCost', () => {
  it('counts the loop as a triple bill and keeps the uncertain leg a range', () => {
    const cost = estimateLoopCost({ urlCount: 48, detectRunAlreadySpent: true });

    expect(cost.detectRun).toEqual({ min: 48, max: 48 });
    expect(cost.verifyRun).toEqual({ min: 48, max: 48 });
    // The heal is the one leg nobody has measured, so it is never a single number.
    expect(cost.heal).toEqual({ min: 1, max: 48 });
    expect(cost.total).toEqual({ min: 97, max: 144 });
    expect(cost.remaining).toEqual({ min: 49, max: 96 });
    expect(cost.assumptions.some((line) => line.includes('UNVERIFIED'))).toBe(true);
    expect(cost.assumptions.some((line) => line.includes('rejected heal still bills'))).toBe(true);
  });

  it('prints the number before anything is spent', () => {
    const printed = formatCostEstimate(estimateLoopCost({ urlCount: 12 }));

    expect(printed).toContain('COST PREFLIGHT');
    expect(printed).toContain('TOTAL');
    expect(printed).toContain('25-36');
    expect(printed.split('\n').every((line) => line.length <= 80)).toBe(true);
  });
});

/* ------------------------------------------------------------------------ diff -- */

const HEALTHY_PREVIEW = URLS.map(rawRow);

describe('diffPreview', () => {
  it('measures the preview against the broken capture, field by field', () => {
    const diff = diffPreview(BROKEN, HEALTHY_PREVIEW, {
      collectorId: COLLECTOR,
      capturedAt: FROZEN.toISOString(),
    });

    expect(diff.available).toBe(true);
    expect(diff.verdict).toBe('looks-correct');
    expect(diff.beforeRowCount).toBe(12);
    expect(diff.afterRowCount).toBe(12);
    expect(diff.matchedRows).toBe(12);
    expect(diff.fields.find((f) => f.field === 'price')?.status).toBe('recovered');
    expect(diff.fields.find((f) => f.field === 'inStock')?.status).toBe('unchanged');
    expect(diff.recovered).toBe(3);
    expect(diff.regressed).toBe(0);
  });

  it('catches a preview that fixes one field by breaking another', () => {
    const preview = HEALTHY_PREVIEW.map((row) => ({ ...row, availability: 'who knows' }));
    const diff = diffPreview(BROKEN, preview, { collectorId: COLLECTOR, capturedAt: FROZEN.toISOString() });

    expect(diff.verdict).toBe('mixed');
    expect(diff.regressed).toBe(1);
    expect(diff.fields.find((f) => f.field === 'inStock')?.status).toBe('regressed');
    // The regression is the first thing a reviewer is shown.
    expect(diff.samples[0]?.field).toBe('inStock');
    expect(diff.samples[0]?.after).toBe('null');
  });

  it('sees a value rewritten from one plausible number to another', () => {
    // The heal starts capturing the struck-through MRP instead of the live price. Every null
    // rate is unchanged and the extraction is now wrong.
    const preview = URLS.map(healthyRow).map((row) => ({
      sku: row.sku,
      url: row.url,
      title: row.title,
      price: row.listPrice,
      mrp: row.listPrice,
      currency: row.currency,
      availability: 'In stock',
    }));
    const diff = diffPreview(HEALTHY, preview, {
      collectorId: COLLECTOR,
      capturedAt: FROZEN.toISOString(),
    });

    const price = diff.fields.find((f) => f.field === 'price');
    expect(price?.status).toBe('unchanged');
    expect(price?.rewrittenRows).toBe(12);
    expect(diff.samples[0]?.field).toBe('price');
    expect(diff.samples[0]?.before).toBe('84990');
    expect(diff.samples[0]?.after).toBe('99990');
  });

  it('scores a preview that restores rows to an empty ready snapshot as a recovery', () => {
    const diff = diffPreview(EMPTY_READY, HEALTHY_PREVIEW, {
      collectorId: COLLECTOR,
      capturedAt: FROZEN.toISOString(),
    });

    expect(diff.verdict).toBe('looks-correct');
    expect(diff.beforeRowCount).toBe(0);
    expect(diff.afterRowCount).toBe(12);
    // No rows means no values: every field counts as recovered, not as "unchanged at 0%".
    expect(diff.fields.every((delta) => delta.status === 'recovered')).toBe(true);
  });

  it('treats a missing preview as a finding, not a crash', () => {
    const diff = diffPreview(BROKEN, undefined, {
      collectorId: COLLECTOR,
      capturedAt: FROZEN.toISOString(),
    });

    expect(diff.available).toBe(false);
    expect(diff.verdict).toBe('unreadable');
    expect(diff.reason).toContain('no preview_result');
  });

  it('treats a preview our own parser cannot read as a reason to reject', () => {
    // A row from a host the board has no column for: approving this would silently corrupt it.
    const diff = diffPreview(BROKEN, [{ url: 'https://example.com/p/1', price: '10' }], {
      collectorId: COLLECTOR,
      capturedAt: FROZEN.toISOString(),
    });

    expect(diff.available).toBe(false);
    expect(diff.reason).toContain('did not parse as rows');
  });
});

/* ---------------------------------------------------------------------- render -- */

describe('renderPreviewDiff', () => {
  const diff = diffPreview(BROKEN, HEALTHY_PREVIEW, {
    collectorId: COLLECTOR,
    capturedAt: FROZEN.toISOString(),
  });

  it('answers the reviewer question in the first three lines', () => {
    const out = renderPreviewDiff(diff, {
      collectorId: COLLECTOR,
      viewUrl: `https://brightdata.com/cp/scrapers/${COLLECTOR}`,
      diffSummary: 'proposed template has 7 step(s) — review at view_url',
    });
    const lines = out.split('\n');

    expect(lines[0]).toContain(COLLECTOR);
    expect(lines[1]).toContain('UNCHANGED');
    expect(out).toContain('LOOKS CORRECT - 3 recovered, 0 regressed');
    expect(out).toContain('rows            12 -> 12');
    expect(out).toContain('RECOVERED');
    expect(out).toContain('WHAT THE HEAL REWROTE');
    expect(out).toContain('croma.com/laptop/p/croma-1');
    expect(out).toContain('proposed template has 7 step(s)');
  });

  it('stays inside a terminal, including the longest headline it can print', () => {
    const mixed = diffPreview(BROKEN, HEALTHY_PREVIEW.map((row) => ({ ...row, availability: '???' })), {
      collectorId: COLLECTOR,
      capturedAt: FROZEN.toISOString(),
    });

    for (const rendered of [
      renderPreviewDiff(diff, { collectorId: COLLECTOR }),
      renderPreviewDiff(mixed, { collectorId: COLLECTOR }),
    ]) {
      expect(rendered.split('\n').every((line) => line.length <= 80)).toBe(true);
      // Plain ASCII: a recording must not depend on the viewer's font.
      expect(/^[\x20-\x7e\n]*$/.test(rendered)).toBe(true);
    }
  });

  it('prints a shared URL once instead of above every changed field', () => {
    const out = renderPreviewDiff(diff, { collectorId: COLLECTOR });
    const firstUrl = 'croma.com/laptop/p/croma-1';

    expect(out.split('\n').filter((line) => line.trim() === firstUrl)).toHaveLength(1);
    expect(out).toContain('title     null -> "Laptop 0"');
    expect(out).toContain('price     null -> 84990');
  });

  it('makes an unreviewable preview impossible to mistake for an approval', () => {
    const missing = diffPreview(BROKEN, null, { collectorId: COLLECTOR, capturedAt: FROZEN.toISOString() });
    const out = renderPreviewDiff(missing, { collectorId: COLLECTOR, viewUrl: 'https://x.test' });

    expect(out).toContain('NO REVIEWABLE PREVIEW');
    expect(out).toContain('Nothing has been approved and nothing has changed.');
    expect(out).toContain('https://x.test');
  });
});

/* ------------------------------------------------------------------------ gate -- */

describe('the approval gate', () => {
  const review = {
    collectorId: COLLECTOR,
    round: 1,
    prompt: 'p',
    envelope: healEnvelope('awaiting_approval'),
    diff: diffPreview(BROKEN, HEALTHY_PREVIEW, { collectorId: COLLECTOR, capturedAt: FROZEN.toISOString() }),
    rendered: 'RENDERED DIFF',
  };

  it('approves a clean preview and refuses a mixed one, unattended', async () => {
    await expect(approveIfClean(review)).resolves.toMatchObject({ approve: true });

    const mixed = {
      ...review,
      diff: diffPreview(BROKEN, HEALTHY_PREVIEW.map((row) => ({ ...row, availability: '???' })), {
        collectorId: COLLECTOR,
        capturedAt: FROZEN.toISOString(),
      }),
    };
    await expect(approveIfClean(mixed)).resolves.toMatchObject({ approve: false });
  });

  it('takes an explicit yes at a terminal, and defaults to no for anything else', async () => {
    await expect(terminalAnswer('y\n', review)).resolves.toMatchObject({ approve: true });
    await expect(terminalAnswer('yes\n', review)).resolves.toMatchObject({ approve: true });
    await expect(terminalAnswer('\n', review)).resolves.toMatchObject({ approve: false });
    await expect(terminalAnswer('maybe\n', review)).resolves.toMatchObject({ approve: false });
    // EOF with nothing typed: nobody said yes.
    await expect(terminalAnswer('', review)).resolves.toMatchObject({ approve: false });
  });

  it('prints the diff where the operator will see it', async () => {
    const written: string[] = [];
    const approver = createTerminalApprover({
      input: Readable.from(['y\n']),
      output: collectingStream(written),
    });
    await approver(review);

    expect(written.join('')).toContain('RENDERED DIFF');
    expect(written.join('')).toContain('Approve this heal');
  });
});

async function terminalAnswer(typed: string, review: Parameters<Approver>[0]): ReturnType<Approver> {
  const approver = createTerminalApprover({
    input: Readable.from(typed === '' ? [] : [typed]),
    output: collectingStream([]),
  });
  return approver(review);
}

function collectingStream(sink: string[]): Writable {
  return new Writable({
    write(chunk, _encoding, callback): void {
      sink.push(String(chunk));
      callback();
    },
  });
}

/* ------------------------------------------------------------------------ loop -- */

function healEnvelope(status: string, extra: Record<string, unknown> = {}): never | any {
  return {
    collectorId: COLLECTOR,
    status,
    completedSteps: ['analyze', 'refactor'],
    prompt: 'p',
    viewUrl: `https://brightdata.com/cp/scrapers/${COLLECTOR}`,
    nextStep: `bdata scraper approve ${COLLECTOR}`,
    previewResult: HEALTHY_PREVIEW,
    diffSummary: 'proposed template has 7 step(s)',
    ...extra,
  };
}

/** The bytes the CLI writes for a heal parked at the gate. */
function awaitingEnvelope(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    collector_id: COLLECTOR,
    status: 'awaiting_approval',
    completed_steps: ['analyze', 'propose'],
    prompt: 'the generated prompt',
    view_url: `https://brightdata.com/cp/scrapers/${COLLECTOR}`,
    next_step: `bdata scraper approve ${COLLECTOR}`,
    preview_result: HEALTHY_PREVIEW,
    diff_summary: 'proposed template has 7 step(s) — review at view_url',
    ...overrides,
  });
}

/**
 * A terminal envelope. Note the absence of `preview_result`: the CLI attaches one only at the
 * approval gate, which is why `--auto-approve` can never show a diff.
 */
function terminalEnvelope(status: string, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    collector_id: COLLECTOR,
    status,
    completed_steps: ['analyze', 'propose', 'apply'],
    prompt: 'the generated prompt',
    view_url: `https://brightdata.com/cp/scrapers/${COLLECTOR}`,
    next_step: `bdata scraper run ${COLLECTOR} ${URLS[0]}`,
    ...overrides,
  });
}

const HEALTHY_RUN = JSON.stringify(HEALTHY_PREVIEW);

interface Scripted {
  runner: CommandRunner;
  calls: string[][];
}

/** Replies with the queued bodies, in order, recording every argv. Nothing is spawned. */
function scriptedRunner(responses: Array<string | { stdout: string; code: number }>): Scripted {
  const calls: string[][] = [];
  const queue = [...responses];
  const runner: CommandRunner = async (argv): Promise<CommandResult> => {
    calls.push([...argv]);
    const next = queue.shift();
    if (next === undefined) throw new Error(`unscripted invocation: ${argv.join(' ')}`);
    if (typeof next === 'string') return { stdout: next, stderr: '', code: 0 };
    return { stdout: next.stdout, stderr: 'boom', code: next.code };
  };
  return { runner, calls };
}

async function makeCli(
  responses: Array<string | { stdout: string; code: number }>,
  clock: Clock = frozenClock,
): Promise<{ cli: BrightDataCli; calls: string[][]; runsDir: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'mpl-heal-'));
  const runsDir = path.join(dir, 'runs');
  const { runner, calls } = scriptedRunner(responses);
  return { cli: new BrightDataCli({ runner, runsDir, clock }), calls, runsDir };
}

/**
 * A clock that moves a minute per read.
 *
 * Needed only where one subcommand is invoked twice in a single loop: envelope filenames are
 * `<command>-<ISO timestamp>`, so two `scraper approve` calls sharing a millisecond would share a
 * filename, and the adapter reads the archived file back rather than the fresh stdout. Real
 * approval rounds are minutes apart; a frozen test clock is what makes them collide.
 */
function steppingClock(): Clock {
  let tick = 0;
  return () => new Date(FROZEN.getTime() + tick++ * 60_000);
}

function baseOptions(cli: BrightDataCli): Parameters<typeof runHealLoop>[0] {
  return {
    cli,
    collectorId: COLLECTOR,
    broken: BROKEN,
    baseline: BASELINE,
    verdict: BROKEN_VERDICT,
    urls: URLS,
    healthy: HEALTHY,
    watcher,
    clock: frozenClock,
  };
}

describe('runHealLoop — the attended path', () => {
  it('heals, reviews, approves and verifies, keeping the collector id throughout', async () => {
    const { cli, calls, runsDir } = await makeCli([
      awaitingEnvelope(),
      terminalEnvelope('done'),
      HEALTHY_RUN,
    ]);
    const seen: string[] = [];

    const result = await runHealLoop({
      ...baseOptions(cli),
      approver: async (review) => {
        seen.push(review.rendered);
        return { approve: true, reason: 'the price selector is back and nothing regressed' };
      },
    });

    expect(result.outcome).toBe('healed');
    expect(result.mutation).toBe('applied');
    expect(result.collectorId).toBe(COLLECTOR);
    expect(result.verify?.verdict.fired).toBe(false);
    expect(result.verify?.before.fired).toBe(true);
    // Re-scored against the very same baseline object that produced the original verdict.
    expect(result.verify?.baseline).toBe(BASELINE);
    expect(result.diff?.verdict).toBe('looks-correct');
    expect(seen[0]).toContain('HEAL PREVIEW');

    // Exactly three billed commands, in order, with the flags verified against the pinned CLI.
    expect(calls).toHaveLength(3);
    expect(calls[0]?.slice(0, 6)).toEqual(['npx', '-p', PINNED_CLI_PACKAGE, 'bdata', 'scraper', 'heal']);
    expect(calls[0]?.[6]).toBe(COLLECTOR);
    expect(calls[0]).toContain('--json');
    expect(calls[0]).not.toContain('--auto-approve');
    expect(calls[1]).toEqual([
      'npx', '-p', PINNED_CLI_PACKAGE, 'bdata', 'scraper', 'approve', COLLECTOR,
      '--json', '--auto-save',
      '-o', path.join(runsDir, `scraper-approve-${STAMP}.json`),
    ]);
    expect(calls[2]?.slice(4, 8)).toEqual(['scraper', 'run', COLLECTOR, '--urls']);

    // Every command left its raw envelope behind, per the working agreement.
    expect(result.envelopePaths).toHaveLength(3);
    expect((await readdir(runsDir)).sort()).toEqual([
      `scraper-approve-${STAMP}.json`,
      `scraper-heal-${STAMP}.json`,
      `scraper-run-${STAMP}.json`,
    ]);
  });

  it('sends a prompt built from the drift evidence, inside the 1000-char cap', async () => {
    const { cli, calls } = await makeCli([awaitingEnvelope(), terminalEnvelope('done'), HEALTHY_RUN]);

    const result = await runHealLoop({ ...baseOptions(cli), approver: alwaysApprove });
    const sentPrompt = calls[0]?.[7] ?? '';

    expect(sentPrompt).toBe(result.prompt.text);
    expect(sentPrompt.length).toBeLessThanOrEqual(1000);
    expect(sentPrompt).toContain('price null on 12/12 rows');
  });

  it('reports the collector as untouched when the reviewer says no', async () => {
    const { cli, calls } = await makeCli([awaitingEnvelope(), terminalEnvelope('rejected')]);

    const result = await runHealLoop({ ...baseOptions(cli), approver: alwaysReject });

    expect(result.outcome).toBe('rejected');
    expect(result.mutation).toBe('none');
    expect(result.verify).toBeNull();
    expect(calls[1]).toContain('--reject');
    expect(calls[1]).not.toContain('--auto-save');
    // No verify run: rejecting costs the heal, and there is nothing new to measure.
    expect(calls).toHaveLength(2);
    expect(joined(result)).toContain('NOTHING WAS MUTATED');
  });

  it('walks a second approval gate rather than reporting a parked heal as finished', async () => {
    const { cli, calls } = await makeCli(
      [
        awaitingEnvelope(),
        awaitingEnvelope({ completed_steps: ['analyze', 'propose', 'second-pass'] }),
        terminalEnvelope('done'),
        HEALTHY_RUN,
      ],
      steppingClock(),
    );
    const rounds: number[] = [];

    const result = await runHealLoop({
      ...baseOptions(cli),
      approver: async (review) => {
        rounds.push(review.round);
        return { approve: true, reason: 'ok' };
      },
    });

    expect(rounds).toEqual([1, 2]);
    expect(result.outcome).toBe('healed');
    expect(calls).toHaveLength(4);
  });

  it('stops instead of looping when the platform keeps re-parking the heal', async () => {
    const { cli } = await makeCli(
      [awaitingEnvelope(), awaitingEnvelope(), awaitingEnvelope()],
      steppingClock(),
    );

    const result = await runHealLoop({
      ...baseOptions(cli),
      approver: alwaysApprove,
      maxApprovalRounds: 2,
    });

    expect(result.outcome).toBe('failed');
    // We approved twice; we cannot claim nothing changed.
    expect(result.mutation).toBe('unknown');
    expect(joined(result)).toContain('MUTATION UNKNOWN');
  });

  it('says the board is still wrong when the verify run still fires', async () => {
    const stillBroken = JSON.stringify(
      URLS.map((url, index) => ({ ...rawRow(url, index), price: '', title: null, currency: '' })),
    );
    const { cli } = await makeCli([awaitingEnvelope(), terminalEnvelope('done'), stillBroken]);

    const result = await runHealLoop({ ...baseOptions(cli), approver: alwaysApprove });

    expect(result.outcome).toBe('not-fixed');
    expect(result.mutation).toBe('applied');
    expect(result.verify?.verdict.fired).toBe(true);
    expect(joined(result)).toContain('The board is NOT correct yet');
  });
});

describe('runHealLoop — the --auto-approve path', () => {
  it('skips the gate, and states plainly that it gave up the diff to do so', async () => {
    const { cli, calls } = await makeCli([terminalEnvelope('done'), HEALTHY_RUN]);

    const result = await runHealLoop({ ...baseOptions(cli), autoApprove: true });

    expect(result.outcome).toBe('healed');
    expect(result.mutation).toBe('applied');
    expect(calls[0]).toContain('--auto-approve');
    expect(calls[0]).toContain('--auto-save');
    // No separate approve command: --auto-approve polls through the gate itself.
    expect(calls).toHaveLength(2);
    expect(result.diff).toBeNull();
    expect(joined(result)).toContain('preview_result only to an awaiting_approval envelope');
  });
});

describe('runHealLoop — failures are non-destructive', () => {
  it('leaves the scraper working when the heal never starts', async () => {
    const { cli, calls } = await makeCli([
      terminalEnvelope('heal_trigger_failed', {
        error: 'HTTP 429: cannot run more than 3 jobs in parallel',
      }),
    ]);

    const result = await runHealLoop({ ...baseOptions(cli), approver: alwaysApprove });

    expect(result.outcome).toBe('failed');
    expect(result.mutation).toBe('none');
    expect(calls).toHaveLength(1);
    expect(joined(result)).toContain('NOTHING WAS MUTATED');
    expect(joined(result)).toContain('still works exactly as it did before');
  });

  it('leaves the scraper working when the heal times out at the poll', async () => {
    const { cli } = await makeCli([
      terminalEnvelope('poll_failed', { error: 'Timeout after 600 seconds' }),
    ]);

    const result = await runHealLoop({ ...baseOptions(cli), approver: alwaysApprove });

    expect(result.outcome).toBe('failed');
    expect(result.mutation).toBe('none');
  });

  it('refuses to claim "unchanged" after an auto-approve resume has been accepted', async () => {
    const { cli } = await makeCli([
      terminalEnvelope('resume_failed', { error: 'Timeout after 600 seconds' }),
    ]);

    const result = await runHealLoop({ ...baseOptions(cli), autoApprove: true });

    expect(result.mutation).toBe('unknown');
    expect(joined(result)).toContain('MUTATION UNKNOWN');
  });

  it('survives a CLI that dies without leaving a parseable envelope', async () => {
    const { cli } = await makeCli([{ stdout: 'Invalid or expired API key', code: 1 }]);

    const result = await runHealLoop({ ...baseOptions(cli), approver: alwaysApprove });

    expect(result.outcome).toBe('failed');
    expect(result.mutation).toBe('none');
    expect(joined(result)).toContain('The heal command failed');
  });

  it('does not pretend the board is fixed — or broken — when the verify run itself fails', async () => {
    const { cli } = await makeCli([
      awaitingEnvelope(),
      terminalEnvelope('done'),
      { stdout: 'Failed to trigger scraper: HTTP 502', code: 1 },
    ]);

    const result = await runHealLoop({ ...baseOptions(cli), approver: alwaysApprove });

    // Not `not-fixed`: a run that never completed is no evidence either way about the board.
    expect(result.outcome).toBe('failed');
    expect(result.mutation).toBe('applied');
    expect(joined(result)).toContain('UNPROVEN');
  });
});

describe('runHealLoop — the collector id never changes', () => {
  it('stops the loop dead if the heal comes back on a different collector', async () => {
    const { cli } = await makeCli([awaitingEnvelope({ collector_id: 'c_somethingelse' })]);

    await expect(runHealLoop({ ...baseOptions(cli), approver: alwaysApprove })).rejects.toThrow(
      CollectorIdChangedError,
    );
  });

  it('stops the loop dead if the approval comes back on a different collector', async () => {
    const { cli } = await makeCli([
      awaitingEnvelope(),
      terminalEnvelope('done', { collector_id: 'c_somethingelse' }),
    ]);

    await expect(runHealLoop({ ...baseOptions(cli), approver: alwaysApprove })).rejects.toThrow(
      CollectorIdChangedError,
    );
  });

  it('names the stage that broke the invariant', () => {
    expect(() => assertSameCollectorId('verify', 'c_a', 'c_b')).toThrow(/verify/);
    expect(() => assertSameCollectorId('verify', 'c_a', 'c_a')).not.toThrow();
  });
});

describe('runHealLoop — what it refuses to spend money on', () => {
  it('costs nothing to find out the caller got it wrong', async () => {
    const { cli, calls } = await makeCli([]);
    const base = baseOptions(cli);

    // No reviewer on the attended path.
    await expect(runHealLoop({ ...base })).rejects.toThrow(HealRefusedError);
    // The watcher never fired: there is nothing to heal.
    await expect(
      runHealLoop({ ...base, approver: alwaysApprove, verdict: watcher.evaluate(HEALTHY, BASELINE) }),
    ).rejects.toThrow(/did not fire/);
    // Nothing to verify against afterwards.
    await expect(runHealLoop({ ...base, approver: alwaysApprove, urls: [] })).rejects.toThrow(
      /no URLs to verify/,
    );
    // Evidence from another collector.
    await expect(
      runHealLoop({
        ...base,
        approver: alwaysApprove,
        broken: { ...BROKEN, collectorId: 'c_other' },
      }),
    ).rejects.toThrow(/another collector/);
    // Over the caller's page-load ceiling.
    await expect(
      runHealLoop({ ...base, approver: alwaysApprove, maxPageLoads: 10 }),
    ).rejects.toThrow(/ceiling/);

    expect(calls).toHaveLength(0);
  });

  it('refuses a rebuild rather than billing three times for a fix that cannot land', async () => {
    const { cli, calls } = await makeCli([]);
    const broken = snapshot('s_worker', URLS.map(brokenRow), {
      status: 'failed',
      job: {
        pageLoads: 0,
        errorCode: 'not_supported_in_code_worker',
        errorMessage: 'page.click is not_supported_in_code_worker',
      },
    });

    await expect(
      runHealLoop({
        ...baseOptions(cli),
        broken,
        verdict: watcher.evaluate(broken, BASELINE),
        approver: alwaysApprove,
      }),
    ).rejects.toThrow(/rebuild, not a heal/);
    expect(calls).toHaveLength(0);
  });

  it('prices the loop without invoking anything when asked to plan', async () => {
    const { cli, calls } = await makeCli([]);
    const printed: string[] = [];

    const result = await runHealLoop({
      ...baseOptions(cli),
      approver: alwaysApprove,
      dryRun: true,
      log: (line) => printed.push(line),
    });

    expect(result.outcome).toBe('planned');
    expect(result.mutation).toBe('none');
    expect(calls).toHaveLength(0);
    expect(result.cost.total).toEqual({ min: 25, max: 36 });
    expect(printed.join('\n')).toContain('COST PREFLIGHT');
    expect(joined(result)).toContain('No page loads were billed');
  });
});

describe('renderHealResult', () => {
  it('closes on the two facts that matter: what changed, and whether it worked', async () => {
    const { cli } = await makeCli([awaitingEnvelope(), terminalEnvelope('done'), HEALTHY_RUN]);
    const result = await runHealLoop({ ...baseOptions(cli), approver: alwaysApprove });

    const out = renderHealResult(result);

    expect(out).toContain('HEAL LOOP - HEALED');
    expect(out).toContain(`collector      ${COLLECTOR} (unchanged, asserted at every stage)`);
    expect(out).toContain('CHANGED - the approved template was saved');
    expect(out).toContain('VERIFY - same collector, same baseline, re-scored');
    expect(out).toContain('before  row-drift      FIRED');
    expect(out).toContain('after   row-drift      clean');
    expect(out).toContain('ENVELOPES');
  });
});

function joined(result: HealLoopResult): string {
  return result.messages.join('\n');
}
