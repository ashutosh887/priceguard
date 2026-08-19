/**
 * The read surface the detector actually needs.
 *
 * Everything downstream of a capture — the watchers, the baseline, the heal's evidence, the
 * board — reads three things and never writes: one snapshot by id, every snapshot for a
 * collector, and the last `n` of them. That is the whole contract, so that is what the
 * consumers ask for.
 *
 * Why it is an interface rather than the class: `SnapshotStore` reads a directory, and a
 * directory is bounded by what one laptop still has. Bright Data deletes batch results after
 * **16 days**, so a baseline computed from disk can only ever describe the fortnight that
 * happens to be lying around. The MongoDB archive holds the months before that, and a
 * consumer typed against the concrete class cannot be pointed at it — which is the entire
 * reason `BASELINE_WINDOW` was stuck at what one machine had.
 *
 * Structural on purpose: `SnapshotStore` satisfies this without naming it, so nothing about
 * the store changed to make it a reader, and no import of the archive appears anywhere on a
 * default path. `src/archive/reader.ts` adapts an archive to the same three methods.
 */

import type { ProductRow, Snapshot } from '../core/types.js';

export interface SnapshotReader<TRow = ProductRow> {
  /** One snapshot, or `null` when this reader holds no such snapshot. */
  load(collectorId: string, snapshotId: string): Promise<Snapshot<TRow> | null>;
  /** Every snapshot this reader holds for the collector, oldest first. */
  list(collectorId: string): Promise<Snapshot<TRow>[]>;
  /** The `n` most recent snapshots, still oldest first. The baseline window feed. */
  recent(collectorId: string, n: number): Promise<Snapshot<TRow>[]>;
}
