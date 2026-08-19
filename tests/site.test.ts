/**
 * The static site: the shell, the four page renderers, and the two claims a page must not be
 * able to soften.
 *
 * Two of these tests are about honesty rather than markup. The synthetic-corpus banner is
 * rendered from `report.corpus`, so a test asserts it appears whenever the corpus is not real —
 * the failure mode being guarded is a page that quietly stops saying its headline number was
 * invented. And the heal page joins its two captures on the product URL, not on position, which
 * is asserted with the rows deliberately shuffled: joining by index would show a 100× repair on
 * rows that are not the same product.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { projectBoard, renderBoard } from '../src/board/index.js';
import { renderBoardGrid } from '../src/board/render.js';
import type { ProductRow, Retailer, Snapshot } from '../src/core/types.js';
import { replay } from '../src/replay/index.js';
import type { ReplayReport } from '../src/replay/index.js';
import { computeBaseline } from '../src/store/index.js';
import { createDriftWatcher, statusWatcher } from '../src/watch/index.js';
import {
  ansiToHtml,
  escapeHtml,
  fraction,
  fileForHref,
  NAV,
  PAGE_FILES,
  projectHeal,
  renderCli,
  renderHeal,
  renderLanding,
  renderPage,
  renderProof,
  stripAnsi,
} from '../src/site/index.js';
import type { CaptureRow, HealView } from '../src/site/index.js';

const ESC = '\u001b';

// ===========================================================================================
// Fixtures
// ===========================================================================================

const COLLECTOR = 'c_site_test';
const MORNING = new Date('2026-08-17T03:10:00.000Z');

function row(sku: string, retailer: Retailer, price: number | null): ProductRow {
  return {
    sku,
    retailer,
    url: `https://${retailer}.example/p/${sku}`,
    title: `Laptop ${sku}`,
    price,
    listPrice: null,
    currency: 'INR',
    inStock: true,
  };
}

function night(day: number, rows: ProductRow[]): Snapshot {
  return {
    snapshotId: `night_${day}`,
    collectorId: COLLECTOR,
    capturedAt: `2026-08-${String(day).padStart(2, '0')}T02:14:00.000Z`,
    status: 'ready',
    rows,
    job: { pageLoads: rows.length, errorCode: null, errorMessage: null },
  };
}

function boardView() {
  const rows = [
    row('LAP-1', 'croma', 84990),
    row('LAP-1', 'reliance_digital', 82990),
    row('LAP-2', 'croma', 129990),
    row('LAP-3', 'croma', 99990),
    row('LAP-4', 'croma', 74990),
    row('LAP-5', 'croma', 64990),
  ];
  return projectBoard({
    snapshots: [night(15, rows), night(16, rows), night(17, rows)],
    asOf: MORNING,
  });
}

/** Two captures of the same three pages, deliberately in different order, 100× apart. */
function healCaptures(): { before: CaptureRow[]; after: CaptureRow[] } {
  const url = (slug: string): string => `https://reliancedigital.in/product/${slug}`;
  return {
    before: [
      { title: 'B', price: 9099000, currency: 'INR', input: { url: url('b') } },
      { title: 'A', price: 13939900, currency: 'INR', input: { url: url('a') } },
      { title: 'C', price: 7499000, currency: 'INR', input: { url: url('c') } },
    ],
    after: [
      { title: 'A', price: 139399, currency: 'INR', input: { url: url('a') } },
      { title: 'B', price: 90990, currency: 'INR', input: { url: url('b') } },
      { title: 'C', price: 74990, currency: 'INR', input: { url: url('c') } },
    ],
  };
}

function healView(): HealView {
  const { before, after } = healCaptures();
  return projectHeal({
    collectorId: 'c_msz0s7tt1xi6d8igif',
    before: { capturedAt: '2026-08-18T19:00:14Z', file: 'examples/before.json', rows: before },
    after: { capturedAt: '2026-08-18T19:10:15Z', file: 'examples/after.json', rows: after },
    displayNames: new Map([[`https://reliancedigital.in/product/a`, 'MacBook Air 13.6"']]),
  });
}

/** A report over invented captures, so `corpus` is whatever the collector id says it is. */
function reportFor(collectorId: string): ReplayReport {
  const rows = [row('LAP-1', 'croma', 84990), row('LAP-1', 'reliance_digital', 82990)];
  const snapshots = [15, 16, 17, 18].map((day) => ({
    ...night(day, rows),
    collectorId,
    snapshotId: `${collectorId}_${day}`,
  }));
  return replay({
    snapshots,
    baseline: computeBaseline(snapshots),
    watchers: [statusWatcher, createDriftWatcher()],
  });
}

function proofPage(report: ReplayReport): string {
  return renderProof({
    command: 'npm run replay',
    blocks: [
      {
        kicker: 'Block 1 — pre-registered',
        title: 'Null-rate drift against status polling',
        lede: 'The catalogue as registered.',
        claim: 'row-drift',
        report,
        note: 'Both halves together.',
      },
    ],
  });
}

// ===========================================================================================
// The shell
// ===========================================================================================

describe('the page shell', () => {
  const page = renderPage(
    { title: 'The board', description: 'A description', current: 'board' },
    '<p>body</p>',
  );

  it('marks exactly one nav item as the current page', () => {
    expect(page.match(/aria-current="page">/g)).toHaveLength(1);
    expect(page).toContain('<a href="/board" aria-current="page">Board</a>');
  });

  it('links every page in the nav', () => {
    for (const item of NAV) expect(page).toContain(`href="${item.href}"`);
  });

  it('has a built file behind every nav link', () => {
    // cleanUrls serves `board.html` at `/board`; a link with no file is dead on the deploy.
    for (const item of NAV) expect(fileForHref(item.href)).toBe(PAGE_FILES[item.id]);
    expect(Object.keys(PAGE_FILES)).toHaveLength(NAV.length);
  });

  it('declares both colour schemes, with the dark tokens in a media query', () => {
    expect(page).toContain('content="light dark"');
    expect(page).toContain('@media (prefers-color-scheme: dark)');
    // The light values are on bare `:root`, so a page is never dependent on the query.
    expect(page).toContain('--background: 0 0% 100%;');
  });

  it('fetches nothing at runtime and runs no script', () => {
    expect(page).not.toContain('<script');
    expect(page).not.toContain('http://');
    expect(page).not.toMatch(/(src|href)="https:/);
  });

  it('names the site in the title without repeating it', () => {
    expect(page).toContain('<title>The board — PriceGuard</title>');
    expect(
      renderPage({ title: 'PriceGuard', description: 'x', current: 'overview' }, ''),
    ).toContain('<title>PriceGuard</title>');
  });

  it('escapes the description it is given', () => {
    const escaped = renderPage(
      { title: 'x', description: 'a "quoted" <tag>', current: 'cli' },
      '',
    );
    expect(escaped).toContain('a &quot;quoted&quot; &lt;tag&gt;');
  });
});

describe('the fraction', () => {
  it('never renders a numerator without its denominator', () => {
    expect(fraction(60, 80)).toContain('<span class="frac-n">60</span><span class="frac-d">/80</span>');
  });

  it('carries the rate, and drops it when asked', () => {
    expect(fraction(60, 80)).toContain('75%');
    expect(fraction(60, 80, { showPercent: false })).not.toContain('%');
  });

  it('never divides by zero', () => {
    expect(fraction(0, 0)).not.toContain('%');
    expect(fraction(0, 0)).toContain('/0');
  });

  it('carries the verdict as a class rather than a colour', () => {
    expect(fraction(1, 2, { verdict: 'good' })).toContain('class="frac is-good"');
    expect(fraction(1, 2, { verdict: 'bad', size: 'lg' })).toContain('class="frac frac-lg is-bad"');
  });
});

describe('terminal colour', () => {
  it('turns SGR codes into classed spans', () => {
    expect(ansiToHtml(`${ESC}[32mquiet${ESC}[0m`)).toBe('<span class="a-green">quiet</span>');
    expect(ansiToHtml(`${ESC}[31m${ESC}[1mFIRED${ESC}[0m`)).toBe(
      '<span class="a-b a-red">FIRED</span>',
    );
  });

  it('drops codes it does not model rather than guessing', () => {
    expect(ansiToHtml(`${ESC}[7minverse${ESC}[0m`)).toBe('inverse');
  });

  it('escapes the text it wraps', () => {
    expect(ansiToHtml(`${ESC}[2m<b>&</b>${ESC}[0m`)).toBe(
      '<span class="a-d">&lt;b&gt;&amp;&lt;/b&gt;</span>',
    );
  });

  it('strips every sequence for the plain-text form', () => {
    expect(stripAnsi(`${ESC}[32mquiet${ESC}[0m`)).toBe('quiet');
  });
});

// ===========================================================================================
// The board page
// ===========================================================================================

describe('the board page', () => {
  const html = renderBoard(boardView());

  it('says the status in sentence case, not as a log line', () => {
    expect(html).toContain('Last run: Ready');
    // `<code>ready</code>` in the prose is deliberate; the badge is what must not read as a log line.
    expect(html).not.toMatch(/<span class="badge[^>]*">ready/);
  });

  it('shows one timestamp in the masthead, not three', () => {
    expect(html.match(/Prices last confirmed/g)).toHaveLength(1);
    expect(html).not.toContain('read 03:10');
    expect(html).not.toContain('just now');
  });

  it('labels the counters in a buyer\'s words', () => {
    expect(html).toContain('Confirmed by the last run');
    expect(html).toContain('Not sold at that shop');
    expect(html).not.toContain('not in the basket');
    expect(html).not.toContain('Never confirmed');
  });

  it('keeps the grid inside its own scroller so the page never scrolls sideways', () => {
    expect(html).toContain('<div class="table-wrap">');
  });

  it('links the other two arguments from the board', () => {
    expect(html).toContain('href="/heal"');
    expect(html).toContain('href="/proof"');
  });

  it('renders every row, and only the rows it is given', () => {
    const view = boardView();
    expect(renderBoardGrid(view).match(/<tr class=/g)).toHaveLength(view.rows.length);
    expect(renderBoardGrid(view, view.rows.slice(0, 2)).match(/<tr class=/g)).toHaveLength(2);
  });
});

// ===========================================================================================
// The measurement page
// ===========================================================================================

describe('the measurement page', () => {
  it('warns on every page built from a synthetic corpus', () => {
    const synthetic = reportFor('SYNTHETIC-DEMO');
    expect(synthetic.corpus).toBe('synthetic');
    const html = proofPage(synthetic);
    expect(html).toContain('role="alert"');
    expect(html).toContain('not measured evidence');
    expect(html).toContain('No web page was loaded');
  });

  it('drops the warning only when the corpus is real', () => {
    const real = reportFor('c_real_collector');
    expect(real.corpus).toBe('real');
    expect(proofPage(real)).not.toContain('not measured evidence');
  });

  it('prints both halves of every watcher\'s score', () => {
    const html = proofPage(reportFor('SYNTHETIC-DEMO'));
    expect(html).toContain('Breaks caught');
    expect(html).toContain('False alarms');
    for (const watcher of ['status-polling', 'row-drift']) {
      expect(html).toContain(`<code>${watcher}</code>`);
    }
  });

  it('shows every condition in the catalogue with what it models', () => {
    const report = reportFor('SYNTHETIC-DEMO');
    const html = proofPage(report);
    for (const breakdown of report.byMutation) {
      expect(html).toContain(breakdown.mutationId);
      expect(html).toContain(escapeHtml(breakdown.description));
    }
    expect(html).toContain('must fire');
    expect(html).toContain('must stay quiet');
  });

  it('names the conditions the claimed watcher missed', () => {
    const report = reportFor('SYNTHETIC-DEMO');
    const missed = report.byMutation.filter(
      (breakdown) => breakdown.breaking && (breakdown.firedByWatcher['row-drift'] ?? 0) === 0,
    );
    expect(missed.length).toBeGreaterThan(0);
    const html = proofPage(report);
    expect(html).toContain('What it does not catch');
    for (const breakdown of missed) expect(html).toContain(`${0}/${breakdown.trials} caught`);
  });
});

// ===========================================================================================
// The repair page
// ===========================================================================================

describe('the repair projection', () => {
  it('joins the two captures on the product URL, not on position', () => {
    const view = healView();
    expect(view.rows.map((entry) => entry.factor)).toEqual([100, 100, 100]);
    expect(view.commonFactor).toBe(100);
  });

  it('prefers the committed display name over the extracted title', () => {
    expect(healView().rows[0]?.name).toBe('MacBook Air 13.6"');
    expect(healView().rows[1]?.name).toBe('B');
  });

  it('counts rows, nulls and the price range on both sides', () => {
    const view = healView();
    expect(view.before.rowCount).toBe(3);
    expect(view.before.nullPrices).toBe(0);
    expect(view.before.lowest).toBe(7499000);
    expect(view.after.highest).toBe(139399);
    expect(view.minutesApart).toBe(10);
  });

  it('reports no common factor when the rows disagree', () => {
    const { before, after } = healCaptures();
    const view = projectHeal({
      collectorId: 'c',
      before: { capturedAt: '2026-08-18T19:00:14Z', file: 'b', rows: before },
      after: {
        capturedAt: '2026-08-18T19:10:15Z',
        file: 'a',
        rows: after.map((entry, index) => (index === 0 ? { ...entry, price: 1000 } : entry)),
      },
      displayNames: new Map(),
    });
    expect(view.commonFactor).toBeNull();
  });
});

describe('the repair page', () => {
  const html = renderHeal(healView());

  it('shows the three signals that were correct and useless', () => {
    expect(html.match(/Correct, and useless here/g)).toHaveLength(3);
    expect(html).toContain('Job status');
    expect(html).toContain('Rows returned');
    expect(html).toContain('Null rate on price');
  });

  it('shows every row of the diff, with both price columns railed', () => {
    expect(html.match(/class="num col-before"/g)?.length).toBeGreaterThanOrEqual(3);
    expect(html.match(/class="num col-after"/g)?.length).toBeGreaterThanOrEqual(3);
    expect(html).toContain('Lowest price in the capture');
  });

  it('quotes the sponsor\'s own words about who the detector is', () => {
    expect(html).toContain('You are the detector.');
    expect(html).toContain('@brightdata/cli@0.3.5');
  });
});

describe('the repair page, against the committed captures', () => {
  const read = (name: string): CaptureRow[] =>
    JSON.parse(
      readFileSync(join(import.meta.dirname, '..', 'examples', name), 'utf8'),
    ) as CaptureRow[];

  it('finds 19 rows, no nulls, and 100x on every one of them', () => {
    const view = projectHeal({
      collectorId: 'c_msz0s7tt1xi6d8igif',
      before: {
        capturedAt: '2026-08-18T19:00:14Z',
        file: 'examples/reliance-digital-capture-BEFORE-HEAL.json',
        rows: read('reliance-digital-capture-BEFORE-HEAL.json'),
      },
      after: {
        capturedAt: '2026-08-18T19:10:15Z',
        file: 'examples/reliance-digital-capture.json',
        rows: read('reliance-digital-capture.json'),
      },
      displayNames: new Map(),
    });

    expect(view.rows).toHaveLength(19);
    expect(view.before.rowCount).toBe(19);
    expect(view.after.rowCount).toBe(19);
    expect(view.before.nullPrices).toBe(0);
    expect(view.after.nullPrices).toBe(0);
    expect(view.commonFactor).toBe(100);
  });
});

// ===========================================================================================
// The overview page
// ===========================================================================================

describe('the overview page', () => {
  const report = reportFor('SYNTHETIC-DEMO');
  const score = (watcher: string) => {
    const found = report.watchers.find((entry) => entry.watcher === watcher);
    if (found === undefined) throw new Error(`no ${watcher}`);
    return found;
  };
  const view = boardView();
  const html = renderLanding({
    board: view,
    previewRows: 4,
    claims: {
      claim: score('row-drift'),
      baseline: score('status-polling'),
      conditions: report.mutationCount,
      bases: report.baseSnapshotIds.length,
      synthetic: true,
      collectorIds: report.baseCollectorIds,
    },
    heal: healView(),
  });

  it('leads with the argument, not with the grid', () => {
    expect(html.indexOf('look identical from outside')).toBeLessThan(html.indexOf('table-wrap'));
  });

  it('shows a preview of the board, not all of it', () => {
    expect(html.match(/<tr class=/g)).toHaveLength(4);
    expect(view.rows.length).toBeGreaterThan(4);
    expect(html).toContain('href="/board"');
  });

  it('labels the headline number as synthetic where it stands', () => {
    expect(html).toContain('synthetic corpus');
    expect(html).toContain('no web page was loaded');
  });

  it('shows both watchers with both halves of their score', () => {
    expect(html).toContain('<code>row-drift</code>');
    expect(html).toContain('<code>status-polling</code>');
    expect(html.match(/False alarms on ordinary days/g)).toHaveLength(2);
  });

  it('reads the twin panels out of the two captures', () => {
    // Both panels must show the same three healthy signals: that is the whole point.
    expect(html.match(/Job status/g)).toHaveLength(2);
    expect(html.match(/19 of 19|3 of 3/g)?.length).toBe(2);
    expect(html).toContain('₹1,39,39,900');
    expect(html).toContain('₹1,39,399');
  });

  it('links every other page', () => {
    for (const item of NAV) expect(html).toContain(`href="${item.href}"`);
  });
});

// ===========================================================================================
// The run-it page
// ===========================================================================================

describe('the run-it page', () => {
  const html = renderCli({
    install: {
      command: 'npm install && npm test',
      title: 'Install and run the test suite',
      what: 'No network.',
      transcript: `Tests  510 passed (510)`,
      note: 'captured output',
    },
    groups: [
      {
        kicker: 'Runs on a fresh clone',
        title: 'The commands',
        lede: 'No key needed.',
        callout: '<aside class="callout">dry by default</aside>',
        commands: [
          {
            command: 'npm run watch:once -- --break rows-halved',
            title: 'Stage a break',
            what: 'Both watchers, same rows.',
            transcript: `${ESC}[32mquiet${ESC}[0m ${ESC}[31m${ESC}[1mFIRED${ESC}[0m`,
            note: 'captured output',
            exits: 'Exit codes: 0 quiet · 1 break.',
          },
        ],
      },
    ],
  });

  it('keeps the prompt out of the copyable command', () => {
    expect(html).toContain('<span class="term-prompt" aria-hidden="true">$</span>');
    expect(html).toContain('<code class="term-cmd">npm run watch:once -- --break rows-halved</code>');
  });

  it('keeps the colour the command actually printed', () => {
    expect(html).toContain('<span class="a-green">quiet</span>');
    expect(html).toContain('<span class="a-b a-red">FIRED</span>');
  });

  it('makes long output scroll inside its own box, reachable by keyboard', () => {
    expect(html).toContain('<pre class="term-body" tabindex="0">');
  });

  it('carries the group precondition and the exit codes', () => {
    expect(html).toContain('dry by default');
    expect(html).toContain('Exit codes: 0 quiet');
  });
});
