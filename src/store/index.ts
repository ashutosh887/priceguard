/**
 * The local snapshot store and the rolling baseline computed from it.
 *
 * Bright Data deletes results after 16 days and judging runs into September, so the snapshots
 * the detector reasons over are ours, on disk, and the baseline never touches their history
 * API.
 */

export { BASELINE_WINDOW, computeBaseline } from './baseline.js';
export { compareByCapturedAt, sortedByCapturedAt } from './chronology.js';
export { BaselineError, MalformedSnapshotError, SnapshotStoreError } from './errors.js';
export {
  DEFAULT_MIN_STRUCTURAL_DISTANCE,
  selectFixtureSet,
  structuralDistance,
  structuralSignature,
} from './fixtures.js';
export type { FixtureSelectionOptions } from './fixtures.js';
export { assertSafeId, isSafeId, SAFE_ID } from './ids.js';
export type { SnapshotReader } from './reader.js';
export { ALL_RETAILERS, byRetailer, isRetailer } from './retailers.js';
export { SnapshotStore } from './snapshot-store.js';
export {
  asProductRows,
  parseSnapshotFile,
  validateOpaqueRow,
  validateProductRow,
  validateSnapshot,
} from './validate.js';
export type { RowValidator } from './validate.js';
export {
  ARCHIVE_OVERREAD,
  describeBaselineWindow,
  describeOrigin,
  windowFromArchive,
  windowFromHistory,
} from './window.js';
export type { BaselineOrigin, BaselineWindow } from './window.js';
