/**
 * The static site: the shell, the seven page renderers, the compiled stylesheet, and the claims a
 * page must not be able to soften.
 *
 * Several of these are about honesty rather than markup. The synthetic-corpus banner is rendered
 * from `report.corpus`, so a test asserts it appears whenever the corpus is not real, the failure
 * mode being guarded is a page that quietly stops saying its headline number was invented. The heal
 * page joins its two captures on the product URL, not on position, asserted with the rows
 * deliberately shuffled. And the board must not assert a stock state for a retailer whose
 * `in_stock` the projection has already declared untrustworthy, because that is the same class of
 * confident-but-wrong claim the whole project is about.
 *
 * The deployed pages link one stylesheet instead of inlining five copies of it, so the "nothing is
 * fetched at runtime" test now covers both halves: no page carries a script or an off-origin
 * reference, and neither does the sheet.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { projectBoard, renderBoard } from '../src/board/index.js';
import { renderBoardGrid } from '../src/board/render.js';
import type { ProductRow, Retailer, Snapshot } from '../src/core/types.js';
import { applyMutation, MUTATIONS, replay } from '../src/replay/index.js';
import type { ReplayReport } from '../src/replay/index.js';
import { computeBaseline } from '../src/store/index.js';
import { createDriftWatcher, statusWatcher } from '../src/watch/index.js';
import {
  ansiToHtml,
  compileStylesheet,
  escapeHtml,
  fileForHref,
  Fraction,
  NAV,
  PAGE_FILES,
  projectHeal,
  projectJobs,
  projectLedger,
  projectScenarios,
  renderCli,
  renderHeal,
  renderJobs,
  renderLanding,
  renderPage,
  renderProof,
  renderScenarios,
  STYLESHEET_FILE,
  stripAnsi,
} from '../src/site/index.js';
import { heldOutReport } from '../src/replay/index.js';
import type { CaptureRow, HealView, JobCapture, LedgerView, RealCorpusInput } from '../src/site/index.js';

const ESC = '';

/** Compiled once for the whole file: Tailwind takes a moment and the bytes never change. */
const stylesheet = await compileStylesheet();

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
    displayNames: new Map([['https://reliancedigital.in/product/a', 'MacBook Air 13.6"']]),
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

/**
 * The real corpus, read off disk exactly as the build reads it.
 *
 * Deliberately not a hand-written stand-in: the whole point of the block is that the number on the
 * page is the number `npm run heldout` prints, and a fixture here would let those two drift.
 */
const REAL_CORPUS: RealCorpusInput = {
  report: await heldOutReport(join(import.meta.dirname, '..')),
  claim: 'row-drift',
  baseline: 'status-polling',
  command: 'npm run heldout',
  source: 'fixtures/heldout/WAYBACK-CROMA',
};

function proofPage(report: ReplayReport, real?: RealCorpusInput, ledger?: LedgerView): string {
  return renderProof({
    command: 'npm run replay',
    ...(real === undefined ? {} : { real }),
    ...(ledger === undefined ? {} : { ledger }),
    blocks: [
      {
        kicker: 'Block 1 · pre-registered',
        title: 'Null-rate drift against status polling',
        lede: 'The catalogue as registered.',
        claim: 'row-drift',
        report,
        note: 'Both halves together.',
      },
    ],
  });
}

/**
 * The committed ledger export, read off disk and projected exactly as the build projects it.
 * Same rule as REAL_CORPUS: the page's decisions list has to be the file's, not a stand-in's.
 */
function committedLedger(): LedgerView {
  const raw: unknown = JSON.parse(
    readFileSync(join(import.meta.dirname, '..', 'fixtures', 'ledger', 'events.json'), 'utf8'),
  );
  const view = projectLedger(raw);
  expect(view).not.toBeNull();
  return view!;
}

/** How many ledger rows the decisions list shows. A scan of the archive, not the archive. */
const DECISIONS_SHOWN = 6;

/**
 * The dates the decisions list prints, in document order.
 *
 * Scoped to the section, because the page carries an `Exported <date>` line and a prose mention of
 * the heal's date outside it, and either would corrupt a whole-page scan.
 */
function datesInDecisions(html: string): string[] {
  const start = html.indexOf('Recent decisions');
  expect(start).toBeGreaterThan(-1);
  const section = html.slice(start);
  const exported = section.indexOf('Exported ');
  const rows = exported === -1 ? section : section.slice(0, exported);
  return [...rows.matchAll(/\d{4}-\d{2}-\d{2}/g)].map((match) => match[0]);
}

function cliPage(): string {
  return renderCli({
    install: {
      command: 'npm install && npm test',
      title: 'Install and run the test suite',
      what: 'No network.',
      transcript: 'Tests  510 passed (510)',
      note: 'captured output',
    },
    groups: [
      {
        kicker: 'Runs on a fresh clone',
        title: 'The commands',
        lede: 'No key needed.',
        callout: 'credits',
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
}

function landingPage(): string {
  return renderLanding({
    board: boardView(),
    previewRows: 4,
    testCount: 750,
    real: REAL_CORPUS,
    heal: healView(),
  });
}

/**
 * The committed job envelopes, read off disk exactly as the build reads them.
 *
 * Deliberately the real bytes and not a stand-in, for the same reason `REAL_CORPUS` is: the counts
 * and the ordering on the page have to be the captures', not a fixture's.
 */
function jobCaptures(): JobCapture[] {
  const root = join(import.meta.dirname, '..', 'fixtures', 'jobs');
  const out: JobCapture[] = [];
  for (const dir of readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    const files = readdirSync(join(root, dir.name))
      .filter((name) => name.endsWith('.json'))
      .sort();
    for (const file of files) {
      const raw = JSON.parse(readFileSync(join(root, dir.name, file), 'utf8')) as {
        snapshotId: string;
        capturedAt: string;
        rows: Array<Record<string, unknown>>;
      };
      out.push({
        file: `fixtures/jobs/${dir.name}/${file}`,
        snapshotId: raw.snapshotId,
        capturedAt: raw.capturedAt,
        rows: raw.rows,
      });
    }
  }
  return out;
}

function jobsPage(): string {
  return renderJobs(projectJobs(jobCaptures()));
}

/** Every page at once, for the assertions that have to hold on all seven. */
function allPages(): string {
  return [
    renderBoard(boardView()),
    jobsPage(),
    proofPage(reportFor('SYNTHETIC-DEMO'), REAL_CORPUS),
    renderHeal(healView()),
    landingPage(),
    cliPage(),
  ].join('\n');
}

/**
 * The same pages with the one live-control script tag removed.
 *
 * Two pages carry it now, the board and the overview, so the "no script anywhere" assertion has to
 * say what it actually means: nothing runs except the one deferred file from our own origin.
 */
function allPagesWithoutTheLiveScript(): string {
  return allPages().replaceAll('<script src="app.js" defer=""></script>', '');
}

// ===========================================================================================
// The stylesheet
// ===========================================================================================

describe('the compiled stylesheet', () => {
  it('puts the light tokens on bare :root and the dark ones behind the media query', () => {
    expect(stylesheet).toContain('--background: 0 0% 100%');
    expect(stylesheet).toContain('prefers-color-scheme: dark');
    expect(stylesheet).toContain('--background: 240 10% 3.9%');
    // `body` paints its own ground; a transparent body borrows whatever is behind it.
    expect(stylesheet).toMatch(/background-color:\s*hsl\(var\(--background\)\)/);
  });

  it('respects a reduced-motion preference', () => {
    expect(stylesheet).toContain('prefers-reduced-motion: reduce');
  });

  it('loads nothing from another origin and fetches no font', () => {
    expect(stylesheet).not.toMatch(/url\(\s*['"]?(https?:)?\/\//);
    expect(stylesheet).not.toContain('@import');
    expect(stylesheet).not.toContain('fonts.googleapis');
  });

  it('defines every class the ANSI translator emits', () => {
    // These arrive as a string from `ansiToHtml`, so nothing can see them in the JSX.
    for (const name of ['a-b', 'a-d', 'a-red', 'a-green', 'a-amber', 'a-cyan']) {
      expect(stylesheet).toContain(`.${name}`);
    }
  });
});

// ===========================================================================================
// The shell
// ===========================================================================================

describe('the page shell', () => {
  const page = renderPage(
    { title: 'The board', description: 'A description', current: 'board' },
    <p>body</p>,
  );

  it('marks exactly one nav item as the current page', () => {
    expect(page.match(/aria-current="page"/g)).toHaveLength(1);
    expect(page).toContain('href="/board"');
  });

  it('links every page in the nav', () => {
    for (const item of NAV) expect(page).toContain(`href="${item.href}"`);
  });

  it('has a built file behind every nav link', () => {
    // cleanUrls serves `board.html` at `/board`; a link with no file is dead on the deploy.
    for (const item of NAV) expect(fileForHref(item.href)).toBe(PAGE_FILES[item.id]);
    expect(Object.keys(PAGE_FILES)).toHaveLength(NAV.length);
  });

  it('declares both colour schemes and links one same-origin stylesheet', () => {
    expect(page).toContain('content="light dark"');
    expect(page).toContain(`href="${STYLESHEET_FILE}"`);
  });

  it('takes the stylesheet inline when there is no directory to serve it from', () => {
    const standalone = renderPage(
      { title: 'x', description: 'x', current: 'board', stylesheet: { css: '.a{color:red}' } },
      null,
    );
    expect(standalone).toContain('<style>.a{color:red}</style>');
    expect(standalone).not.toContain('<link rel="stylesheet"');
  });

  it('renders nothing above the topbar on any page', () => {
    // The synthetic warning used to be a page-level slot here, which put "these numbers are not
    // measured evidence" above a headline it did not describe. There is no such slot now: a
    // caveat has to be attached to the block it is about.
    for (const page of [
      renderBoard(boardView()),
      jobsPage(),
      proofPage(reportFor('SYNTHETIC-DEMO'), REAL_CORPUS),
      renderHeal(healView()),
      landingPage(),
      cliPage(),
    ]) {
      const body = page.slice(page.indexOf('<body>'));
      expect(body.indexOf('<header')).toBeLessThan(body.indexOf('<main'));
      expect(body).not.toContain('role="alert"' + '></div><header');
    }
    // And the one loud warning that remains sits inside the content, not above it.
    const proof = proofPage(reportFor('SYNTHETIC-DEMO'), REAL_CORPUS);
    expect(proof.indexOf('<main')).toBeLessThan(proof.indexOf('not measured evidence'));
  });

  it('carries one same-origin script, and only on the pages that asked for it', () => {
    // The no-script default is worth keeping precisely because two pages now break it. So: the
    // board and the overview each load exactly one script, from our own origin, deferred; every
    // other page still loads none.
    const withLive = renderBoard(boardView(), { live: true });
    const tags = withLive.match(/<script[^>]*>/g) ?? [];
    expect(tags).toHaveLength(1);
    expect(tags[0]).toBe('<script src="app.js" defer="">');

    // The overview carries the same control, so a visitor who never clicks through to /board can
    // still refresh the board it shows them.
    expect(landingPage().match(/<script[^>]*>/g) ?? []).toEqual(['<script src="app.js" defer="">']);

    expect(renderBoard(boardView())).not.toContain('<script');
    for (const other of [
      jobsPage(),
      proofPage(reportFor('SYNTHETIC-DEMO'), REAL_CORPUS),
      renderHeal(healView()),
      cliPage(),
    ]) {
      expect(other).not.toContain('<script');
    }
  });

  it('renders the live control in its correct state with no script at all', () => {
    // Enhancement, not dependency: with the script blocked the button never appears and the
    // sentence beside it still says what the page is showing.
    const html = renderBoard(boardView(), { live: true });
    expect(html).toContain('data-live');
    expect(html).toContain('Showing the captures committed in this repository');
    // The fixtures path is a described design: the page names what it was built from, in a
    // sentence that stays true whichever store later answers.
    expect(html).toContain('Built from the captures committed with this page');
    expect(html).toMatch(/<button[^>]*data-live-trigger[^>]*hidden/);
    expect(html).toContain('<dialog');
  });

  it('opens with a skip link to the content it skips to', () => {
    expect(page).toContain('href="#main"');
    expect(page).toContain('id="main"');
  });

  it('runs no script and references no other origin', () => {
    for (const html of [page, allPagesWithoutTheLiveScript()]) {
      // No code: no script element to run one, no handler attribute to trigger one, no fetch.
      expect(html).not.toContain('<script');
      expect(html).not.toContain('fetch(');
      expect(html).not.toContain('XMLHttpRequest');
      expect(html).not.toMatch(/\son[a-z]+=/i);

      // Nothing the page *loads* may come from another origin. A link a person clicks is a
      // different thing from a resource the renderer fetches, and this used to conflate them,
      // which is why the site had no route to its own source and no favicon.
      expect(html).not.toMatch(/(src|srcset|action|poster)="\s*(https?:)?\/\//i);
      expect(html).not.toMatch(/<link[^>]+rel="stylesheet"[^>]+href="\s*(https?:)?\/\//i);
      expect(html).not.toContain('@import');

      // Off-origin anchors are allowed and audited. Two kinds only, and both are the point of
      // their surface: this repository, so a printed provenance path can be opened, and the
      // retailer listing a price was read off, so a buyer can go and look at it. Every one is
      // `noreferrer`, and an outbound retailer link is `nofollow` as well.
      const anchors = [...html.matchAll(/<a\b[^>]*href="(https?:\/\/[^"]+)"[^>]*>/gi)];
      expect(anchors.length).toBeGreaterThan(0);
      const repo = /^https:\/\/github\.com\/ashutosh887\/priceguard(\/(blob|tree)\/main\/[\w./*-]+)?$/;
      const listing = /^https:\/\/[a-z0-9.-]*(croma|reliancedigital|vijaysales|croma\.example|reliance_digital\.example|vijay_sales\.example)[a-z0-9.-]*\//;
      for (const match of anchors) {
        const tag = match[0];
        const url = match[1] ?? '';
        expect(tag).toContain('rel="noreferrer');
        if (repo.test(url)) continue;
        expect(url).toMatch(listing);
        expect(tag).toContain('nofollow');
      }
    }
  });

  it('names the site in the title without repeating it', () => {
    expect(page).toContain('<title>The board · PriceGuard</title>');
    expect(
      renderPage({ title: 'PriceGuard', description: 'x', current: 'overview' }, null),
    ).toContain('<title>PriceGuard</title>');
  });

  it('escapes the description it is given', () => {
    const escaped = renderPage({ title: 'x', description: 'a "quoted" <tag>', current: 'cli' }, null);
    expect(escaped).toContain('a &quot;quoted&quot; &lt;tag&gt;');
  });

  it('captions every table on every page', () => {
    const html = allPages();
    const tables = html.match(/<table/g)?.length ?? 0;
    const captions = html.match(/<caption class="sr-only">/g)?.length ?? 0;
    expect(tables).toBeGreaterThan(0);
    expect(captions).toBe(tables);
  });
});

describe('the fraction', () => {
  const html = (props: Parameters<typeof Fraction>[0]): string =>
    renderToStaticMarkup(<Fraction {...props} />);

  it('never renders a numerator without its denominator', () => {
    expect(html({ n: 60, d: 80 })).toContain('>60<');
    expect(html({ n: 60, d: 80 })).toContain('/80');
  });

  it('carries the rate, and drops it when asked', () => {
    expect(html({ n: 60, d: 80 })).toContain('75%');
    expect(html({ n: 60, d: 80, showPercent: false })).not.toContain('%');
  });

  it('never divides by zero', () => {
    expect(html({ n: 0, d: 0 })).not.toContain('%');
    expect(html({ n: 0, d: 0 })).toContain('/0');
  });

  it('carries the verdict as a class rather than a colour', () => {
    expect(html({ n: 1, d: 2, verdict: 'good' })).toContain('text-ok-ink');
    expect(html({ n: 1, d: 2, verdict: 'bad', size: 'lg' })).toContain('text-danger-ink');
  });
});

describe('terminal colour', () => {
  it('turns SGR codes into classed spans', () => {
    expect(ansiToHtml(`${ESC}[32mquiet${ESC}[0m`)).toBe('<span class="a-green">quiet</span>');
    expect(ansiToHtml(`${ESC}[31m${ESC}[1mFIRED${ESC}[0m`)).toBe(
      '<span class="a-b a-red">FIRED</span>',
    );
  });

  it('maps bright black onto a class the stylesheet defines', () => {
    // It used to emit `a-dim`, which nothing styled, latent, because nothing emitted it.
    expect(ansiToHtml(`${ESC}[90mfaint${ESC}[0m`)).toBe('<span class="a-d">faint</span>');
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
  const view = boardView();
  const html = renderBoard(view);

  it('says the status in sentence case, not as a log line', () => {
    expect(html).toContain('Last run: Ready');
    expect(html).not.toMatch(/<span[^>]*badge[^>]*>ready/);
  });

  it('shows one timestamp in the masthead, not three', () => {
    expect(html.match(/Prices last confirmed/g)).toHaveLength(1);
    expect(html).not.toContain('read 03:10');
    expect(html).not.toContain('just now');
  });

  it("labels the counters in a buyer's words", () => {
    // "Current on each shop's page", not "confirmed by the last run": the old label counted
    // freshness, so a one-day-old board printed 0 of 63 and told a healthy extraction it failed.
    expect(html).toContain('Current on each shop’s page');
    expect(html).toContain('Moved since the night before');
    expect(html).toContain('Not sold at that shop');
    expect(html).not.toContain('not in the basket');
    expect(html).not.toContain('Never confirmed');
  });

  it('answers the comparison instead of only listing prices', () => {
    expect(html).toContain('Where the gaps are');
    expect(html).toContain('gap to dearest');
    expect(html).toContain('Cheapest');
    // LAP-1 is the only SKU two retailers priced: ₹82,990 at Reliance beats ₹84,990 at Croma.
    expect(html).toContain('Reliance Digital');
    expect(html).toContain('−₹2,000 · 2%');
  });

  it('keeps the grid inside its own scroller so the page never scrolls sideways', () => {
    expect(html).toContain('overflow-x-auto');
  });

  it('reaches the provenance from a keyboard and a touch screen, not from a tooltip', () => {
    expect(html).not.toContain('title="');
    expect(html).toContain('<details class="disclosure">');
    expect(html).toContain('<summary');
  });

  it('never claims a stock state it has already said it does not trust', () => {
    const base = boardView();
    const guarded = renderBoard({
      ...base,
      stockUnreliableRetailers: ['croma', 'reliance_digital', 'vijay_sales'],
      rows: base.rows.map((entry) => ({
        ...entry,
        cells: entry.cells.map((cell) => ({ ...cell, inStock: false as boolean | null })),
      })),
    });

    expect(guarded).not.toContain('reported out of stock');
    expect(guarded).not.toContain('>out of stock<');
    expect(guarded).toContain('never once came back true');
  });

  it('reads absence as status, not as a void', () => {
    // Every row carries all three retailer columns; LAP-1 lacks Vijay Sales and LAP-2 through
    // LAP-5 lack two retailers each, so exactly nine cells are deliberately blank. Each now says
    // so in the stamp vocabulary instead of an empty glyph.
    expect(html.match(/not sold here/g)).toHaveLength(9);
  });

  it('narrows by brand and price band through the URL alone, so it works with scripts off', () => {
    // The links set fragments; the rules that hide rows are generated at build time from the same
    // brands and bands the rows carry as classes. /try's technique, pointed at the grid.
    expect(html).toContain('id="board-filter"');
    expect(html).toContain('href="#f-laptop"');
    expect(html).toContain('href="#f-band-0"');
    expect(html).toContain('Under ₹80,000');
    expect(html).toContain('.filter-scope:has(#f-band-0:target) tr.sku-row:not(.bd-0)');
    expect(html).toContain('.filter-scope:has(#f-laptop:target) tr.sku-row:not(.fb-laptop)');
    expect(html.match(/class="[^"]*sku-row fb-laptop bd-/g)?.length).toBeGreaterThan(0);
    expect(html).toContain('>Show everything</a>');

    // And honesty about what it is: no script arrives with it.
    expect(renderBoard(boardView())).not.toContain('<script');
  });

  it('links the other two arguments from the board', () => {
    expect(html).toContain('href="/heal"');
    expect(html).toContain('href="/proof"');
  });

  it('renders every row, and only the rows it is given', () => {
    expect(renderBoardGrid(view).match(/class="[^"]*sku-row/g)).toHaveLength(view.rows.length);
    expect(renderBoardGrid(view, view.rows.slice(0, 2)).match(/class="[^"]*sku-row/g)).toHaveLength(
      2,
    );
  });

  it('splits the product name so the part that differs is the part on screen', () => {
    const named = projectBoard({
      snapshots: [
        night(17, [
          {
            ...row('LAP-9', 'croma', 139490),
            title: 'Apple MacBook Air 13.6" (M5, 16GB, 512GB, Midnight)',
          },
        ]),
      ],
      asOf: MORNING,
    });
    const grid = renderBoardGrid(named);
    expect(grid).toContain('M5 · 16GB · 512GB · Midnight');
    // Grouped by brand, so eight MacBook variants no longer open the grid unlabelled.
    expect(grid).toContain('scope="colgroup"');
    expect(grid).toContain('>Apple<');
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

  it("prints both halves of every watcher's score", () => {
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
      // React escapes apostrophes as `&#x27;`; the description itself is unchanged.
      expect(html).toContain(breakdown.description.replaceAll("'", '&#x27;'));
    }
    expect(html).toContain('stay quiet');
  });

  it('names the conditions the claimed watcher missed', () => {
    const report = reportFor('SYNTHETIC-DEMO');
    const missed = report.byMutation.filter(
      (breakdown) => breakdown.breaking && (breakdown.firedByWatcher['row-drift'] ?? 0) === 0,
    );
    expect(missed.length).toBeGreaterThan(0);
    const html = proofPage(report);
    expect(html).toContain('What it does not catch');
    for (const breakdown of missed) expect(html).toContain(`0/${breakdown.trials} caught`);
  });

  it('leads with the real corpus and keeps the synthetic block with its caveat', () => {
    const html = proofPage(reportFor('SYNTHETIC-DEMO'), REAL_CORPUS);
    expect(html).toContain('real corpus');
    expect(html).toContain('real archived Croma pages');
    expect(html.indexOf('real archived Croma pages')).toBeLessThan(
      html.indexOf('Synthetic · computed by'),
    );
    expect(html).toContain('Block 1 · pre-registered');
    expect(html).toContain('not measured evidence');
  });

  it('shows both baseline policies, and reads every figure off the held-out report', () => {
    const html = proofPage(reportFor('SYNTHETIC-DEMO'), REAL_CORPUS);
    expect(html).toContain('Rolling baseline');
    expect(html).toContain('Quarantine baseline');
    expect(html).toContain('the finding');

    // The scores on the page are the report's own, not a copy of them.
    for (const policy of ['rolling', 'quarantine'] as const) {
      const score = REAL_CORPUS.report.policies[policy].watchers.find(
        (entry) => entry.watcher === 'row-drift',
      );
      expect(score).toBeDefined();
      expect(html).toContain(`>${score?.caught}<`);
      expect(html).toContain(`/${score?.totalBreaks}`);
    }

    // Every caveat is on the page; a number off this corpus is quoted with all of them.
    expect(REAL_CORPUS.report.caveats.length).toBeGreaterThan(0);
    for (const caveat of REAL_CORPUS.report.caveats) expect(html).toContain(caveat.label);
  });

  it('no longer calls the repeated capture uncovered, because it is not', () => {
    const html = proofPage(reportFor('SYNTHETIC-DEMO'));
    expect(html).not.toContain('Still uncovered');
  });

  it('lists the recent decisions the committed ledger records, newest first', () => {
    const ledger = committedLedger();
    const html = proofPage(reportFor('SYNTHETIC-DEMO'), REAL_CORPUS, ledger);

    expect(html).toContain('Recent decisions');
    expect(html).toContain('fixtures/ledger/events.json');
    expect(html).toContain(`Exported ${ledger.exportedAt}`);

    // Newest first, asserted against the dates the section actually prints rather than against
    // whichever event happened to be newest the day this was written. It used to hardcode "the heal
    // of 20 August leads the nights", true of that ledger and quietly wrong the moment a real
    // capture on 23 August put three fresher nights in front of it. The ordering is the property
    // worth pinning; which row wins is data. Asserting on the printed dates rather than on one
    // marker string per kind also keeps this from going vacuous: `indexOf` returns the same first
    // hit for every night, so a per-kind marker can only ever compare two positions.
    const printed = datesInDecisions(html);
    // The list is a scan capped at six, so it is the first six of the export, in the export's order.
    expect(printed).toEqual(ledger.events.slice(0, DECISIONS_SHOWN).map((event) => event.night));
    expect(printed).toEqual([...printed].sort().reverse());

    // Both kinds still render their own sentence, whichever order the dates put them in.
    expect(html).toContain('Heal ran on the value-plausibility trigger');
    expect(html).toContain('the collector id held');
    expect(html).toContain('Night watch ran');

    // The list is a scan, not the archive: six lines at most out of every event recorded.
    expect((html.match(/Night watch ran/g) ?? []).length + (html.match(/Heal ran on the/g) ?? [])
      .length).toBeLessThanOrEqual(DECISIONS_SHOWN);
  });

  it('drops the decisions list when no ledger export is committed', () => {
    expect(proofPage(reportFor('SYNTHETIC-DEMO'))).not.toContain('Recent decisions');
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

  it('shows the three signals that were correct and useless, and says so once', () => {
    // The verdict used to be stamped under each of the three cards. Three copies of one sentence
    // is one fact written three times, which is the verbosity the owner kept calling out.
    expect(html.match(/correct/gi) ?? []).toHaveLength(1);
    expect(html).toContain('All three correct. All three useless here.');
    expect(html).toContain('Job status');
    expect(html).toContain('Rows returned');
    expect(html).toContain('Prices missing');
  });

  it('keeps machine ids off the page a person reads', () => {
    // Arena's own frame spec: no collector ids, no drift charts, no heal log visible. A reader has
    // nothing to do with `c_msz0s7tt1xi6d8igif`, and the claim it served is a number now.
    expect(html).not.toMatch(/c_[a-z0-9]{12,}/);
  });

  it('holds both captures in the page and switches between them with CSS alone', () => {
    expect(html.match(/class="switch-input"/g)).toHaveLength(2);
    expect(html).toContain('name="capture"');
    expect(html).not.toContain('<script');
    // Every price is in the DOM twice; the stylesheet chooses which one shows.
    for (const price of ['₹1,39,39,900', '₹1,39,399']) expect(html).toContain(price);
    expect(html.match(/data-when="1"/g)?.length).toBeGreaterThanOrEqual(3);
    expect(html.match(/data-when="2"/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it('shows every row of the diff on a railed price column, and both extremes', () => {
    expect(html.match(/price-rail/g)?.length).toBeGreaterThanOrEqual(3);
    expect(html).toContain('Lowest price in the capture');
    expect(html).toContain('Highest price in the capture');
  });

  it("quotes the sponsor's own words about who the detector is", () => {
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
  const view = boardView();
  const html = landingPage();

  it('leads with the argument, not with the grid', () => {
    expect(html.indexOf('look identical from outside')).toBeLessThan(html.indexOf('sku-row'));
  });

  it('shows a preview of the board, not all of it', () => {
    expect(html.match(/class="[^"]*sku-row/g)).toHaveLength(4);
    expect(view.rows.length).toBeGreaterThan(4);
    expect(html).toContain('href="/board"');
  });

  it('keeps the measurement page\'s vocabulary off the page that has to make someone care', () => {
    // Good names in the code, the CLI and on /proof. Meaningless to a category buyer, so absent here.
    for (const jargon of [
      'row-drift',
      'status-polling',
      'quarantine',
      'rolling baseline',
      'Null rate',
      'trials',
      'conditions',
      'base captures',
    ]) {
      expect(html).not.toContain(jargon);
    }
  });

  it('quotes one number, both halves of it, and both baseline policies in plain words', () => {
    const acted = REAL_CORPUS.report.policies.quarantine.watchers.find(
      (entry) => entry.watcher === 'row-drift',
    );
    const ignored = REAL_CORPUS.report.policies.rolling.watchers.find(
      (entry) => entry.watcher === 'row-drift',
    );
    expect(acted).toBeDefined();
    expect(ignored).toBeDefined();

    // The better policy alone would describe a setting rather than a detector, so both are here.
    expect(html).toContain(`${acted?.caught} of ${acted?.totalBreaks}`);
    expect(html).toContain(`${ignored?.caught} of ${ignored?.totalBreaks}`);
    // And the catch rate never appears without the false-alarm rate beside it.
    expect(html).toContain(`${acted?.falseAlarms} of ${acted?.totalOrdinary}`);
    expect(html).toContain('false alarms');
    expect(html).toContain('href="/proof"');
  });


  it('reads the twin panels out of the two captures', () => {
    // Both panels must show the same three healthy signals: that is the whole point.
    expect(html.match(/Job status/g)).toHaveLength(2);
    expect(html.match(/3 of 3/g)).toHaveLength(2);
    expect(html).toContain('₹1,39,39,900');
    expect(html).toContain('₹1,39,399');
  });

  it('links every other page', () => {
    for (const item of NAV) expect(html).toContain(`href="${item.href}"`);
  });
});

// ===========================================================================================
// The break explorer
// ===========================================================================================

describe('the break explorer', () => {
  const catalogue = [
    row('LAP-1', 'croma', 84990),
    row('LAP-1', 'reliance_digital', 82990),
    row('LAP-1', 'vijay_sales', 83990),
    row('LAP-2', 'croma', 129990),
    row('LAP-2', 'reliance_digital', 127990),
    row('LAP-2', 'vijay_sales', 128990),
  ];
  const history = [12, 13, 14, 15, 16].map((day) => night(day, catalogue));
  const newest = history[history.length - 1]!;
  const prior = history[history.length - 2]!;
  const baseline = computeBaseline(history.slice(0, -1));

  const scenarios = projectScenarios({
    snapshot: newest,
    prior,
    baseline,
    watchers: () => [statusWatcher, createDriftWatcher()],
  });

  const page = () =>
    renderScenarios({
      scenarios,
      command: 'npm run watch:once -- --break <id>',
      source: 'x',
      synthetic: true,
      expiry: { scenarios: [], command: 'npm run replay', source: 'y' },
    });

  it('stages every shape in the catalogue and scores each one with every watcher', () => {
    expect(scenarios.length).toBeGreaterThan(10);
    for (const scenario of scenarios) {
      expect(scenario.verdicts.map((verdict) => verdict.watcher)).toEqual([
        'status-polling',
        'row-drift',
      ]);
    }
  });

  it('reads every verdict off the watcher rather than deciding for it', () => {
    // The page must not be able to disagree with what the shipped watcher returned.
    const staged = applyMutation(newest, MUTATIONS[0]!, 20260818, prior);
    const direct = createDriftWatcher().evaluate(staged, baseline);
    const onPage = scenarios
      .find((scenario) => scenario.id === MUTATIONS[0]!.id)
      ?.verdicts.find((verdict) => verdict.watcher === 'row-drift');
    expect(onPage?.fired).toBe(direct.fired);
    expect(onPage?.reasons).toEqual(direct.reasons);
  });

  it('gives every shape its own address, so one panel can be linked to', () => {
    const html = page();
    for (const scenario of scenarios) {
      expect(html).toContain(`id="try-${scenario.id}"`);
      expect(html).toContain(`href="#try-${scenario.id}"`);
    }
  });

  it('runs on the URL fragment, so the page still ships no script', () => {
    expect(page()).not.toContain('<script');
  });

  it('leads each card with the evidence that moves across shapes and folds the rest away counted', () => {
    const html = page();

    // Nothing was deleted for brevity: every key and value any watcher emitted is still somewhere
    // on the page, compared the way React escapes text.
    const escape = (text: string): string =>
      text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#x27;');
    for (const scenario of scenarios) {
      for (const verdict of scenario.verdicts) {
        for (const [key, value] of verdict.evidence) {
          expect(html).toContain(key);
          expect(html).toContain(escape(value));
        }
      }
    }

    // A folded remainder declares its size, and the size is the rows actually inside it.
    const folded = [...html.matchAll(/<details class="disclosure"[\s\S]*?<\/details>/g)].map(
      (match) => match[0],
    );
    expect(folded.length).toBeGreaterThan(0);
    for (const block of folded) {
      const declared = Number(block.match(/(\d+) more evidence keys/)?.[1]);
      const rows = block.match(/<dt /g)?.length ?? 0;
      expect(declared).toBe(rows);
      expect(rows).toBeGreaterThan(0);
    }

    // No card prints more than the inline budget outside its disclosure.
    const cards = html.split('<div class="bg-muted/40 rounded-xl px-4 py-3.5">').slice(1);
    expect(cards.length).toBeGreaterThan(0);
    for (const card of cards) {
      const open = card.indexOf('<details class="disclosure"');
      const visible = open === -1 ? card : card.slice(0, open);
      expect(visible.match(/<dt /g)?.length ?? 0).toBeLessThanOrEqual(5);
    }
  });

  it('says a shape must fire or must stay quiet, from the catalogue and not from the result', () => {
    const html = page();
    expect(html).toContain('must fire');
    expect(html).toContain('must stay quiet');
  });

  it('drops a prior-relative shape rather than staging it against nothing', () => {
    const withoutPrior = projectScenarios({
      snapshot: newest,
      prior: null,
      baseline,
      watchers: () => [createDriftWatcher()],
    });
    expect(withoutPrior.some((scenario) => scenario.needsPrior)).toBe(false);
    expect(scenarios.some((scenario) => scenario.needsPrior)).toBe(true);
  });

  it('labels the corpus when the captures behind the panels are generated', () => {
    expect(page()).toContain('the boards are not');
    expect(
      renderScenarios({
        scenarios,
        command: 'x',
        source: 'y',
        synthetic: false,
        expiry: { scenarios: [], command: 'npm run replay', source: 'z' },
      }),
    ).not.toContain('the boards are not');
  });

  it('gives the job-board group its own staged-on line, repro command and panel addresses', () => {
    const html = renderScenarios({
      scenarios: [],
      command: 'x',
      source: 'x',
      synthetic: false,
      expiry: { scenarios, command: 'npm run watch:once -- --schema schemas/job-board.json --store fixtures/jobs-synthetic --break <id>', source: 'the synthetic job board under fixtures/jobs-synthetic' },
    });
    expect(html).toContain('The check that needs no history');
    expect(html).toContain('--store fixtures/jobs-synthetic');
    expect(html).toContain('the synthetic job board under fixtures/jobs-synthetic');
    expect(html).toContain(`id="try-${scenarios[0]!.id}"`);
  });
});

// ===========================================================================================
// The run-it page
// ===========================================================================================

describe('the run-it page', () => {
  const html = cliPage();

  it('keeps the prompt out of the copyable command', () => {
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('npm run watch:once -- --break rows-halved');
  });

  it('keeps the colour the command actually printed', () => {
    expect(html).toContain('<span class="a-green">quiet</span>');
    expect(html).toContain('<span class="a-b a-red">FIRED</span>');
  });

  it('never puts a vertical scroller inside a transcript', () => {
    // Ten commands used to mean ten fixed-height boxes with ten scrollbars, and a reader had to
    // fight each one to reach the output they came for. Each is a disclosure now: the page grows.
    expect(html).not.toMatch(/max-h-\[[^\]]+\][^"]*overflow-auto/);
    expect(html).not.toContain('overflow-auto');
    expect(html).toContain('<details class="tx surface"');
    // Wide output still scrolls in its own <pre>, or the whole document would scroll sideways.
    expect(html).toContain('overflow-x-auto');
  });

  it('carries the group precondition and the exit codes', () => {
    expect(html).toContain('dry by default');
    expect(html).toContain('Exit codes: 0 quiet');
  });
});

// ===========================================================================================
// The jobs page
// ===========================================================================================

describe('the jobs page', () => {
  const captures = jobCaptures();
  const view = projectJobs(captures);
  const html = jobsPage();

  it('is in the nav, built behind its own link', () => {
    const item = NAV.find((entry) => entry.id === 'jobs');
    expect(item).toEqual({ id: 'jobs', href: '/jobs', label: 'Jobs' });
    expect(PAGE_FILES.jobs).toBe('jobs.html');
    expect(fileForHref('/jobs')).toBe('jobs.html');
    expect(html).toContain('href="/jobs" aria-current="page"');
  });

  it('renders every committed posting once, with counts read off the fixtures', () => {
    const total = captures.reduce((sum, capture) => sum + capture.rows.length, 0);
    expect(total).toBe(53);
    expect(view.total).toBe(total);
    // The strip's first tile is the page's headline count, and it is computed, not typed.
    expect(html).toContain(`<span data-stat-value="true">${total}</span>`);
    for (const section of view.boards) {
      expect(captures.some((capture) => capture.file === section.file)).toBe(true);
      expect(html).toContain(`${section.label} · ${section.postings.length} postings`);
    }
    expect(view.boards.map((section) => section.board)).toEqual(['dice', 'builtin', 'wellfound']);
    expect(view.boards.map((section) => section.postings.length)).toEqual([17, 18, 18]);
  });

  it('orders each board freshest first by the posted date that board returned', () => {
    const dice = view.boards.find((section) => section.board === 'dice');
    expect(dice?.postings[0]?.postedLabel).toBe('1 day ago');

    // The rendered order matches the projection's order, not just some order. Titles repeat
    // across postings, so each one is found after the previous rather than at first occurrence.
    const start = html.indexOf('priceguard / jobs / dice');
    const end = html.indexOf('priceguard / jobs / builtin');
    const section = html.slice(start, end);
    let cursor = 0;
    for (const posting of dice?.postings ?? []) {
      const at = section.indexOf(posting.title, cursor);
      expect(at).toBeGreaterThan(-1);
      cursor = at + 1;
    }

    const wellfound = view.boards.find((section) => section.board === 'wellfound');
    const ages = wellfound?.postings.map((posting) => posting.ageDays) ?? [];
    const datedAges = ages.filter((age): age is number => age !== null);
    expect([...datedAges].sort((a, b) => a - b)).toEqual(datedAges);
  });

  it('lists postings without a date under their own label instead of dropping them', () => {
    const builtin = view.boards.find((section) => section.board === 'builtin');
    expect(builtin?.postings.filter((posting) => posting.ageDays === null)).toHaveLength(17);
    expect(html.match(/No posted date in the capture/g)).toHaveLength(1);
    // The one dated Built In row sits above the label; the seventeen undated ones sit below it.
    const datedAt = html.indexOf(builtin?.postings[0]?.title ?? '');
    const labelAt = html.indexOf('No posted date in the capture');
    expect(datedAt).toBeGreaterThan(-1);
    expect(datedAt).toBeLessThan(labelAt);
    expect(html).toContain('17 of 18 postings came back with no posted date');
  });

  it('names the committed envelopes and says nothing here is fetched live', () => {
    for (const capture of captures) {
      expect(html).toContain(capture.file);
      expect(html).toContain(capture.snapshotId);
    }
    expect(html).toContain('<code>fixtures/jobs</code>');
    expect(html).toContain('Nothing here is fetched live');
  });

  it('keeps an em dash off the page', () => {
    expect(html).not.toContain('—');
  });
});
