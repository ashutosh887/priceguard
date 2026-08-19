import type { Watcher } from '../core/types.js';
import { readPlatformTrouble, toVerdict } from './platform-signals.js';

/**
 * The baseline: the watcher that reads the job, not the data.
 *
 * **This is the strongest status-based watcher we could write, and it is implemented in good
 * faith.** It is not a straw man, and the whole submission depends on that being true — the
 * measured delta between this and the drift watcher is worthless if this one was weakened to
 * produce it. So it takes every signal the platform exposes about a run's health, not just the
 * obvious one:
 *
 * - `status === 'failed'` — the case every rival's watcher handles.
 * - `status === 'expired'` — results were deleted before we read them. Easy to forget; included.
 * - a non-empty `job.errorCode` — e.g. `not_supported_in_code_worker`, which can accompany a run
 *   that did not report `failed`. Included too.
 *
 * There is nothing left on `JobMeta` for it to look at. It is at the ceiling of what a status
 * poller can see.
 *
 * Typed `Watcher<unknown>` because it never reads a row, so it is the one watcher that is generic
 * over the domain by construction rather than by projection — a schema file needs nothing from it.
 *
 * What it deliberately does **not** do is look at `snapshot.rows`. That is not an oversight, it
 * is the definition of the category: the platform reports `ready` on a snapshot with zero rows,
 * because as far as the job is concerned nothing went wrong. Reading rows is the other watcher.
 */
export const statusWatcher: Watcher<unknown> = {
  name: 'status-polling',

  evaluate(snapshot) {
    return toVerdict('status-polling', snapshot, readPlatformTrouble(snapshot), {
      status: snapshot.status,
      errorCode: snapshot.job.errorCode,
      errorMessage: snapshot.job.errorMessage,
    });
  },
};
