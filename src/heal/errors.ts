/**
 * Typed failures for the heal path.
 *
 * The heal loop spends credits and rewrites production extraction logic, so its failures are
 * not interchangeable. Each class below answers a different question for the operator:
 * *did anything change?*, *is the collector still the one we started with?*, *is it safe to
 * retry?* A single `Error` with a message string cannot be branched on, and every branch here
 * is one the nightly run has to take without a human.
 */

import { BrightDataError } from '../brightdata/index.js';

/**
 * The collector id moved during the loop. This must never happen, and if it does the run stops.
 *
 * The whole thesis of the submission is that a heal repairs a collector **in place** — the id
 * survives, so every snapshot before and after the heal belongs to the same series and the
 * rolling baseline stays valid. If the id changed, then what we healed is not what we measured,
 * the baseline describes a different scraper, and every number the board shows afterwards is
 * about the wrong thing. That is a silent-corruption bug of exactly the kind this project exists
 * to catch, so it is fatal by design rather than a warning nobody reads.
 */
export class CollectorIdChangedError extends BrightDataError {
  readonly expected: string;
  readonly observed: string;
  /** Where the mismatch showed up: `heal`, `approve`, or `verify`. */
  readonly stage: string;

  constructor(stage: string, expected: string, observed: string) {
    super(
      `collector id changed at the ${stage} stage: expected ${expected}, got ${observed}. ` +
        'A heal repairs a collector in place and must keep its id; a new id means the baseline ' +
        'and every snapshot before it describe a different scraper.',
    );
    this.stage = stage;
    this.expected = expected;
    this.observed = observed;
  }
}

/**
 * The loop refused to start.
 *
 * Raised only *before* the first billed call — a bad prompt, no approver on the attended path, a
 * cost estimate over the caller's ceiling, a snapshot whose failure is a rebuild rather than a
 * heal. Nothing has been spent and nothing has been touched when this is thrown.
 */
export class HealRefusedError extends BrightDataError {
  readonly reason: string;

  constructor(reason: string) {
    super(`refusing to start the heal loop: ${reason} (nothing was spent, nothing was changed)`);
    this.reason = reason;
  }
}
