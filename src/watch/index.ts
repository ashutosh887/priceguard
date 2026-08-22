/**
 * The watchers. The comparison between them is the submission.
 *
 * - `statusWatcher` reads the job. It is the honest baseline every rival ships.
 * - `createDriftWatcher` reads the extracted rows against a rolling baseline, and catches the
 *   break the status poller cannot see: `ready`, no error, zero rows.
 * - `createPlausibilityWatcher` reads the *values*, and catches the break the drift watcher
 *   cannot see: `ready`, no error, every row present, every field populated, the numbers wrong.
 *   Added 19 Aug after both shapes turned up in the first live captures, `FINAL.md` §1 named
 *   value-plausibility drift as the backup mechanism before either was observed.
 * - `createStalenessWatcher` reads the *previous capture's* rows, and catches the break neither of
 *   the other two can: a cached or not-found template served 200, tonight's rows byte-identical to
 *   last night's. Every value is real, nothing is null, nothing is implausible, the only evidence
 *   is the comparison, and a `Baseline` is a summary that has already thrown it away.
 * - `createExpiryWatcher` reads each row's own validity end against the capture time, wherever
 *   the domain's schema declares an expiry field (`DriftSchema.expiryField`). The one rule that
 *   needs no history: on the job board, every dated posting whose window has closed while the
 *   page still serves it is proof from a single capture that the bytes are old. On schemas that
 *   declare no expiry field, the price board among them, it reports not-applicable rather than
 *   pretending to have looked.
 *
 * The first two are cumulative: `row-drift` reports everything `status-polling` does and more,
 * so adopting it can never lose you a break. The other three are **complementary, not
 * cumulative**, each answers a different question and returns its own `VerdictClass`, so each
 * result is reported as its own line and never folded into another signal's score.
 *
 * All five are pure functions of `(snapshot, baseline)`. No I/O, no clock. The ones that need
 * data from *another* snapshot or another domain take it through their factory's options and
 * hold it in a closure, which is why the two-argument signature every harness depends on never
 * had to grow.
 */
export type {
  DriftConfig,
  ExpiryConfig,
  PlausibilityConfig,
  StalenessConfig,
} from './config.js';
export {
  DEFAULT_DRIFT_CONFIG,
  DEFAULT_EXPIRY_CONFIG,
  DEFAULT_PLAUSIBILITY_CONFIG,
  DEFAULT_STALENESS_CONFIG,
  resolveDriftConfig,
  resolveExpiryConfig,
  resolvePlausibilityConfig,
  resolveStalenessConfig,
} from './config.js';
export {
  ALL_WATCHERS,
  NAMED_WATCHER_SETS,
  PRE_REGISTERED_WATCHERS,
  PRICE_BOARD_WATCHERS,
  SCHEMA_GENERIC_WATCHERS,
  VALUE_WATCHERS,
  WATCHER_CONSTRUCTORS,
  WATCHER_NAMES,
} from './sets.js';
export type { WatcherName } from './sets.js';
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
export {
  createStalenessWatcher,
  unchangedRows,
  valueDistance,
  valueSignature,
} from './staleness.js';
export type { StalenessWatcherOptions } from './staleness.js';
export { createExpiryWatcher } from './expiry-watcher.js';
export type { ExpiryWatcherOptions } from './expiry-watcher.js';
