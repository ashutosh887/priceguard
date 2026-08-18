import type { Snapshot, Verdict } from '../core/types.js';

/**
 * Trouble the platform itself is already admitting to.
 *
 * Shared by both watchers on purpose. The drift watcher is meant to be a strict *superset* of the
 * status poller — adopting it must never cost you a break the naive watcher would have caught —
 * so the two read this signal through the same function rather than through two implementations
 * that could drift apart.
 */
export function readPlatformTrouble(snapshot: Snapshot): string[] {
  const reasons: string[] = [];

  if (snapshot.status === 'failed') {
    reasons.push(`job status is 'failed'`);
  }
  if (snapshot.status === 'expired') {
    reasons.push(`job status is 'expired' — results were deleted before we read them`);
  }
  // Truthiness rather than a null check: an empty-string errorCode is a field the envelope left
  // blank, not an error, and firing on it would be a free false alarm.
  if (snapshot.job.errorCode) {
    reasons.push(`job reported errorCode '${snapshot.job.errorCode}'`);
  }

  return reasons;
}

/**
 * Build a verdict so that `fired` can never disagree with `reasons`.
 *
 * The `Verdict` contract says `reasons` is empty when `fired` is false; deriving one from the
 * other makes that true by construction instead of by review.
 */
export function toVerdict(
  watcher: string,
  snapshot: Snapshot,
  reasons: string[],
  evidence: Record<string, number | string | null>,
): Verdict {
  return {
    watcher,
    snapshotId: snapshot.snapshotId,
    fired: reasons.length > 0,
    reasons,
    evidence,
  };
}
