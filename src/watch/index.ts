/**
 * The watchers. The comparison between them is the submission.
 *
 * - `statusWatcher` reads the job. It is the honest baseline every rival ships.
 * - `createDriftWatcher` reads the extracted rows against a rolling baseline, and catches the
 *   break the status poller cannot see: `ready`, no error, zero rows.
 * - `createPlausibilityWatcher` reads the *values*, and catches the break the drift watcher
 *   cannot see: `ready`, no error, every row present, every field populated, the numbers wrong.
 *   Added 19 Aug after both shapes turned up in the first live captures — `FINAL.md` §1 named
 *   value-plausibility drift as the backup mechanism before either was observed.
 *
 * The first two are cumulative: `row-drift` reports everything `status-polling` does and more,
 * so adopting it can never lose you a break. The third is **complementary, not cumulative** —
 * it answers a different question and returns a different `VerdictClass`, so its result is
 * reported as its own line and never folded into the null-rate detector's score.
 *
 * All three are pure functions of `(snapshot, baseline)`. No I/O, no clock.
 */
export type { DriftConfig, PlausibilityConfig } from './config.js';
export {
  DEFAULT_DRIFT_CONFIG,
  DEFAULT_PLAUSIBILITY_CONFIG,
  resolveDriftConfig,
  resolvePlausibilityConfig,
} from './config.js';
export { statusWatcher } from './status-watcher.js';
export { createDriftWatcher } from './drift-watcher.js';
export {
  assessPlausibility,
  createPlausibilityWatcher,
  findRepeatedPricePlaceholders,
  medianOf,
} from './plausibility.js';
export type {
  PlausibilityAssessment,
  PlausibilityInput,
  PlausibilityWatcherOptions,
  PriceOutlier,
  RepeatedPricePlaceholder,
} from './plausibility.js';
