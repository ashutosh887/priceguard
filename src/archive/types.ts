/**
 * Somewhere captures can live that is not one laptop's disk.
 *
 * Bright Data deletes batch results after **16 days** and real-time after 7. Judging for this
 * hackathon runs into September, and the rolling baseline the drift watcher compares against is
 * only as long as the history we still hold. The local `SnapshotStore` already answers the
 * platform-retention problem; it does not answer the single-machine problem.
 *
 * Deliberately an interface rather than a Mongo class everything imports. The detector, the board
 * and the replay harness must keep working with no archive configured and no driver installed —
 * that is why `mongodb` is an *optional* dependency and why nothing outside `src/archive/` and
 * `src/cli/archive.ts` may import it.
 */

import type { Snapshot } from '../core/types.js';

/** One capture as the archive holds it, plus what it takes to find it again. */
export interface ArchivedSnapshot {
  collectorId: string;
  snapshotId: string;
  capturedAt: string;
  snapshot: Snapshot;
}

/** How many documents a push actually changed, reported rather than assumed. */
export interface PushResult {
  /** Captures the archive did not already hold. */
  inserted: number;
  /** Captures already present and byte-identical, so nothing was written. */
  skipped: number;
}

export interface SnapshotArchive {
  /**
   * Sends captures to the archive, keyed on `(collectorId, snapshotId)`.
   *
   * Idempotent on purpose: the nightly script may run twice, and a capture that is already
   * archived must not be duplicated or silently rewritten. A snapshot is immutable evidence —
   * if the same id ever arrives with different bytes, that is a bug worth surfacing, not a
   * value to overwrite.
   */
  push(snapshots: readonly Snapshot[]): Promise<PushResult>;

  /** Every archived capture for one collector, oldest first. */
  pull(collectorId: string): Promise<Snapshot[]>;

  /** Collector ids the archive holds anything for. */
  collectorIds(): Promise<string[]>;

  close(): Promise<void>;
}
