import type { Snapshot } from '../core/types.js';

/**
 * Orders snapshots oldest first.
 *
 * Ties break on `snapshotId` so that two captures sharing a timestamp always come back in
 * the same order — replays and committed fixture sets have to be byte-reproducible.
 */
export function compareByCapturedAt(a: Snapshot<unknown>, b: Snapshot<unknown>): number {
  const delta = Date.parse(a.capturedAt) - Date.parse(b.capturedAt);
  return delta !== 0 ? delta : a.snapshotId.localeCompare(b.snapshotId);
}

/** A copy of `snapshots`, oldest first. Never mutates the caller's array. */
export function sortedByCapturedAt<TRow>(snapshots: readonly Snapshot<TRow>[]): Snapshot<TRow>[] {
  return [...snapshots].sort(compareByCapturedAt);
}
