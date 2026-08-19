/**
 * An archive, read like a store.
 *
 * `SnapshotReader` (`src/store/reader.ts`) is the three-method read surface the baseline and the
 * watchers need. `SnapshotStore` satisfies it structurally; this makes the archive satisfy it too,
 * which is the whole point of extracting it: `BASELINE_WINDOW` is 7 nights, the window is a
 * `slice` over what one disk still holds, and Bright Data deletes batch results after 16 days. A
 * baseline over *months* is not a new algorithm, it is `computeBaseline` pointed at a reader whose
 * history did not have to survive on a laptop.
 *
 * Nothing on a default path imports this. `npm run archive -- --baseline` does, and it is the only
 * caller — so the driver stays optional and the detector keeps running with the archive absent.
 */

import type { ProductRow, Snapshot } from '../core/types.js';
import type { SnapshotReader } from '../store/reader.js';
import type { SnapshotArchive } from './types.js';

/**
 * How many captures `list()` is allowed to materialise.
 *
 * A cap rather than "everything", because the archive is expected to outgrow platform retention:
 * an unbounded `list` gets slower every night the system works correctly. Two years of nightly
 * captures for one collector fits under this.
 */
export const DEFAULT_READER_CAP = 1000;

export function archiveReader<TRow = ProductRow>(
  archive: SnapshotArchive<TRow>,
  cap: number = DEFAULT_READER_CAP,
): SnapshotReader<TRow> {
  return {
    load(collectorId: string, snapshotId: string): Promise<Snapshot<TRow> | null> {
      return archive.load(collectorId, snapshotId);
    },
    list(collectorId: string): Promise<Snapshot<TRow>[]> {
      return archive.recent(collectorId, cap);
    },
    recent(collectorId: string, n: number): Promise<Snapshot<TRow>[]> {
      return archive.recent(collectorId, n);
    },
  };
}
