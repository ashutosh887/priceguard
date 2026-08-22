/**
 * What a heal did, as a ledger row.
 *
 * `npm run heal` printed its result to a terminal and then forgot it. The only writer of a heal
 * event was a human typing `npm run archive -- --record-heal --gate … --outcome …` afterwards, which
 * means the hackathon's central claim,
 *
 *     the Collector ID never changes across a heal
 *
 *. Was recorded by the same person making the claim, if they remembered. This module closes that:
 * the loop's own result is translated here and written by the loop itself, so `collectorIdChanged`
 * is a row per real heal rather than a sentence in a README.
 *
 * Pure except for `recordHealAttempt`, and that one cannot throw. A heal spends credits and rewrites
 * a live template; losing one to a logging error would be indefensible, so a ledger that is
 * unreachable produces a warning and an exit code that still describes the *heal*.
 *
 * Lives under `src/archive/` rather than in `src/heal/` on purpose. This is the only file that knows
 * both vocabularies, and the boundary rule is one-directional: the archive may read the heal path's
 * types, the heal path may not import the archive except through a dynamic `import()`.
 */

import type { HealLoopResult, HealOutcome as LoopOutcome } from '../heal/types.js';
import { buildHealEvent } from './ledger.js';
import type { EventLedger, HealEvent, HealGate, HealOutcome, LedgerWriteResult } from './ledger.js';

/**
 * What the human gate did, read off the result rather than passed in.
 *
 * `failed` is the interesting one: the loop's own docs say it means "never reached the gate, or died
 * at it", and those are different rows. An approve envelope came back means the gate was passed and
 * the failure is downstream, which is also the case where `mutation` is `unknown` and somebody has
 * to go and look at the collector. No envelope means nothing was ever approved.
 */
export function healGateOf(result: Pick<HealLoopResult, 'outcome' | 'approveEnvelope'>): HealGate {
  switch (result.outcome) {
    case 'planned':
      return 'dry-run';
    case 'rejected':
      return 'rejected';
    case 'healed':
    case 'not-fixed':
      return 'approved';
    case 'failed':
      return result.approveEnvelope === null ? 'refused' : 'approved';
  }
}

/**
 * The loop's five outcomes in the ledger's five words.
 *
 * A bijection, deliberately. A mapping that collapsed two loop outcomes into one row would make
 * the ledger less informative than the terminal output it replaces.
 *
 * - `not-fixed` becomes `unverified`: the template was applied and the verify re-run still fired, so
 *   nothing is verified. It is not `failed`. A heal that ran, was approved and did not work is a
 *   different fact from one that fell over.
 * - `rejected` becomes `refused`: the reviewer looked at the diff and said no. `gate` says who.
 */
export function healOutcomeOf(outcome: LoopOutcome): HealOutcome {
  switch (outcome) {
    case 'healed':
      return 'healed';
    case 'planned':
      return 'planned';
    case 'not-fixed':
      return 'unverified';
    case 'rejected':
      return 'refused';
    case 'failed':
      return 'failed';
  }
}

export interface HealEventInput {
  result: HealLoopResult;
  /** Which watcher's verdict the loop acted on. */
  trigger: string;
  /** The heal-vs-rebuild verdict computed before the first billed call, when there was one. */
  classification?: string;
  /** ISO 8601, from before the first billed call. Part of the event id. */
  startedAt: string;
  recordedAt: string;
}

/**
 * One finished loop as a heal event.
 *
 * `collectorIdAfter` is read off the last envelope the *platform* returned, not copied from the id
 * we sent. The loop already asserts they match and throws `CollectorIdChangedError` when they do
 * not: but a field whose value is `x` because it was assigned from `x` is not evidence of
 * anything, and this one is the thesis. See `healEventForIdChange` for the case that falsifies it.
 *
 * `pageLoads` is the loop's ceiling, labelled `upper-bound`: `estimateLoopCost` prices the heal as a
 * range because the CLI posts `custom_input: []` and the platform decides how many pages to load.
 * A dry run is the one exactly-known figure. It spends nothing, and zero is a measurement.
 */
export function healEventForResult(input: HealEventInput): HealEvent {
  const { result } = input;
  const observed =
    result.approveEnvelope?.collectorId ?? result.healEnvelope?.collectorId ?? result.collectorId;

  const planned = result.outcome === 'planned';

  return buildHealEvent({
    collectorIdBefore: result.collectorId,
    collectorIdAfter: observed,
    startedAt: input.startedAt,
    recordedAt: input.recordedAt,
    trigger: input.trigger,
    ...(input.classification === undefined ? {} : { classification: input.classification }),
    prompt: result.prompt.text,
    gate: healGateOf(result),
    outcome: healOutcomeOf(result.outcome),
    pageLoads: planned ? 0 : result.cost.remaining.max,
    pageLoadsBasis: planned ? 'measured' : 'upper-bound',
  });
}

/**
 * The event that would falsify the thesis, written before the failure propagates.
 *
 * `CollectorIdChangedError` is fatal by design: the loop stops, so there is no `HealLoopResult` to
 * translate. Recording it anyway is the whole reason `collectorIdChanged` is a boolean instead of a
 * claim: `{ kind: 'heal', collectorIdChanged: true }` returning nothing is only evidence if a
 * `true` could ever have been written.
 */
export function healEventForIdChange(input: {
  collectorIdBefore: string;
  /** The id the platform answered with. */
  observed: string;
  startedAt: string;
  recordedAt: string;
  trigger: string;
  prompt: string;
  /** The loop's ceiling: it had already started billing when the mismatch showed up. */
  pageLoads: number | null;
}): HealEvent {
  return buildHealEvent({
    collectorIdBefore: input.collectorIdBefore,
    collectorIdAfter: input.observed,
    startedAt: input.startedAt,
    recordedAt: input.recordedAt,
    trigger: input.trigger,
    prompt: input.prompt,
    gate: 'refused',
    outcome: 'failed',
    pageLoads: input.pageLoads,
    pageLoadsBasis: input.pageLoads === null ? 'unknown' : 'upper-bound',
  });
}

/** What the attempt to record amounted to, as one line the command prints either way. */
export interface HealRecordAttempt {
  recorded: boolean;
  /** Always populated. A silent ledger write is indistinguishable from no ledger. */
  note: string;
  written: LedgerWriteResult | null;
}

/**
 * Writes one heal event, and never throws.
 *
 * The failure mode this exists for: the cluster is asleep, the IP is not on the Atlas access list,
 * the network is a conference wifi. All three are ordinary, none of them is a reason to turn a heal
 * that already spent credits and already rewrote a template into a non-zero exit code about
 * logging. So the error is returned as a warning line for stderr, and the caller's exit code stays
 * a statement about the heal.
 */
export async function recordHealAttempt(
  ledger: EventLedger,
  event: HealEvent,
): Promise<HealRecordAttempt> {
  try {
    const written = await ledger.record([event]);
    if (written.inserted === 0) {
      return {
        recorded: false,
        written,
        note:
          `the ledger already holds heal ${event._id}, so nothing was written. A heal is an ` +
          'attempt that happened and is never rewritten.',
      };
    }
    return {
      recorded: true,
      written,
      note:
        `recorded to the heal ledger: ${event._id} · gate ${event.gate} · outcome ${event.outcome} · ` +
        `collector id ${event.collectorIdChanged ? 'CHANGED' : 'unchanged'}. ` +
        'Read it back with `npm run archive -- --events --kind heal`.',
    };
  } catch (error) {
    return {
      recorded: false,
      written: null,
      note:
        `the heal is done and the ledger did not take it: ${error instanceof Error ? error.message : String(error)}\n` +
        `  Nothing above is affected. Re-record it by hand with \`npm run archive -- --record-heal ` +
        `--collector ${event.collectorId} --gate ${event.gate} --outcome ${event.outcome}\`.`,
    };
  }
}
