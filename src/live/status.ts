/**
 * The live read, and the hour-long lock, both in MongoDB.
 *
 * This module is the only thing on the site that talks to a database at request time, and it is
 * deliberately not reachable from the build: `theBuildNeverReachesTheArchive` walks the import graph
 * from `src/cli/site.ts` and fails the repo if it lands under `src/archive/`. The serverless
 * functions under `api/` are a separate entry point, so the guarantee that the deployed pages are a
 * pure function of committed files still holds. What changes is that one control on the page can
 * ask the store a question.
 *
 * The archive is imported dynamically for the same reason every other caller does it: `mongodb` is
 * an optional dependency, and a clone without it has to keep working.
 */

/** How long a refresh holds the lock. One trigger an hour, for everybody, not per visitor. */
export const REFRESH_INTERVAL_MS = 60 * 60 * 1000;

/** The single document the lock lives in. One clock, shared. */
export const LOCK_ID = 'refresh-lock';

export interface ArchiveStatus {
  ok: true;
  /** When the archive's newest capture was taken. */
  newestCapturedAt: string | null;
  /** Captures the archive holds, across every collector. */
  captures: number;
  collectors: number;
  /** When somebody last triggered a refresh, and when the next one is allowed. */
  lastRefreshedAt: string | null;
  nextRefreshAllowedAt: string | null;
  canRefreshNow: boolean;
}

/** Resolved once per cold start. Absent `MONGODB_URI`, every live control stays disabled. */
export function archiveConfigured(): boolean {
  return typeof process.env['MONGODB_URI'] === 'string' && process.env['MONGODB_URI'] !== '';
}

/** Dynamic, never static: the build must not be able to reach this file’s dependency. */
export async function openArchive(): Promise<import('../archive/index.js').DurableArchive> {
  if (!archiveConfigured()) throw new Error('MONGODB_URI is not configured');
  const { openMongoArchive } = await import('../archive/index.js');
  return openMongoArchive(
    process.env['MONGODB_URI'] as string,
    process.env['MONGODB_DB'] ?? 'priceguard',
  );
}

type Archive = Awaited<ReturnType<typeof openArchive>>;

export async function readArchiveStatus(): Promise<ArchiveStatus> {
  const archive = await openArchive();
  try {
    const collectors = await archive.collectorIds();
    const perCollector = await Promise.all(collectors.map((id) => archive.recent(id, 50)));
    const all = perCollector.flat();
    const newest = all
      .map((snapshot) => snapshot.capturedAt)
      .sort()
      .at(-1);

    const lock = await readLock(archive);
    const nextAt = lock === null ? null : new Date(Date.parse(lock) + REFRESH_INTERVAL_MS);

    return {
      ok: true,
      newestCapturedAt: newest ?? null,
      captures: all.length,
      collectors: collectors.length,
      lastRefreshedAt: lock,
      nextRefreshAllowedAt: nextAt === null ? null : nextAt.toISOString(),
      canRefreshNow: nextAt === null || nextAt.getTime() <= Date.now(),
    };
  } finally {
    await archive.close();
  }
}

/**
 * The lock goes through the archive, not the driver.
 *
 * A first version opened its own `MongoClient` here, and `theDriverIsNotImportedOutsideTheArchive`
 * failed the repo for it, correctly and disqualifyingly: only `src/archive/` may touch `mongodb`,
 * because the driver is an optional dependency and a clone without it has to keep working. The
 * limiter is part of the archive's interface now, on the connection it already opens, which is both
 * the rule and one fewer connection.
 */
export async function readLock(archive: Archive): Promise<string | null> {
  return archive.limiter.lastTakenAt(LOCK_ID);
}

/** Take the hour-long lock, or report how long is left. Used only by the refresh endpoint. */
export async function takeRefreshLock(
  archive: Archive,
  now: Date,
): Promise<{ taken: true } | { taken: false; retryAfterMs: number; lastRefreshedAt: string }> {
  if (await archive.limiter.take(LOCK_ID, now, REFRESH_INTERVAL_MS)) return { taken: true };

  const at = (await archive.limiter.lastTakenAt(LOCK_ID)) ?? now.toISOString();
  return {
    taken: false,
    retryAfterMs: Math.max(0, Date.parse(at) + REFRESH_INTERVAL_MS - now.getTime()),
    lastRefreshedAt: at,
  };
}
