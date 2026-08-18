/**
 * The two watchers, side by side. The comparison between them is the submission.
 *
 * - `statusWatcher` reads the job. It is the honest baseline every rival ships.
 * - `createDriftWatcher` reads the extracted rows against a rolling baseline, and catches the
 *   break the status poller cannot see: `ready`, no error, zero rows.
 *
 * Both are pure functions of `(snapshot, baseline)`. No I/O, no clock.
 */
export type { DriftConfig } from './config.js';
export { DEFAULT_DRIFT_CONFIG, resolveDriftConfig } from './config.js';
export { statusWatcher } from './status-watcher.js';
export { createDriftWatcher } from './drift-watcher.js';
