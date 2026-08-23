/**
 * The live read: what the page is showing, and whether the archive is reachable.
 *
 * Two stores can answer, and the answer always says which one did.
 *
 * 1. The MongoDB archive, when `MONGODB_URI` is set and the cluster accepts the connection. It
 *    holds every night, including the ones that landed after the last deploy.
 * 2. The captures committed under `fixtures/live/`, which are bundled with the function. This is
 *    the same data the pages were rendered from, so it can never disagree with the repository, and
 *    reading it costs nothing.
 *
 * The endpoint used to answer 503 whenever the first one failed. That turned an Atlas access list
 * into a page that hid its own control and threw an error toast at every visitor, which is a worse
 * outcome than saying "the archive is not reachable, here is what the repository holds". So a
 * failure to reach Mongo is now a field on a 200, not a status code.
 *
 * This module is deliberately not reachable from the build: `theBuildNeverReachesTheArchive` walks
 * the import graph from `src/cli/site.ts` and fails the repo if it lands under `src/archive/`. The
 * serverless functions under `api/` are a separate entry point, so the guarantee that the deployed
 * pages are a pure function of committed files still holds. What changes is that one control on the
 * page can ask the store a question.
 *
 * The archive is imported dynamically for the same reason every other caller does it: `mongodb` is
 * an optional dependency, and a clone without it has to keep working.
 */

import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Snapshot } from '../core/types.js';
import { SnapshotStore } from '../store/snapshot-store.js';

/** How long a refresh holds the lock. One trigger an hour, for everybody, not per visitor. */
export const REFRESH_INTERVAL_MS = 60 * 60 * 1000;

/** The single document the lock lives in. One clock, shared. */
export const LOCK_ID = 'refresh-lock';

/** Which store answered. Printed, because a page that says "live" had better say live from where. */
export type LiveSource = 'archive' | 'fixtures';

/**
 * What the archive is doing right now.
 *
 * - `ready`, the cluster answered and the numbers below came from it.
 * - `unavailable`, `MONGODB_URI` is set and the connection failed. `reason` carries what Mongo said.
 * - `unconfigured`, there is no `MONGODB_URI` on this deployment. Not a fault, just a clone.
 */
export type ArchiveHealth = 'ready' | 'unavailable' | 'unconfigured';

export interface LiveStatus {
  ok: true;
  /** Which of the two stores the numbers below came from. */
  source: LiveSource;
  archive: ArchiveHealth;
  /** Plain English, for the panel to print. `null` only when the archive is ready. */
  reason: string | null;
  /** When the newest capture in that store was taken. */
  newestCapturedAt: string | null;
  /** Captures that store holds, across every collector. */
  captures: number;
  collectors: number;
  /** When somebody last triggered a refresh, and when the next one is allowed. */
  lastRefreshedAt: string | null;
  nextRefreshAllowedAt: string | null;
  canRefreshNow: boolean;
  /**
   * Whether a refresh on this path takes the shared hour-long lock.
   *
   * True on the archive path, where the lock protects a shared cluster. False on the fixtures path,
   * which reads files bundled with the function: there is nothing shared to protect and no credit
   * to spend, so limiting it would be theatre.
   */
  limited: boolean;
}

/** Absent `MONGODB_URI`, the archive is not broken, it is simply not configured here. */
export function archiveConfigured(): boolean {
  return typeof process.env['MONGODB_URI'] === 'string' && process.env['MONGODB_URI'] !== '';
}

/** Dynamic, never static: the build must not be able to reach this file's dependency. */
export async function openArchive(): Promise<import('../archive/index.js').DurableArchive> {
  if (!archiveConfigured()) throw new Error('MONGODB_URI is not configured');
  const { openMongoArchive } = await import('../archive/index.js');
  return openMongoArchive(
    process.env['MONGODB_URI'] as string,
    process.env['MONGODB_DB'] ?? 'priceguard',
  );
}

type Archive = Awaited<ReturnType<typeof openArchive>>;

export const UNCONFIGURED_REASON =
  'This deployment has no MONGODB_URI, so the page is reading the captures committed in the repository.';

/**
 * How long the page-load status read waits for the cluster before giving up on it.
 *
 * The driver's own `serverSelectionTimeoutMS` is 10 seconds, set in `src/archive/mongo.ts`, and 10
 * seconds is the wrong answer for a request nobody asked for: it is the page load, and the visitor is
 * looking at a panel that already says something true. So this gives up first and reports the store
 * it can actually read. The refresh endpoint deliberately does not use this: there a visitor pressed
 * a button and is owed the real attempt.
 *
 * It was 3.5 seconds, chosen when a refused connection was the *expected* outcome because the Atlas
 * access list had never been opened. Once it was opened the premise inverted and the number became a
 * bug: a cold lambda opening a fresh TLS connection to Atlas measures 4 to 5 seconds, so the deadline
 * fired on the healthy path and the page reported `unavailable` about a cluster that was answering
 * fine. Worse than a wrong answer, it was an *intermittent* one, warm invocations squeaking in under
 * the cap and cold ones not.
 *
 * 8 seconds is sized to the thing actually being waited on rather than to the pessimism that a
 * connection would fail: comfortably past a cold handshake, still under the driver's own 10 and well
 * under this function's 15 second `maxDuration`, so a genuinely unreachable cluster is still a field
 * on a 200 rather than a hung request.
 */
export const STATUS_DEADLINE_MS = 8000;

/**
 * `work`, or a rejection once `ms` has passed.
 *
 * The loser's rejection is swallowed on purpose. An unhandled rejection from an abandoned connection
 * attempt takes a Node process down, and this one is abandoned by design.
 */
async function withDeadline<T>(work: Promise<T>, ms: number, gaveUp: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(gaveUp)), ms);
  });
  work.catch(() => undefined);
  try {
    return await Promise.race([work, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * The one entry point the status endpoint calls. Always answers.
 *
 * Tries the archive, falls back to the committed captures, and says which one it used. There is no
 * path through here that throws on a store being absent, because a visitor cannot fix an access
 * list and should not be shown a stack trace about one.
 */
export async function readLiveStatus(): Promise<LiveStatus> {
  if (!archiveConfigured()) return readFixtureStatus('unconfigured', UNCONFIGURED_REASON);
  try {
    return await withDeadline(
      readStatusFromArchive(),
      STATUS_DEADLINE_MS,
      `the archive did not answer within ${Math.round(STATUS_DEADLINE_MS / 1000)} seconds`,
    );
  } catch (error) {
    return readFixtureStatus('unavailable', describeFailure(error));
  }
}

/** The archive path. Throws when the cluster is unreachable, which the caller handles. */
export async function readStatusFromArchive(): Promise<LiveStatus> {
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
      source: 'archive',
      archive: 'ready',
      reason: null,
      newestCapturedAt: newest ?? null,
      captures: all.length,
      collectors: collectors.length,
      lastRefreshedAt: lock,
      nextRefreshAllowedAt: nextAt === null ? null : nextAt.toISOString(),
      canRefreshNow: nextAt === null || nextAt.getTime() <= Date.now(),
      limited: true,
    };
  } finally {
    await archive.close();
  }
}

/**
 * The fallback: the captures committed under `fixtures/live/`, read off the function's own bundle.
 *
 * No lock, no next-allowed time, no credit. Refreshing from here recomputes the same projection the
 * build ran, which is worth doing even when it changes nothing: the visitor asked, and the answer
 * "nothing moved" is a real answer.
 */
export async function readFixtureStatus(
  archive: ArchiveHealth,
  reason: string,
): Promise<LiveStatus> {
  const snapshots = await readFixtureSnapshots();
  const collectors = new Set(snapshots.map((snapshot) => snapshot.collectorId));
  const newest = snapshots
    .map((snapshot) => snapshot.capturedAt)
    .sort()
    .at(-1);

  return {
    ok: true,
    source: 'fixtures',
    archive,
    reason,
    newestCapturedAt: newest ?? null,
    captures: snapshots.length,
    collectors: collectors.size,
    lastRefreshedAt: null,
    nextRefreshAllowedAt: null,
    canRefreshNow: true,
    limited: false,
  };
}

// ---------------------------------------------------------------------------
// The committed captures, from inside the function bundle
// ---------------------------------------------------------------------------

/** The store the build renders from, and the store this falls back to. One directory, one truth. */
export const FIXTURE_STORE = path.join('fixtures', 'live');

/** Every committed capture, oldest first. `[]` when the directory is not in the bundle. */
export async function readFixtureSnapshots(root?: string): Promise<Snapshot[]> {
  const dir = root ?? (await resolveFixtureStore());
  if (dir === null) return [];

  let collectorIds: string[];
  try {
    collectorIds = (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    // The directory is not there. An empty store is a usable answer; a thrown ENOENT is not.
    return [];
  }

  const store = new SnapshotStore(dir);
  const snapshots = (await Promise.all(collectorIds.map((id) => store.list(id)))).flat();
  return snapshots.sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
}

/**
 * Where `fixtures/live/` is, from inside a serverless function.
 *
 * `process.cwd()` is not the answer on its own. Vercel copies the files named by `includeFiles` in
 * `vercel.json` next to the bundled handler, and the working directory of a lambda is not something
 * this code gets to choose. So the walk starts at this module's own location and only then falls
 * back to the working directory, which is what a local `tsx` run or `npx vitest` gives.
 *
 * `PRICEGUARD_FIXTURES` overrides both, which is how the tests point this at a temporary store.
 */
export async function resolveFixtureStore(): Promise<string | null> {
  const override = process.env['PRICEGUARD_FIXTURES'];
  if (typeof override === 'string' && override !== '') return override;

  for (const start of [moduleDirectory(), process.cwd()]) {
    if (start === null) continue;
    let here = start;
    // Six levels is `api/status.func/src/live/status.js` and then some. Enough for any layout
    // Vercel bundles this into, and bounded so a miss fails fast instead of walking to `/`.
    for (let depth = 0; depth < 6; depth += 1) {
      const candidate = path.join(here, FIXTURE_STORE);
      if (await isDirectory(candidate)) return candidate;
      const up = path.dirname(here);
      if (up === here) break;
      here = up;
    }
  }
  return null;
}

function moduleDirectory(): string | null {
  try {
    return path.dirname(fileURLToPath(import.meta.url));
  } catch {
    // A bundler that rewrote `import.meta.url` into something unparseable. The cwd walk still runs.
    return null;
  }
}

async function isDirectory(candidate: string): Promise<boolean> {
  try {
    return (await stat(candidate)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * What went wrong, in a sentence a visitor can read.
 *
 * The driver's own message for a blocked IP is a paragraph of hostnames and a topology dump, so the
 * one cause that is actually likely here gets named instead. Everything else is passed through,
 * trimmed to one line.
 */
export function describeFailure(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const first = raw.split('\n')[0] ?? raw;
  return first.length > 200 ? `${first.slice(0, 197)}…` : first;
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
