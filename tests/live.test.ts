/**
 * The live control: the one request-time surface this site has, and the two stores behind it.
 *
 * Three properties are asserted here, and all three are regressions that reached production.
 *
 * 1. **`/api/status` always answers.** It used to throw when `MONGODB_URI` was unset or the cluster
 *    refused the connection, the endpoint turned that into a 503, and the page's script took its
 *    failure branch: control hidden, error toast, every visitor, every load. So the fallback to the
 *    captures committed under `fixtures/live/` is tested with the environment variable deliberately
 *    cleared, which is exactly the deployed condition while the Atlas access list is closed.
 * 2. **A refresh returns the board, not a summary.** The endpoint used to hand back six numbers that
 *    landed in a toast while the grid on screen stayed exactly as the deploy rendered it. The patch
 *    it returns now is asserted to carry every string the grid draws, and to agree cell for cell
 *    with the markup `renderBoard` produces, so applying it to an unchanged board is a no-op rather
 *    than a scramble.
 * 3. **The client never hides its own control.** Asserted against the script's source, because the
 *    script is a string in this repository and there is no browser in this suite. Crude, and it
 *    catches the exact line that caused the outage.
 *
 * Nothing here opens a network connection. The archive path is driven through `createMemoryArchive`,
 * which is how the rate limit gets tested without a cluster.
 */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import { createMemoryArchive } from '../src/archive/index.js';
import { renderBoard } from '../src/board/index.js';
import { projectBoard } from '../src/board/project.js';
import type { BoardView } from '../src/board/types.js';
import { loadSeedOwnPrices, patchOf, refreshFromArchive, refreshLive } from '../src/live/refresh.js';
import {
  readFixtureSnapshots,
  readLiveStatus,
  resolveFixtureStore,
  REFRESH_INTERVAL_MS,
} from '../src/live/status.js';
import { CLIENT_SOURCE } from '../src/site/client.js';

const REPO = path.join(path.dirname(new URL(import.meta.url).pathname), '..');

/** The deployed condition while the Atlas access list is closed. */
beforeEach(() => {
  delete process.env['MONGODB_URI'];
  delete process.env['MONGODB_DB'];
  delete process.env['PRICEGUARD_FIXTURES'];
});

async function fixtureView(): Promise<BoardView> {
  return projectBoard({ snapshots: await readFixtureSnapshots(), asOf: new Date() });
}

/** The view the build actually renders: the same captures with the committed own-price book. */
async function fixtureViewWithOwnPrices(): Promise<BoardView> {
  return projectBoard({
    snapshots: await readFixtureSnapshots(),
    asOf: new Date(),
    ownPrices: await loadSeedOwnPrices(),
  });
}

/** One row's markup, cut at the next row rather than at a fixed width. */
function rowSlice(html: string, sku: string): string {
  const start = html.indexOf(`data-sku="${sku}"`);
  expect(start, `no row rendered for ${sku}`).toBeGreaterThan(-1);
  const next = html.indexOf('data-sku="', start + 10);
  return html.slice(start, next === -1 ? html.length : next);
}

describe('the committed captures, read from inside the function', () => {
  it('finds fixtures/live without being told where the repository is', async () => {
    const store = await resolveFixtureStore();
    expect(store).not.toBeNull();
    expect(path.basename(store as string)).toBe('live');
    // Three collectors, one per retailer, which is the shape every other test assumes.
    expect((await readdir(store as string)).filter((name) => name.startsWith('c_'))).toHaveLength(3);
  });

  it('honours PRICEGUARD_FIXTURES, so the store can be pointed somewhere else', async () => {
    process.env['PRICEGUARD_FIXTURES'] = path.join(REPO, 'fixtures', 'snapshots');
    expect(await resolveFixtureStore()).toBe(path.join(REPO, 'fixtures', 'snapshots'));
  });

  it('reads every committed capture, oldest first', async () => {
    const snapshots = await readFixtureSnapshots();
    expect(snapshots.length).toBeGreaterThan(0);
    const times = snapshots.map((snapshot) => snapshot.capturedAt);
    expect([...times].sort()).toEqual(times);
    expect(new Set(snapshots.map((snapshot) => snapshot.collectorId)).size).toBe(3);
  });

  it('answers with an empty store rather than throwing when the directory is absent', async () => {
    process.env['PRICEGUARD_FIXTURES'] = path.join(REPO, 'fixtures', 'no-such-store');
    expect(await readFixtureSnapshots()).toEqual([]);
  });
});

describe('GET /api/status with no archive configured', () => {
  it('answers, and says which store answered', async () => {
    const status = await readLiveStatus();

    expect(status.ok).toBe(true);
    expect(status.source).toBe('fixtures');
    expect(status.archive).toBe('unconfigured');
    expect(status.reason).toContain('MONGODB_URI');
    expect(status.captures).toBeGreaterThan(0);
    expect(status.collectors).toBe(3);
    expect(status.newestCapturedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('does not rate limit the path that reads files and spends nothing', async () => {
    const status = await readLiveStatus();

    // No shared resource, no credit, no lock. A limit here would protect nothing.
    expect(status.limited).toBe(false);
    expect(status.canRefreshNow).toBe(true);
    expect(status.lastRefreshedAt).toBeNull();
    expect(status.nextRefreshAllowedAt).toBeNull();
  });

  it('reports a cluster it cannot reach as a field, never as a thrown error', async () => {
    // A URI that parses and cannot connect. `serverSelectionTimeoutMS` keeps the driver from
    // spending thirty seconds on it, and the whole point is that this resolves rather than rejects.
    process.env['MONGODB_URI'] =
      'mongodb://127.0.0.1:1/priceguard?serverSelectionTimeoutMS=250&connectTimeoutMS=250';

    const status = await readLiveStatus();

    expect(status.ok).toBe(true);
    expect(status.archive).toBe('unavailable');
    expect(status.source).toBe('fixtures');
    expect(typeof status.reason).toBe('string');
    // Whatever the driver said, it is one line a person can read, not a topology dump.
    expect(status.reason).not.toContain('\n');
    expect(status.captures).toBeGreaterThan(0);
  }, 20000);
});

describe('POST /api/refresh with no archive configured', () => {
  it('recomputes the board from the committed captures', async () => {
    const result = await refreshLive();
    if (!result.ok) throw new Error('the fixtures path must never rate limit');

    expect(result.source).toBe('fixtures');
    expect(result.archive).toBe('unconfigured');
    expect(result.limited).toBe(false);
    expect(result.nextRefreshAllowedAt).toBeNull();
    expect(result.captures).toBeGreaterThan(0);
    expect(result.skus).toBe(result.board.rows.length);
    expect(result.pricesTotal).toBe(result.board.totals.cells);
  });

  it('carries every string the grid draws', async () => {
    const result = await refreshLive();
    if (!result.ok) throw new Error('expected a board');
    const { board } = result;

    expect(board.surfacePath).toMatch(/^\d+ SKUs · \d+ retailers$/);
    expect(board.surfaceMeta).toMatch(/^confirmed \d{2}:\d{2} UTC$/);
    expect(board.stats.map((stat) => stat.key)).toEqual([
      'gap-rows',
      'widest-gap',
      'confirmed',
      'moved',
      'never-priced',
      'untracked',
    ]);

    for (const row of board.rows) {
      expect(row.sku).not.toBe('');
      expect(row.cells).toHaveLength(board.retailers.length);
      expect(typeof row.ownLabel).toBe('string');
      expect(row.own === null || typeof row.own === 'number').toBe(true);
      expect(typeof row.undercut).toBe('boolean');
      expect(
        row.gapLabel === null || (typeof row.gapLabel === 'string' && row.gapLabel !== ''),
      ).toBe(true);
      for (const cell of row.cells) {
        // Everything the client writes into the DOM, present on every cell. A missing field would
        // read as `undefined` in a text node, which is a visible defect on a price board.
        expect(typeof cell.priceLabel).toBe('string');
        expect(typeof cell.confirmedLabel).toBe('string');
        expect(typeof cell.stampLabel).toBe('string');
        expect(['fresh', 'stale', 'missing']).toContain(cell.state);
        expect(typeof cell.tracked).toBe('boolean');
        expect(typeof cell.changed).toBe('boolean');
        expect(typeof cell.cheapest).toBe('boolean');
        expect(cell.movePct === null || typeof cell.movePct === 'number').toBe(true);
        expect(cell.deltaLabel === null || typeof cell.deltaLabel === 'string').toBe(true);
      }
    }

    // The frame references a real row and a real retailer, and says by how much when it names one.
    const frame = board.frame;
    if (frame !== null) {
      const row = board.rows.find((candidate) => candidate.sku === frame.sku);
      expect(row).toBeDefined();
      if (frame.mover === null) {
        expect(frame.moveSentence).toBeNull();
      } else {
        expect(row?.cells.some((cell) => cell.retailer === frame.mover)).toBe(true);
        expect(frame.moveSentence).toMatch(/^(Down|Up) .+ from .+ overnight\.$/);
      }
    }
  });

  it('carries the own prices the build rendered, so a patch cannot disagree with the page', async () => {
    const result = await refreshLive();
    if (!result.ok) throw new Error('expected a board');

    const view = await fixtureViewWithOwnPrices();
    const html = renderBoard(view, { live: true });
    const withOwn = result.board.rows.filter((row) => row.own !== null);
    expect(withOwn.length).toBeGreaterThan(15);

    let undercut = 0;
    for (const row of withOwn) {
      const markup = rowSlice(html, row.sku);
      // The Yours cell: the payload string must be byte-identical to what the build printed.
      const own = /<span[^>]*data-own-price="true">([^<]*)<\/span>/.exec(markup);
      expect(own, `no Yours cell rendered for ${row.sku}`).not.toBeNull();
      expect(decode(own?.[1] ?? '')).toBe(row.ownLabel);

      // The gap column is patched too; both sides must print the same string there as well.
      const gap = /<span[^>]*data-verdict-gap="true"[^>]*>([^<]*)<\/span>/.exec(markup);
      if (row.gapLabel !== null && gap !== null) {
        expect(decode(gap[1] ?? '')).toBe(row.gapLabel);
      }
      if (row.undercut) undercut += 1;
    }
    expect(undercut).toBeGreaterThan(0);
  });

  it('is repeatable, because nothing is being protected from a second call', async () => {
    const first = await refreshLive();
    const second = await refreshLive();
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
  });
});

describe('a store with nothing in it', () => {
  /**
   * The deployed failure this is here for: `includeFiles` in `vercel.json` was written as two
   * semicolon-separated globs, Vercel read that as one glob matching nothing, and the function that
   * falls back to the committed captures shipped without them. `projectBoard` threw its CLI sentence
   * about `--root`, the endpoint turned it into a 500, and the visitor got a modal reading
   * "The refresh failed. No captures to project. Run the collector, or point --root at a store that
   * has one." The glob is fixed; an empty store must still degrade into a sentence about the
   * deployment rather than an error about a flag nobody can pass.
   */
  it('answers with no-captures rather than throwing the CLI error', async () => {
    process.env['PRICEGUARD_FIXTURES'] = path.join(REPO, 'fixtures', 'no-such-store');
    const result = await refreshLive();

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('no-captures');
    if (result.reason !== 'no-captures') return;
    expect(result.source).toBe('fixtures');
    expect(result.message).not.toContain('--root');
    expect(result.message).toContain('committed captures');
  });

  it('says so for a reachable archive that holds nothing, and still spends the hour', async () => {
    const archive = createMemoryArchive({ seed: [] });
    const result = await refreshFromArchive(archive, new Date('2026-08-20T14:00:00.000Z'));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('no-captures');
    if (result.reason !== 'no-captures') return;
    expect(result.source).toBe('archive');
    expect(result.archive).toBe('ready');
  });

  it('is a warning in the page, not an error toast', () => {
    expect(CLIENT_SOURCE).toContain("b.reason === 'no-captures'");
    expect(CLIENT_SOURCE).toContain("toast('warn', 'Nothing to recompute'");
  });
});

describe('the patch agrees with the markup the build rendered', () => {
  it('names one cell per rendered cell, with the same two strings in it', async () => {
    const view = await fixtureView();
    const html = renderBoard(view, { live: true });
    const board = patchOf(view);

    let compared = 0;
    for (const row of board.rows) {
      const start = html.indexOf(`data-sku="${row.sku}"`);
      expect(start, `no row rendered for ${row.sku}`).toBeGreaterThan(-1);
      const next = html.indexOf('data-sku="', start + 10);
      const rowHtml = html.slice(start, next === -1 ? html.length : next);

      for (const cell of row.cells) {
        const at = rowHtml.indexOf(`data-retailer="${cell.retailer}"`);
        expect(at, `no cell rendered for ${row.sku}/${cell.retailer}`).toBeGreaterThan(-1);
        const cellHtml = bounded(rowHtml, at);

        const price = /<span data-cell-price="true">([^<]*)<\/span>/.exec(cellHtml);
        // A cell nobody tracks is rendered deliberately blank and has nothing to patch.
        if (price === null) {
          expect(cell.tracked).toBe(false);
          continue;
        }
        compared += 1;
        const expected = cell.state === 'missing' && cell.tracked ? 'no price' : cell.priceLabel;
        expect(decode(price[1] ?? '')).toBe(expected);

        const confirmed = /<span data-cell-confirmed="true">([^<]*)<\/span>/.exec(cellHtml);
        expect(decode(confirmed?.[1] ?? '')).toBe(cell.stampLabel);
      }
    }
    expect(compared).toBeGreaterThan(50);
  });

  it('names the cheapest retailer by an id the page can look the label up by', async () => {
    const view = await fixtureView();
    const html = renderBoard(view, { live: true });
    const board = patchOf(view);

    for (const retailer of board.retailers) {
      expect(html).toContain(`data-retailer-head="${retailer}"`);
    }
    for (const row of board.rows) {
      if (row.cheapestRetailer === null) continue;
      expect(board.retailers).toContain(row.cheapestRetailer);
    }
  });

  it('gives the board page a patchable surface bar and leaves every other one alone', async () => {
    const view = await fixtureView();
    // The board page's bar holds the board's own totals, so a recompute has to rewrite it.
    expect(renderBoard(view, { live: true })).toContain('data-surface-path');
    // `npm run board` has no endpoint behind it, so nothing on it claims to be live.
    expect(renderBoard(view)).not.toContain('data-surface-path');
  });
});

describe('the archive path keeps its hour', () => {
  it('recomputes once and then refuses for an hour, with the reason and the wait', async () => {
    const archive = createMemoryArchive({ seed: await readFixtureSnapshots() });
    const now = new Date('2026-08-20T14:00:00.000Z');

    const first = await refreshFromArchive(archive, now);
    if (!first.ok) throw new Error('the first call must be allowed');
    expect(first.source).toBe('archive');
    expect(first.limited).toBe(true);
    expect(first.nextRefreshAllowedAt).toBe(
      new Date(now.getTime() + REFRESH_INTERVAL_MS).toISOString(),
    );
    expect(first.board.rows.length).toBeGreaterThan(0);

    const second = await refreshFromArchive(archive, new Date(now.getTime() + 60_000));
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.reason).toBe('rate-limited');
    if (second.reason !== 'rate-limited') return;
    expect(second.message).toContain('Already refreshed within the hour');
    expect(second.retryAfterMs).toBeGreaterThan(0);
  });

  it('allows the next one once the hour is up', async () => {
    const archive = createMemoryArchive({ seed: await readFixtureSnapshots() });
    const now = new Date('2026-08-20T14:00:00.000Z');

    await refreshFromArchive(archive, now);
    const later = await refreshFromArchive(archive, new Date(now.getTime() + REFRESH_INTERVAL_MS + 1));
    expect(later.ok).toBe(true);
  });
});

describe('the client script', () => {
  it('never hides the control, whatever the archive says', () => {
    // The line that caused the outage: `if (button) button.hidden = true;` in the status handler's
    // failure branch. Nothing in this script may set it again.
    expect(CLIENT_SOURCE).not.toMatch(/hidden\s*=\s*true/);
    expect(CLIENT_SOURCE).toContain('button.hidden = false');
  });

  it('reveals the control before it asks the endpoint anything', () => {
    // Order matters: the button's visibility must not depend on a request, so the reveal has to
    // come before the first fetch in the file.
    const reveal = CLIENT_SOURCE.indexOf('if (button) button.hidden = false;');
    const firstFetch = CLIENT_SOURCE.indexOf("fetch('/api/");
    expect(reveal).toBeGreaterThan(-1);
    expect(reveal).toBeLessThan(firstFetch);
  });

  it('does not toast when a request nobody asked for fails', () => {
    // The status read happens on page load. Its failure branch may write a sentence into the panel
    // and may not interrupt anybody, because the visitor did not ask for it.
    const statusCatch = between(CLIENT_SOURCE, 'function loadStatus()', 'function rowsOnPage()');
    expect(statusCatch).toContain('.catch(');
    expect(statusCatch).not.toContain("toast('error'");
    // The refresh is the opposite case: the visitor pressed a button, so a failure is reported.
    expect(between(CLIENT_SOURCE, 'function trigger()', 'the confirm step')).toContain(
      "toast('error'",
    );
  });

  it('never says refreshed when nothing moved', () => {
    const report = between(CLIENT_SOURCE, 'function reportRefresh(', 'function trigger()');
    expect(report).toContain("'Nothing moved'");
    // And the honest branch still says what it read, so a visitor knows the click worked.
    expect(report).toContain('recomputed the board');
  });

  it('patches whatever rows the page rendered, and does not assume the full grid', () => {
    // The landing page shows four of twenty-one rows. A SKU with no row in the DOM is skipped, not
    // an exception, which is what lets one script serve both pages.
    expect(CLIENT_SOURCE).toContain('if (!els) continue;');
    expect(CLIENT_SOURCE).toContain("document.querySelectorAll('[data-sku]')");
  });

  it('writes the own-price column and the overnight frame when it patches', () => {
    const own = between(CLIENT_SOURCE, 'function patchOwnColumn(', 'function patchFrame(');
    expect(own).toContain('[data-own-price]');
    expect(own).toContain('row.ownLabel');
    // An own price absent from the payload never blanks a rendered one.
    expect(own).toContain('row.own === null');

    const frame = between(CLIENT_SOURCE, 'function patchFrame(', 'function patchStats(');
    for (const handle of [
      '[data-frame]',
      '[data-frame-own]',
      '[data-frame-undercut]',
      '[data-frame-own-note]',
      '[data-frame-retailer]',
      '[data-frame-price]',
      '[data-frame-stamp]',
      '[data-frame-move]',
      '[data-frame-sentence]',
      'not sold here',
    ]) {
      expect(frame).toContain(handle);
    }
    // A different headline mover changes what the frame is, and that is reported rather than faked.
    expect(frame).toContain('reshaped += 1');
  });

  it('looks for nothing the board page does not render', async () => {
    // The script and the renderer agree by convention, and a convention with no test is a rename
    // waiting to break in production only. Every data attribute the script queries has to exist in
    // the markup the build writes. Rendered with the own-price book, which is how the deployed
    // page is built: that is where the Yours column exists at all.
    const html = renderBoard(await fixtureViewWithOwnPrices(), { live: true });

    // Attributes the script sets rather than finds, so the page has no reason to carry them.
    const written = new Set(['data-cell-updated']);
    // Attributes the renderer writes only in a data state the committed captures do not produce.
    // Every SKU here is stocked by at least two retailers, so no row prints the "not enough to
    // compare" note; and the frame's headline row happens not to be an undercut one. Both are
    // checked against the renderer, which is where they have to exist.
    const conditional = new Set(['data-verdict-note', 'data-frame-undercut']);
    const renderer = await readFile(path.join(REPO, 'src/site/pages/board.tsx'), 'utf8');

    const queried = new Set(
      [...CLIENT_SOURCE.matchAll(/\[(data-[a-z-]+)/g)].map((match) => match[1] as string),
    );
    expect(queried.size).toBeGreaterThan(15);

    const missing = [...queried].filter(
      (name) =>
        !written.has(name) &&
        !(conditional.has(name) ? renderer.includes(name) : html.includes(name)),
    );
    expect(missing).toEqual([]);
  });

  it('spells out that a recompute costs no Bright Data credit', () => {
    expect(CLIENT_SOURCE).toContain('spends no Bright Data credits');
    // And it never claims to scrape, which is the one thing neither endpoint does.
    expect(CLIENT_SOURCE).not.toMatch(/running the scraper now|starting a run/i);
  });

  it('uses no em dash, in any string a visitor reads', async () => {
    // The owner's standing rule. Checked here because the copy in this script is the copy a
    // visitor reads, and it is a string in a source file rather than markup in a component.
    // Written as a codepoint so that grepping the repository for the character itself, which is
    // how the rule is actually checked, does not report this test.
    const emDash = String.fromCodePoint(0x2014);
    expect(CLIENT_SOURCE).not.toContain(emDash);
    for (const file of ['src/site/shell.tsx', 'src/live/status.ts', 'src/live/refresh.ts']) {
      expect(await readFile(path.join(REPO, file), 'utf8')).not.toContain(emDash);
    }
  });
});

// ---------------------------------------------------------------------------
// Small helpers, so a regex bug in a test cannot read as a defect in the board
// ---------------------------------------------------------------------------

/** One cell's markup, cut at the next cell rather than at a fixed width. */
function bounded(rowHtml: string, at: number): string {
  const after = rowHtml.slice(at + 'data-retailer="'.length);
  const stops = [after.indexOf('data-retailer="'), after.indexOf('data-verdict=')].filter(
    (index) => index !== -1,
  );
  return stops.length === 0 ? after : after.slice(0, Math.min(...stops));
}

function between(source: string, from: string, to: string): string {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + 1);
  return source.slice(start, end === -1 ? source.length : end);
}

/** The handful of entities `renderToStaticMarkup` writes into a price or a timestamp. */
function decode(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}
