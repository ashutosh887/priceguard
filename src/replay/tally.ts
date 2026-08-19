/**
 * The counting behind a `WatcherScore`, in one place.
 *
 * Two harnesses now score watchers — the mutation replay in `scorer.ts` and the chronological
 * walk over the held-out archive in `heldout/score.ts` — and the one property that must hold in
 * both is that **a catch rate can never be reported without the false-alarm rate beside it**.
 * Keeping the tally and its collapse here is what makes that structural rather than remembered:
 * neither harness can build a `WatcherScore` while looking at only half the counts.
 */

import type { WatcherScore } from './types.js';

/**
 * The false-alarm ceiling every gate in the repo measures against.
 *
 * 0.1: a detector that cries wolf on more than one ordinary night in ten is worse than the status
 * polling it replaces, because the operator stops reading it and then it is not there for the
 * night that matters. Exported from here — beside the arithmetic that produces the rate — because
 * it was previously a bare `0.1` written out separately in the mutation gate, the held-out gate and
 * the site build, three copies of one decision that nothing stopped from drifting apart.
 */
export const MAX_FALSE_ALARM_RATE = 0.1;

/** Mutable counts for one watcher, collapsed into a `WatcherScore` at the end. */
export interface Tally {
  caught: number;
  totalBreaks: number;
  falseAlarms: number;
  totalOrdinary: number;
}

export function emptyTally(): Tally {
  return { caught: 0, totalBreaks: 0, falseAlarms: 0, totalOrdinary: 0 };
}

/** Records one trial: was a break expected, and did the watcher fire? */
export function record(tally: Tally, expectBreak: boolean, fired: boolean): void {
  if (expectBreak) {
    tally.totalBreaks += 1;
    if (fired) tally.caught += 1;
  } else {
    tally.totalOrdinary += 1;
    if (fired) tally.falseAlarms += 1;
  }
}

export function toScore(watcher: string, tally: Tally | undefined): WatcherScore {
  const counts = tally ?? emptyTally();
  return {
    watcher,
    caught: counts.caught,
    totalBreaks: counts.totalBreaks,
    falseAlarms: counts.falseAlarms,
    totalOrdinary: counts.totalOrdinary,
    catchRate: ratio(counts.caught, counts.totalBreaks),
    falseAlarmRate: ratio(counts.falseAlarms, counts.totalOrdinary),
  };
}

/** A rate with no trials behind it is 0, never `NaN` — it gets printed. */
function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}
