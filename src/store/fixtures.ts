/**
 * Choosing which real captures get committed as fixtures.
 *
 * The obvious objection to any measured result here is "you picked your own fixtures". The
 * answer is that nothing is picked by eye: the rule lives in this file, runs over the whole
 * archive, and anyone can re-run it and get the same set back.
 */

import { createHash } from 'node:crypto';

import type { ExtractedField, Retailer, Snapshot } from '../core/types.js';
import { EXTRACTED_FIELDS } from '../core/types.js';
import { compareByCapturedAt, sortedByCapturedAt } from './chronology.js';

/**
 * Default threshold for `selectFixtureSet`.
 *
 * On the live board — 3 retailers x 5 extracted fields — the presence grid holds at most 15
 * cells, so 0.15 means **at least three cells had to flip**. One field going quiet at one
 * retailer (an ordinary no-sale or out-of-stock night) scores 1/15 and never qualifies; a
 * retailer's whole column vanishing scores 5/15 and always does.
 */
export const DEFAULT_MIN_STRUCTURAL_DISTANCE = 0.15;

export interface FixtureSelectionOptions {
  /** Structural distance a consecutive pair must reach, in [0, 1]. */
  minDistance?: number;
}

/**
 * Selects the captures that become committed fixtures.
 *
 * The rule, in full:
 *
 * > For each collector, take its captures in `capturedAt` order, keeping only real
 * > (non-mutated) captures that reached `ready`. For every consecutive pair in that sequence,
 * > compute the **structural distance** between the two — the share of `retailer.field`
 * > presence cells that changed. Whenever that distance is at least `minDistance` (0.15 by
 * > default), **both** captures of the pair are selected: the one before the move and the one
 * > after it.
 *
 * Both halves are kept because a fixture set holding only broken captures cannot exercise a
 * detector that works by comparison — the "before" is what the baseline is built from.
 *
 * The measure is deliberately structural rather than numeric: it reads which fields a capture
 * managed to extract at all, never their values. Prices move every night; a price *column*
 * disappearing is a layout change.
 *
 * @throws {RangeError} if `minDistance` falls outside [0, 1].
 */
export function selectFixtureSet(
  snapshots: Snapshot[],
  opts: FixtureSelectionOptions = {},
): Snapshot[] {
  const minDistance = opts.minDistance ?? DEFAULT_MIN_STRUCTURAL_DISTANCE;
  if (!(minDistance >= 0 && minDistance <= 1)) {
    throw new RangeError(`minDistance must be within [0, 1], received ${minDistance}.`);
  }

  const selected = new Map<string, Snapshot>();

  for (const series of groupByCollector(snapshots.filter(isFixtureCandidate)).values()) {
    for (let i = 1; i < series.length; i += 1) {
      const before = series[i - 1];
      const after = series[i];
      if (before === undefined || after === undefined) continue;
      if (structuralDistance(before, after) < minDistance) continue;

      // A capture can be the "after" of one transition and the "before" of the next, so the
      // map de-duplicates by snapshotId.
      selected.set(before.snapshotId, before);
      selected.set(after.snapshotId, after);
    }
  }

  return [...selected.values()].sort(
    (a, b) => a.collectorId.localeCompare(b.collectorId) || compareByCapturedAt(a, b),
  );
}

/**
 * A stable hash of what a capture managed to extract: for every retailer in the snapshot,
 * which fields came back non-null in at least one of its rows.
 *
 * Values are ignored entirely, so an ordinary night — different prices, a few items out of
 * stock — keeps the same signature, while a selector that stopped matching changes it. A
 * zero-row capture hashes the empty grid, which is its own distinct, stable signature.
 */
export function structuralSignature(snapshot: Snapshot): string {
  const cells = [...presenceCells(snapshot)].sort();
  return createHash('sha256').update(cells.join('\n')).digest('hex');
}

/**
 * How far two captures moved structurally, in [0, 1]: the share of presence cells that are in
 * one capture but not the other (Jaccard distance over the two grids).
 *
 * 0 means identical structure, 1 means nothing in common — the score a full collapse to zero
 * rows earns.
 */
export function structuralDistance(a: Snapshot, b: Snapshot): number {
  const cellsA = presenceCells(a);
  const cellsB = presenceCells(b);

  const union = new Set([...cellsA, ...cellsB]);
  if (union.size === 0) return 0; // Both captures are structurally empty: nothing moved.

  let shared = 0;
  for (const cell of cellsA) {
    if (cellsB.has(cell)) shared += 1;
  }
  return (union.size - shared) / union.size;
}

/** `retailer.field` for every field at least one of that retailer's rows extracted non-null. */
function presenceCells(snapshot: Snapshot): Set<string> {
  const cells = new Set<string>();
  for (const row of snapshot.rows) {
    for (const field of EXTRACTED_FIELDS) {
      if (row[field] !== null) cells.add(cellKey(row.retailer, field));
    }
  }
  return cells;
}

function cellKey(retailer: Retailer, field: ExtractedField): string {
  return `${retailer}.${field}`;
}

/** Fixtures are real captures that finished. Staged breaks are generated, never archived. */
function isFixtureCandidate(snapshot: Snapshot): boolean {
  return snapshot.provenance === undefined && snapshot.status === 'ready';
}

function groupByCollector(snapshots: readonly Snapshot[]): Map<string, Snapshot[]> {
  const groups = new Map<string, Snapshot[]>();
  for (const snapshot of snapshots) {
    const series = groups.get(snapshot.collectorId) ?? [];
    series.push(snapshot);
    groups.set(snapshot.collectorId, series);
  }
  for (const [collectorId, series] of groups) {
    groups.set(collectorId, sortedByCapturedAt(series));
  }
  return groups;
}
