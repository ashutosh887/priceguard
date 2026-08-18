/**
 * ⚠️ ONE-HOUR SPIKE — DELETE IF IT DOES NOT PAY FOR ITSELF.
 *
 * `docs/notes/FINAL.md` §3 cuts the heal-vs-rebuild classifier outright: it was dismissed
 * independently in the idea pool, and four of six judge passes called its spike
 * unsupported. The only reason this file exists is the one hour reserved to check whether
 * `not_supported_in_code_worker` hands the distinction over for free.
 *
 * So it stays deliberately stupid: two signals, no inference, no scoring, no thresholds.
 * If it is still this thin at the end of the hour, that is the answer and the file goes —
 * and nothing else in the repo may grow a dependency on it beyond this one function.
 */

import type { Snapshot } from '../core/types.js';
import { EXTRACTED_FIELDS } from '../core/types.js';
import { REBUILD_ERROR_CODE } from './snapshot.js';

export type FailureClass = 'heal' | 'rebuild' | 'unknown';

/**
 * Which repair, if any, this snapshot argues for.
 *
 * - `'rebuild'` — the collector's worker type is frozen at build time and the template hit
 *   a browser-only function. No heal prompt can fix that, and attempting one bills page
 *   loads on create, run and heal for a fix that cannot land.
 * - `'heal'` — rows still arrive but every extracted field is empty: the classic moved
 *   selector, which is exactly what the AI refactor is good at.
 * - `'unknown'` — everything else. Saying nothing is cheaper than saying the wrong thing.
 */
export function classifyFailure(snapshot: Snapshot): FailureClass {
  if (snapshot.job.errorCode === REBUILD_ERROR_CODE) return 'rebuild';
  if (fieldsEmptiedWhileRowCountHolds(snapshot)) return 'heal';
  return 'unknown';
}

/**
 * Rows present, content gone.
 *
 * This is the single-snapshot proxy for "fields emptied while row count holds": the real
 * comparison against a rolling baseline belongs to the drift watcher, which owns the
 * history. Here, `rows.length > 0` stands in for the row count holding.
 */
function fieldsEmptiedWhileRowCountHolds(snapshot: Snapshot): boolean {
  if (snapshot.rows.length === 0) return false;
  return snapshot.rows.every((row) => EXTRACTED_FIELDS.every((field) => row[field] === null));
}
