/**
 * Which nights "normal" is computed from, and which store they came from.
 *
 * `BASELINE_WINDOW` is 7 nights and every consumer built that window the same way: take the
 * collector's history, drop the capture under test, keep the tail. That is correct and it is also
 * the ceiling on the whole detector — Bright Data deletes batch results after **16 days**, so a
 * window sliced out of one laptop's disk can only ever describe the fortnight that happens to
 * still be lying around. The MongoDB archive holds the months before that and satisfies the same
 * `SnapshotReader`, so pointing the window at it is a different *source*, not a different
 * statistic: `computeBaseline` downstream is byte-for-byte the same call.
 *
 * Which is exactly why the source is a value here rather than an implicit fact. A baseline of 7
 * nights and a baseline of 90 both print a mean; the number that matters when reading one is how
 * many nights it spans and where they came from, and a detector that quietly fell back from the
 * archive to disk would be the same class of silent failure this project exists to catch.
 *
 * No import of `src/archive/` anywhere in this module, deliberately: it takes a `SnapshotReader`,
 * and the archive is one implementation of that interface.
 */

import type { ProductRow, Snapshot } from '../core/types.js';
import type { SnapshotReader } from './reader.js';

/** Where the nights came from. Printed on every run, so a fallback could never be silent. */
export type BaselineOrigin = 'disk' | 'archive';

export interface BaselineWindow<TRow = ProductRow> {
  origin: BaselineOrigin;
  /** The nights the baseline is computed from, oldest first. Never includes the capture under test. */
  nights: Snapshot<TRow>[];
  /**
   * The night immediately before the capture under test, unsummarised.
   *
   * The freshness watcher compares against this one capture rather than the window's statistics,
   * and a prior-relative staged break needs it to have something to repeat.
   */
  previous: Snapshot<TRow> | null;
}

/**
 * How far past the window the archive is asked to read.
 *
 * The archive can legitimately hold captures *newer* than the one under test — another machine
 * pushed tonight's capture, or this laptop is a day behind — and those cannot be part of a
 * baseline for tonight. So the read is `size + OVERREAD` and the newer ones are dropped, which
 * tolerates a window's worth of them without materialising a collector's entire history.
 *
 * If the archive holds more newer captures than this, the window comes back short. That is
 * visible rather than silent: `describeBaselineWindow` prints the number of nights found on
 * every run, and a 2-night window where 7 were asked for is the thing you would notice.
 */
export const ARCHIVE_OVERREAD = 8;

/**
 * The window as every caller has always built it: drop the capture under test, keep the tail.
 *
 * Deliberately the identical `slice` pair rather than a filter on `capturedAt`, so the default
 * path of `watch:once` and `heal` cannot differ from what it did before this module existed —
 * including the tie-breaking on two captures that share a timestamp.
 */
export function windowFromHistory<TRow>(
  history: readonly Snapshot<TRow>[],
  size: number,
): BaselineWindow<TRow> {
  const nights = history.slice(0, -1).slice(-size);
  return { origin: 'disk', nights, previous: nights[nights.length - 1] ?? null };
}

/**
 * The same window, over history the platform has already deleted.
 *
 * Anything at or after the capture under test is dropped: a break allowed into its own baseline
 * quietly redefines normal, and that is true of a capture the archive happens to hold twice as
 * much as of the one on this disk.
 */
export async function windowFromArchive<TRow>(
  reader: SnapshotReader<TRow>,
  under: Snapshot<TRow>,
  size: number,
): Promise<BaselineWindow<TRow>> {
  const held = await reader.recent(under.collectorId, size + ARCHIVE_OVERREAD);
  const before = held.filter(
    (snapshot) => snapshot.snapshotId !== under.snapshotId && snapshot.capturedAt < under.capturedAt,
  );
  const nights = before.slice(-size);
  return { origin: 'archive', nights, previous: nights[nights.length - 1] ?? null };
}

/** What a store is called on screen. Two answers, and the run always says which one it got. */
export function describeOrigin(origin: BaselineOrigin): string {
  return origin === 'archive' ? 'the MongoDB archive' : 'this disk';
}

/**
 * The one line every run prints about its baseline.
 *
 * Count, source and span, in that order, because that is the order the question is asked in:
 * how much history is this claim standing on, where did it come from, and how old is the oldest
 * night in it.
 */
export function describeBaselineWindow(window: BaselineWindow<unknown>): string {
  const source = describeOrigin(window.origin);
  if (window.nights.length === 0) {
    return `no nights from ${source} — nothing to compare tonight against`;
  }

  const first = window.nights[0]?.capturedAt.slice(0, 10) ?? '?';
  const last = window.nights[window.nights.length - 1]?.capturedAt.slice(0, 10) ?? '?';
  const span = first === last ? first : `${first} to ${last}`;
  return `${window.nights.length} night${window.nights.length === 1 ? '' : 's'} from ${source}, ${span}`;
}
