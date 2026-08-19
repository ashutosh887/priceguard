/**
 * What a push should do, decided before anything is written.
 *
 * Pure, and shared by both implementations, so the in-memory archive the tests run against and
 * the MongoDB one cannot disagree about what "already held" means. The backends differ only in
 * how they read the digests and how they write the documents.
 */

import type { Snapshot } from '../core/types.js';
import { digestOf, documentId } from './identity.js';
import type { ArchivedSnapshot, ArchiveConflict } from './types.js';

export interface PushPlan<TRow> {
  /** Documents to write, `_id` included. Never contains an id the archive already holds. */
  toInsert: Array<ArchivedSnapshot<TRow> & { _id: string }>;
  /** Already held, byte-identical. */
  skipped: number;
  /** Already held, different bytes. Nothing is written for these. */
  conflicts: ArchiveConflict[];
}

/**
 * @param snapshots what arrived.
 * @param held digest per document id for the ids that are already present. A `null` value means
 *   the document exists but carries no digest — captures archived before digests were stored.
 *   Those are treated as held-and-unverifiable: skipped, never overwritten, never reported as a
 *   conflict, because the archive has nothing to compare and inventing a conflict from an absence
 *   would cry wolf on every legacy document forever.
 */
export function planPush<TRow>(
  snapshots: readonly Snapshot<TRow>[],
  held: ReadonlyMap<string, string | null>,
): PushPlan<TRow> {
  const plan: PushPlan<TRow> = { toInsert: [], skipped: 0, conflicts: [] };
  // A push handed the same capture twice — two collectors' directories linked, a re-run appending
  // to its own input — must not attempt two inserts of one `_id`. The second occurrence is the
  // same bytes, so it is a skip.
  const planned = new Set<string>();

  for (const snapshot of snapshots) {
    const _id = documentId(snapshot.collectorId, snapshot.snapshotId);
    const arriving = digestOf(snapshot);

    if (planned.has(_id)) {
      plan.skipped += 1;
      continue;
    }

    if (held.has(_id)) {
      const digest = held.get(_id) ?? null;
      if (digest === null || digest === arriving) plan.skipped += 1;
      else {
        plan.conflicts.push({
          collectorId: snapshot.collectorId,
          snapshotId: snapshot.snapshotId,
          held: digest,
          arriving,
        });
      }
      continue;
    }

    planned.add(_id);
    plan.toInsert.push({
      _id,
      collectorId: snapshot.collectorId,
      snapshotId: snapshot.snapshotId,
      capturedAt: snapshot.capturedAt,
      digest: arriving,
      snapshot,
    });
  }

  return plan;
}

/** One conflict, as a line a person can act on. */
export function describeConflict(conflict: ArchiveConflict): string {
  return (
    `${conflict.collectorId}/${conflict.snapshotId}: the archive holds ${conflict.held.slice(0, 12)} ` +
    `and this capture is ${conflict.arriving.slice(0, 12)} — same id, different bytes, nothing written`
  );
}
