/**
 * The refresh: take the hour-long lock, then recompute the board from what the archive holds.
 *
 * Deliberately not a scrape. A Bright Data run over three collectors takes about two minutes and a
 * serverless function is capped at sixty seconds, so an endpoint that claimed to scrape would time
 * out halfway and leave a half-ingested night behind. Capturing stays in `npm run capture` and the
 * nightly script, which is where a two-minute job belongs.
 *
 * What this is for: the pages are rendered at build time from committed files, so between deploys
 * they cannot show a night that landed in the archive afterwards. This closes that gap without
 * putting a database on the render path. The board a visitor sees stays a pure function of the
 * repository; the numbers this returns are labelled as coming from the store, with the time they
 * were taken.
 */

// Straight from the projection, not through `../board/index.js`. The barrel re-exports
// `renderBoard`, which imports the site's page components, which pulled the entire static-site
// renderer into a serverless function and failed to resolve there. An endpoint should import the
// one function it calls.
import { projectBoard } from '../board/project.js';
import type { BoardView } from '../board/types.js';
import type { Snapshot } from '../core/types.js';
import { openArchive, readLock, REFRESH_INTERVAL_MS, takeRefreshLock } from './status.js';

/** Captures per collector to pull. Enough for a baseline and an overnight comparison. */
const WINDOW = 12;

export interface RefreshDenied {
  ok: false;
  reason: 'rate-limited';
  retryAfterMs: number;
  lastRefreshedAt: string;
  message: string;
}

export interface RefreshDone {
  ok: true;
  refreshedAt: string;
  /** What moved, so the caller can say something specific rather than "done". */
  captures: number;
  collectors: number;
  newestCapturedAt: string | null;
  skus: number;
  pricesConfirmed: number;
  pricesTotal: number;
  changedCells: number;
  nextRefreshAllowedAt: string;
}

export async function refreshFromArchive(now: Date = new Date()): Promise<RefreshDone | RefreshDenied> {
  const archive = await openArchive();
  try {
    return await run(archive, now);
  } finally {
    await archive.close();
  }
}

async function run(
  archive: Awaited<ReturnType<typeof openArchive>>,
  now: Date,
): Promise<RefreshDone | RefreshDenied> {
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

  {
    const collectors = await archive.collectorIds();
    const snapshots: Snapshot[] = (
      await Promise.all(collectors.map((id) => archive.recent(id, WINDOW)))
    ).flat();

    const view: BoardView = projectBoard({ snapshots, asOf: now });
    const changed = view.rows.reduce(
      (total, row) => total + row.cells.filter((cell) => cell.changed).length,
      0,
    );

    return {
      ok: true,
      refreshedAt: now.toISOString(),
      captures: snapshots.length,
      collectors: collectors.length,
      newestCapturedAt: view.latestCapturedAt,
      skus: view.rows.length,
      pricesConfirmed: view.totals.fresh,
      pricesTotal: view.totals.cells,
      changedCells: changed,
      nextRefreshAllowedAt: new Date(now.getTime() + REFRESH_INTERVAL_MS).toISOString(),
    };
  }
}

/** Exported for the status endpoint, so both share one definition of "when was the last one". */
export { readLock };
