/**
 * Somewhere captures can live that is not one laptop's disk.
 *
 * Bright Data deletes batch results after **16 days** and real-time after 7. Judging for this
 * hackathon runs into September, and the rolling baseline the drift watcher compares against is
 * only as long as the history we still hold. The local `SnapshotStore` already answers the
 * platform-retention problem; it does not answer the single-machine problem, and it cannot answer
 * "what did a normal night look like in July".
 *
 * Deliberately an interface rather than a Mongo class everything imports. The detector, the board
 * and the replay harness must keep working with no archive configured and no driver installed,
 * that is why `mongodb` is an *optional* dependency and why nothing outside `src/archive/` and
 * `src/cli/archive.ts` may import it. `dependenciesStayEmpty` and `theDriverIsNotImportedOutsideTheArchive`
 * in `src/preflight/checks.ts` enforce both halves of that sentence; before them it was prose.
 */

import type { ProductRow, Snapshot } from '../core/types.js';
import type { EventLedger } from './ledger.js';

/** One capture as the archive holds it, plus what it takes to find it again. */
export interface ArchivedSnapshot<TRow = ProductRow> {
  collectorId: string;
  snapshotId: string;
  capturedAt: string;
  /**
   * sha256 of the capture's canonical JSON, written with it.
   *
   * The point of storing it is `push`: an id that arrives again can be compared for 64
   * characters instead of being trusted or re-fetched, which is what turns "immutable evidence"
   * into something the code checks.
   */
  digest: string;
  snapshot: Snapshot<TRow>;
}

/**
 * The same capture id, holding different bytes than the archive already has.
 *
 * Reported rather than resolved, and this is the interesting property in the whole module. A
 * snapshot is evidence: the drift watcher's baseline, the replay's score and the board all read
 * it, so a capture that changed after the fact means either the capture pipeline rewrote history
 * or two machines are colliding on one id. Overwriting hides which; skipping silently, what
 * `$setOnInsert` alone did, hides that it happened at all.
 */
export interface ArchiveConflict {
  collectorId: string;
  snapshotId: string;
  /** Digest the archive already holds. */
  held: string;
  /** Digest of the capture that just arrived. */
  arriving: string;
}

/** How many documents a push actually changed, measured rather than assumed. */
export interface PushResult {
  /** Captures the archive did not already hold and that were written. Read off the write result. */
  inserted: number;
  /** Captures already present and byte-identical, so nothing was written. */
  skipped: number;
  /** Ids already present holding different bytes. Nothing was written for these. */
  conflicts: ArchiveConflict[];
  /**
   * Writes the cluster refused, one message each.
   *
   * Separate from `skipped` because they are the opposite of it: `skipped = length - upserted`
   * counted a rejected write as "already held", which reports the archive holds a capture it does
   * not hold. The one lie this module must not tell.
   */
  failures: string[];
}

/**
 * Every read is bounded.
 *
 * There is no "give me everything" method, by construction. This store is designed to outgrow
 * platform retention, that is its whole reason to exist, so a call that materialises a
 * collector's entire history plus rows gets slower every night it works correctly.
 */
export interface SnapshotArchive<TRow = ProductRow> {
  /**
   * Sends captures to the archive, keyed on `(collectorId, snapshotId)`.
   *
   * Idempotent on purpose: the nightly script may run twice, and a capture that is already
   * archived must not be duplicated or silently rewritten. A snapshot is immutable evidence,
   * if the same id ever arrives with different bytes, that is a bug worth surfacing, so it comes
   * back in `conflicts` and nothing is written for it.
   */
  push(snapshots: readonly Snapshot<TRow>[]): Promise<PushResult>;

  /** One archived capture, or `null` when the archive does not hold it. */
  load(collectorId: string, snapshotId: string): Promise<Snapshot<TRow> | null>;

  /** The `n` most recent archived captures for one collector, oldest first. */
  recent(collectorId: string, n: number): Promise<Snapshot<TRow>[]>;

  /**
   * Archived captures at or after an ISO timestamp, oldest first, at most `limit`.
   *
   * The window `recent` cannot express: "the same fortnight last month", for a baseline over
   * history the platform has already deleted.
   */
  since(collectorId: string, iso: string, limit: number): Promise<Snapshot<TRow>[]>;

  /** How many captures are held for one collector. Cheap, it never materialises the rows. */
  count(collectorId: string): Promise<number>;

  /** Collector ids the archive holds anything for, sorted. */
  collectorIds(): Promise<string[]>;

  close(): Promise<void>;
}

/**
 * The archive plus its event ledger, on one connection.
 *
 * Two collections, one client: the captures, and what the watchers said about them. They are
 * exposed together because they are opened together and closed together, and because the pair is
 * the actual answer to "why MongoDB": evidence that outlives Bright Data's 16-day deletion, and a
 * verdict history that outlives a gitignored log file.
 */
export interface DurableArchive<TRow = ProductRow> extends SnapshotArchive<TRow> {
  readonly ledger: EventLedger;
  /**
   * The rate limit behind the site's one live control, on the same connection.
   *
   * It lives here for the reason every other driver call does: only `src/archive/` is allowed to
   * touch `mongodb`, enforced by a disqualifying preflight check, because the driver is an optional
   * dependency and a clone without it has to keep working. It is a separate collection from the
   * ledger, though. The ledger holds nights watched and heals run, which claims are made from;
   * "somebody pressed refresh" is operational state and does not belong in the evidence.
   */
  readonly limiter: RateLimiter;
}

/**
 * One named limit, shared by every caller, enforced in the database.
 *
 * A limit a client can decide is not a limit, and a serverless function has no memory between
 * calls, so the window has to be a document. `take` puts the time condition inside the write, which
 * is what makes two simultaneous callers resolve to one winner rather than two.
 */
export interface RateLimiter {
  /** When the limit was last taken, or `null` if never. */
  lastTakenAt(name: string): Promise<string | null>;
  /** True when this caller took it. False means the window has not elapsed. */
  take(name: string, now: Date, windowMs: number): Promise<boolean>;
}
