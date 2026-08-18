/**
 * The replay harness: stage a break on a stored snapshot, run both watchers over it, score.
 *
 * `docs/notes/FINAL.md` §2 in one module. The detector reads extracted rows, not live pages,
 * so break events cost nothing to manufacture — real captures are pulled once, and every
 * failure shape after that is a pure transform of stored JSON. Hundreds of events, zero
 * credits, byte-identical on a judge's machine.
 */

export {
  ALL_MUTATIONS,
  applyMutation,
  DEFAULT_SEED,
  getMutation,
  MUTATIONS,
  ORDINARY_MUTATIONS,
  PLAUSIBILITY_MUTATIONS,
} from './mutations.js';
export type { ReplayMutation } from './mutations.js';
export { replay } from './scorer.js';
export { formatReport } from './format.js';
export type { ReportHeading } from './format.js';
export type {
  MutationBreakdown,
  ReplayInput,
  ReplayReport,
  WatcherScore,
} from './types.js';
export {
  classifyCorpus,
  isSyntheticCollectorId,
  SYNTHETIC_COLLECTOR_ID,
} from './corpus.js';
export type { CorpusKind } from './corpus.js';
export { generateSyntheticCorpus, SYNTHETIC_NIGHTS, SYNTHETIC_SEED } from './synthetic.js';
export type { SyntheticCorpusOptions } from './synthetic.js';
export { createRng, hashString, mixSeed } from './rng.js';
export type { Rng } from './rng.js';
