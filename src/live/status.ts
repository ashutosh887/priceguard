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
 * The lock, in a collection of its own rather than in the evidence ledger.
 *
 * The ledger holds nights watched and heals run: things that happened to the data, which a claim is
 * later made from. "Somebody pressed refresh" is operational state, not evidence, and widening a
 * frozen event union to carry it would put the two in the same place for no reason.
 *
 * One document, `_id: 'refresh-lock'`, holding the last time and a count. A findOneAndUpdate with a
 * time condition is the whole mechanism: two visitors pressing at once means one write succeeds and
 * the other is told the hour is not up. A per-visitor limit would not be a limit at all.
 */
async function lockCollection(): Promise<{
  find(): Promise<{ at: string; count: number } | null>;
  take(nowIso: string, notBefore: string): Promise<boolean>;
  close(): Promise<void>;
}> {
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(process.env['MONGODB_URI'] as string);
  await client.connect();
  const collection = client
    .db(process.env['MONGODB_DB'] ?? 'priceguard')
    .collection<{ _id: string; at: string; count: number }>('refresh_locks');

  return {
    async find() {
      const doc = await collection.findOne({ _id: LOCK_ID });
      return doc === null ? null : { at: doc.at, count: doc.count };
    },
    /** True when this caller took the lock. Atomic: the condition is part of the write. */
    async take(nowIso, notBefore) {
      const result = await collection.updateOne(
        { _id: LOCK_ID, $or: [{ at: { $lt: notBefore } }, { at: { $exists: false } }] },
        { $set: { at: nowIso }, $inc: { count: 1 } },
        { upsert: true },
      );
      return result.modifiedCount > 0 || result.upsertedCount > 0;
    },
    async close() {
      await client.close();
    },
  };
}

export async function readLock(_archive: Archive): Promise<string | null> {
  const lock = await lockCollection();
  try {
    return (await lock.find())?.at ?? null;
  } finally {
    await lock.close();
  }
}

/** Take the hour-long lock, or report how long is left. Used only by the refresh endpoint. */
export async function takeRefreshLock(now: Date): Promise<
  { taken: true } | { taken: false; retryAfterMs: number; lastRefreshedAt: string }
> {
  const lock = await lockCollection();
  try {
    const notBefore = new Date(now.getTime() - REFRESH_INTERVAL_MS).toISOString();
    if (await lock.take(now.toISOString(), notBefore)) return { taken: true };

    const current = await lock.find();
    const at = current?.at ?? now.toISOString();
    return {
      taken: false,
      retryAfterMs: Math.max(0, Date.parse(at) + REFRESH_INTERVAL_MS - now.getTime()),
      lastRefreshedAt: at,
    };
  } finally {
    await lock.close();
  }
}
