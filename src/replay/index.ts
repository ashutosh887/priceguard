/**
 * The replay harness: stage a break on a stored snapshot, run both watchers over it, score.
 *
 * `docs/notes/FINAL.md` §2 in one module. The detector reads extracted rows, not live pages,
 * so break events cost nothing to manufacture, real captures are pulled once, and every
 * failure shape after that is a pure transform of stored JSON. Hundreds of events, zero
 * credits, byte-identical on a judge's machine.
 */

export {
  ALL_MUTATIONS,
  applyMutation,
  DEFAULT_SEED,
  EXPIRY_MUTATIONS,
  getMutation,
  isPriorRelative,
  MUTATIONS,
  ORDINARY_MUTATIONS,
  PLAUSIBILITY_MUTATIONS,
  STALENESS_MUTATIONS,
} from './mutations.js';
export type { ReplayMutation } from './mutations.js';
export { replay } from './scorer.js';
export { formatReport } from './format.js';
export type { ReportHeading } from './format.js';
export type {
  MutationBreakdown,
  ReplayInput,
  ReplayReport,
  TrialContext,
  WatcherScore,
  WatcherSet,
} from './types.js';
export {
  classifyCorpus,
  isSyntheticCollectorId,
  SYNTHETIC_COLLECTOR_ID,
} from './corpus.js';
export type { CorpusKind } from './corpus.js';
export { generateSyntheticCorpus, SYNTHETIC_NIGHTS, SYNTHETIC_SEED } from './synthetic.js';
export type { SyntheticCorpusOptions } from './synthetic.js';
export {
  generateSyntheticJobCorpus,
  SYNTHETIC_JOB_COLLECTOR_ID,
  SYNTHETIC_JOB_NIGHTS,
} from './synthetic.js';
export { createRng, hashString, mixSeed } from './rng.js';
export type { Rng } from './rng.js';
export { emptyTally, MAX_FALSE_ALARM_RATE, record, toScore } from './tally.js';
export type { Tally } from './tally.js';

/**
 * The held-out corpus, a layout change nobody here authored, scored by its own entry point.
 *
 * Deliberately a separate surface from `replay()`. That harness is mutation driven and reads its
 * ground truth off `provenance.expectBreak`; a real archived capture has no mutation and no
 * provenance, so the two cannot share a scorer without one of them lying about where its label
 * came from. See `fixtures/heldout/README.md`.
 */
export { extractWithOldTemplate, skuFromUrl } from './heldout/extract.js';
export {
  BUCKET_AGREEMENT,
  classifyBucket,
  classifyPage,
  countMarkers,
  expectBreak,
} from './heldout/markers.js';
export type { BucketClassification, BucketTemplate, PageMarkers, PageTemplate } from './heldout/markers.js';
export { loadHeldOutCorpus } from './heldout/load.js';
export type { HeldOutBucket, HeldOutCorpus } from './heldout/load.js';
export { scoreChronology } from './heldout/score.js';
export { heldOutReport, heldOutScore, summariseHeldOut } from './heldout/summary.js';
export {
  HELDOUT_DRIFT_WATCHER,
  HELDOUT_MAX_FALSE_ALARM_RATE,
  HELDOUT_STATUS_WATCHER,
} from './heldout/summary.js';
export type {
  HeldOutBucketRow,
  HeldOutCaveat,
  HeldOutCensusRow,
  HeldOutFixtureCheck,
  HeldOutGate,
  HeldOutPolicyResult,
  HeldOutReport,
  HeldOutWalkStep,
} from './heldout/summary.js';
export { formatHeldOut, formatHeldOutVerdict } from './heldout/format.js';
export type { BaselinePolicy, ChronologyInput, ChronologyReport, ChronologyStep } from './heldout/score.js';
export {
  HELDOUT_COLLECTOR_ID,
  HELDOUT_ROOT,
  NEW_MONTHS,
  OLD_MONTHS,
  ROWS_PER_BUCKET,
} from './heldout/plan.js';
