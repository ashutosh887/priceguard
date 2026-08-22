/**
 * The refresh: recompute the board, and hand back the board, not just a count.
 *
 * Deliberately not a scrape. A Bright Data run over three collectors takes about two minutes and a
 * serverless function is capped at sixty seconds, so an endpoint that claimed to scrape would time
 * out halfway and leave a half-ingested night behind. Capturing stays in `npm run capture` and the
 * nightly script, which is where a two-minute job belongs. Neither path here loads a retailer page,
 * so neither spends a credit.
 *
 * What this is for: the pages are rendered at build time from committed files, so between deploys
 * they cannot show a night that landed in the archive afterwards, and they cannot show a price
 * ageing past its freshness window either. This closes that gap without putting a database on the
 * render path.
 *
 * The first version returned six numbers and the page put them in a toast. The board on screen never
 * moved, which made "refresh" a claim rather than an action. So this returns the recomputed board as
 * data, trimmed to what the grid draws, and the page patches the cells it already rendered.
 *
 * Two stores can answer it. The archive when it is reachable, holding nights the repository does not;
 * the captures committed under `fixtures/live/` when it is not. Which one answered is in the reply,
 * because a page that says "refreshed" had better say refreshed from where.
 */

// Straight from the projection, not through `../board/index.js`. The barrel re-exports
// `renderBoard`, which imports the site's page components, which pulled the entire static-site
// renderer into a serverless function and failed to resolve there. An endpoint should import the
// one function it calls.
import { formatMoney } from '../board/money.js';
import { projectBoard } from '../board/project.js';
import type { BoardCell, BoardRow, BoardTotals, BoardView, CellState } from '../board/types.js';
import type { Snapshot } from '../core/types.js';
import {
  archiveConfigured,
  describeFailure,
  openArchive,
  readFixtureSnapshots,
  readLock,
  REFRESH_INTERVAL_MS,
  takeRefreshLock,
  UNCONFIGURED_REASON,
  type ArchiveHealth,
  type LiveSource,
} from './status.js';

/** Captures per collector to pull from the archive. Enough for a baseline and an overnight look. */
const WINDOW = 12;

/** Below this the gap between two retailers is rounding, not a decision. Same as the grid uses. */
const MEANINGFUL_GAP_PCT = 1;

export interface RefreshDenied {
  ok: false;
  reason: 'rate-limited';
  retryAfterMs: number;
  lastRefreshedAt: string;
  message: string;
}

export interface RefreshDone {
  ok: true;
  /** Which store this was recomputed from. */
  source: LiveSource;
  archive: ArchiveHealth;
  /** Why the archive was not used, when it was not. `null` when it was. */
  reason: string | null;
  refreshedAt: string;
  /** What moved, so the caller can say something specific rather than "done". */
  captures: number;
  collectors: number;
  newestCapturedAt: string | null;
  skus: number;
  pricesConfirmed: number;
  pricesTotal: number;
  changedCells: number;
  /** `null` on the fixtures path, which takes no lock. */
  nextRefreshAllowedAt: string | null;
  limited: boolean;
  /** The recomputed board, trimmed to what the grid draws. */
  board: BoardPatch;
}

export type RefreshResult = RefreshDone | RefreshDenied;

// ---------------------------------------------------------------------------
// The board, trimmed to what the grid draws
// ---------------------------------------------------------------------------

/**
 * One price cell, as the grid prints it.
 *
 * Every string here is already formatted, by the same functions the renderer uses. The page does no
 * arithmetic on a price and no currency formatting: a second implementation of Indian digit grouping
 * in browser JavaScript is exactly the kind of drift that makes a live number disagree with a
 * committed one.
 */
export interface PatchCell {
  retailer: string;
  state: CellState;
  tracked: boolean;
  price: number | null;
  /** `₹84,990`, or the no-value dash. What the loud line in the cell says. */
  priceLabel: string;
  /** `confirmed 02:14 today`. What the quiet line under it says. */
  confirmedLabel: string;
  stampLabel: string;
  /** True when this price differs from the one confirmed before it, in the window. */
  changed: boolean;
  previousPrice: number | null;
  /** Signed whole percent against the previous confirmed price. `null` unless it changed. */
  movePct: number | null;
  /** `▼6%` against your own price, when there is an own price and they undercut it. */
  deltaLabel: string | null;
  cheapest: boolean;
}

export interface PatchRow {
  sku: string;
  /** How many retailers returned a price for this SKU. */
  priced: number;
  /** Retailer id, so the page can read the display name off its own column header. */
  cheapestRetailer: string | null;
  /** `−₹4,000 · 5%`, or `level at all 3`. `null` when fewer than two retailers priced the row. */
  gapLabel: string | null;
  /** `only one retailer stocks it`, `no price anywhere`. `null` when there is a gap to print. */
  note: string | null;
  /** True when the gap is a full percent or more: the number the grid prints in the danger ink. */
  worthActing: boolean;
  cells: PatchCell[];
}

/** One counter in the strip above the board, keyed by the `data-stat` the page rendered. */
export interface PatchStat {
  key: string;
  value: string;
  unit: string | null;
  verdict: 'good' | 'bad' | 'quiet' | 'none';
}

export interface BoardPatch {
  asOf: string;
  latestCapturedAt: string;
  runIsStale: boolean;
  freshWithinHours: number;
  retailers: string[];
  totals: BoardTotals;
  /** The left of the surface bar: `21 SKUs · 3 retailers`. */
  surfacePath: string;
  /** The right of it: `confirmed 02:14 UTC`. */
  surfaceMeta: string;
  stats: PatchStat[];
  rows: PatchRow[];
}

// ---------------------------------------------------------------------------
// The two paths
// ---------------------------------------------------------------------------

/**
 * The one entry point the refresh endpoint calls.
 *
 * The archive first, and its rate limit is honoured to the letter: a `rate-limited` answer comes
 * straight back, it is never quietly served from the fixtures instead. Falling back on a *refusal*
 * would turn the shared hour into a suggestion. Falling back on the cluster being unreachable is
 * different, and is what this does.
 */
export async function refreshLive(now: Date = new Date()): Promise<RefreshResult> {
  if (!archiveConfigured()) return refreshFromFixtures(now, 'unconfigured', UNCONFIGURED_REASON);

  let archive: Awaited<ReturnType<typeof openArchive>>;
  try {
    archive = await openArchive();
  } catch (error) {
    return refreshFromFixtures(now, 'unavailable', describeFailure(error));
  }

  try {
    return await refreshFromArchive(archive, now);
  } catch (error) {
    return refreshFromFixtures(now, 'unavailable', describeFailure(error));
  } finally {
    // A close that throws must not turn a good answer into a 503.
    await archive.close().catch(() => undefined);
  }
}

/** The archive path: take the hour-long lock, then recompute from the freshest nights it holds. */
export async function refreshFromArchive(
  archive: Awaited<ReturnType<typeof openArchive>>,
  now: Date,
): Promise<RefreshResult> {
  const lock = await takeRefreshLock(archive, now);
  if (!lock.taken) {
    const minutes = Math.ceil(lock.retryAfterMs / 60000);
    return {
      ok: false,
      reason: 'rate-limited',
      retryAfterMs: lock.retryAfterMs,
      lastRefreshedAt: lock.lastRefreshedAt,
      message: `Already refreshed within the hour. Next one in ${minutes} minute${
        minutes === 1 ? '' : 's'
      }.`,
    };
  }

  const collectors = await archive.collectorIds();
  const snapshots: Snapshot[] = (
    await Promise.all(collectors.map((id) => archive.recent(id, WINDOW)))
  ).flat();

  return done({
    source: 'archive',
    archive: 'ready',
    reason: null,
    now,
    snapshots,
    collectors: collectors.length,
    nextRefreshAllowedAt: new Date(now.getTime() + REFRESH_INTERVAL_MS).toISOString(),
    limited: true,
  });
}

/**
 * The fixtures path: recompute from the captures committed in the repository.
 *
 * Not rate limited, and the panel says why: this reads files bundled with the function, so there is
 * no shared resource to protect and nothing to spend. It is still worth running. The board was
 * rendered at deploy time and the projection is a function of the clock as well as the captures, so
 * a price that has aged past its freshness window since the deploy goes stale here and says so.
 */
export async function refreshFromFixtures(
  now: Date,
  archive: ArchiveHealth,
  reason: string,
): Promise<RefreshResult> {
  const snapshots = await readFixtureSnapshots();
  const collectors = new Set(snapshots.map((snapshot) => snapshot.collectorId));

  return done({
    source: 'fixtures',
    archive,
    reason,
    now,
    snapshots,
    collectors: collectors.size,
    nextRefreshAllowedAt: null,
    limited: false,
  });
}

function done(input: {
  source: LiveSource;
  archive: ArchiveHealth;
  reason: string | null;
  now: Date;
  snapshots: Snapshot[];
  collectors: number;
  nextRefreshAllowedAt: string | null;
  limited: boolean;
}): RefreshDone {
  const view: BoardView = projectBoard({ snapshots: input.snapshots, asOf: input.now });
  const changed = view.rows.reduce(
    (total, row) => total + row.cells.filter((cell) => cell.changed).length,
    0,
  );

  return {
    ok: true,
    source: input.source,
    archive: input.archive,
    reason: input.reason,
    refreshedAt: input.now.toISOString(),
    captures: input.snapshots.length,
    collectors: input.collectors,
    newestCapturedAt: view.latestCapturedAt,
    skus: view.rows.length,
    pricesConfirmed: view.totals.reconfirmed,
    pricesTotal: view.totals.cells,
    changedCells: changed,
    nextRefreshAllowedAt: input.nextRefreshAllowedAt,
    limited: input.limited,
    board: patchOf(view),
  };
}

// ---------------------------------------------------------------------------
// The projection the page patches itself from
// ---------------------------------------------------------------------------

/**
 * The board, reduced to the strings and flags the grid prints.
 *
 * The comparison arithmetic here, cheapest retailer, gap to the dearest, is the same subtraction
 * `src/site/pages/board.tsx` does. It is repeated rather than imported because that module imports
 * `react-dom/server`, a devDependency, and pulling it into a serverless function is the failure the
 * commit above this one was about. Repeating six lines of `Math.min` is the cheaper of the two
 * mistakes, and both sides read from the same `BoardView`, so neither can invent a price.
 */
export function patchOf(view: BoardView): BoardPatch {
  const captured = new Date(view.latestCapturedAt);
  const rows = view.rows.map(patchRow);

  const actionable = rows.filter((row) => row.worthActing);
  const widest = view.rows.reduce((most, row) => Math.max(most, gapOf(row).gap ?? 0), 0);

  return {
    asOf: view.asOf,
    latestCapturedAt: view.latestCapturedAt,
    runIsStale: view.runIsStale,
    freshWithinHours: view.freshWithinHours,
    retailers: [...view.retailers],
    totals: view.totals,
    surfacePath: `${view.rows.length} SKUs · ${view.retailers.length} retailers`,
    surfaceMeta: `confirmed ${clock(captured)} UTC`,
    stats: [
      {
        key: 'gap-rows',
        value: `${actionable.length}`,
        unit: `of ${view.rows.length}`,
        verdict: actionable.length > 0 ? 'bad' : 'none',
      },
      {
        key: 'widest-gap',
        value: formatMoney(widest === 0 ? null : widest, 'INR'),
        unit: null,
        verdict: widest > 0 ? 'bad' : 'none',
      },
      {
        key: 'confirmed',
        value: `${view.totals.reconfirmed}`,
        unit: `of ${view.totals.cells} prices`,
        verdict: 'none',
      },
      {
        key: 'moved',
        value: `${view.totals.moved}`,
        unit: 'prices',
        verdict: 'none',
      },
      {
        key: 'never-priced',
        value: `${view.totals.neverConfirmed}`,
        unit: 'pages',
        verdict: view.totals.neverConfirmed > 0 ? 'bad' : 'none',
      },
      { key: 'untracked', value: `${view.totals.untracked}`, unit: 'gaps', verdict: 'none' },
    ],
    rows,
  };
}

function patchRow(row: BoardRow): PatchRow {
  const { cheapest, gap, gapPct, priced } = gapOf(row);
  const worthActing = (gapPct ?? 0) >= MEANINGFUL_GAP_PCT;

  return {
    sku: row.sku,
    priced,
    cheapestRetailer: cheapest === null || priced < 2 ? null : cheapest.retailer,
    gapLabel:
      cheapest === null || priced < 2
        ? null
        : gap === 0
          ? `level at all ${priced}`
          : `−${formatMoney(gap, 'INR')} · ${gapPct}%`,
    note:
      cheapest === null || priced < 2
        ? priced === 1
          ? 'only one retailer stocks it'
          : 'no price anywhere'
        : null,
    worthActing,
    cells: row.cells.map((cell) => patchCell(cell, cheapest, priced)),
  };
}

function patchCell(cell: BoardCell, cheapest: BoardCell | null, priced: number): PatchCell {
  const moved =
    cell.changed && cell.price !== null && cell.previousPrice !== null && cell.previousPrice !== 0;

  return {
    retailer: cell.retailer,
    state: cell.state,
    tracked: cell.tracked,
    price: cell.price,
    priceLabel: cell.priceLabel,
    confirmedLabel: cell.confirmedLabel,
    stampLabel: cell.stampLabel,
    changed: cell.changed,
    previousPrice: cell.previousPrice,
    movePct: moved
      ? Math.round((((cell.price ?? 0) - (cell.previousPrice ?? 0)) / (cell.previousPrice ?? 1)) * 100)
      : null,
    deltaLabel:
      cell.delta !== null && cell.delta.direction === 'below' ? `▼${cell.delta.pct}%` : null,
    cheapest: cheapest !== null && cheapest.retailer === cell.retailer && priced > 1,
  };
}

/** Cheapest, dearest and the distance between them. The grid's own comparison, verbatim. */
function gapOf(row: BoardRow): {
  cheapest: BoardCell | null;
  gap: number | null;
  gapPct: number | null;
  priced: number;
} {
  const priced = row.cells.filter((cell) => cell.price !== null);
  const sorted = [...priced].sort((a, b) => (a.price ?? 0) - (b.price ?? 0));
  const cheapest = sorted[0] ?? null;
  const dearest = sorted[sorted.length - 1] ?? null;

  const low = cheapest?.price ?? null;
  const high = dearest?.price ?? null;
  const gap = low === null || high === null || sorted.length < 2 ? null : high - low;

  return {
    cheapest,
    gap,
    gapPct: gap === null || low === null || low === 0 ? null : Math.round((gap / low) * 100),
    priced: priced.length,
  };
}

/** `02:14`. The surface bar prints the capture time and nothing else. */
function clock(at: Date): string {
  return `${String(at.getUTCHours()).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')}`;
}

/** Exported for the status endpoint, so both share one definition of "when was the last one". */
export { readLock };
