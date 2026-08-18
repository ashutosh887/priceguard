/**
 * The loop the whole hackathon is themed on:
 *
 *     run -> inspect -> heal (specific prompt) -> review preview_result -> approve -> verify
 *
 * Three properties are built into the code rather than demonstrated once on camera:
 *
 * 1. **The collector id never changes.** It is asserted after the heal, after the approval, and
 *    after the verify run, and a mismatch throws `CollectorIdChangedError` rather than logging a
 *    warning. If the id could move, the rolling baseline would be describing a different scraper
 *    and every claim the board makes afterwards would be about the wrong thing.
 *
 * 2. **A failed heal is non-destructive, and says so.** Every failure path returns
 *    `mutation: 'none'` with the collector confirmed unchanged — which is not our promise, it is
 *    the platform's: the CLI's own `print_heal_recovery_note` tells the operator the scraper "is
 *    unchanged and still works as it did before". The one exception is honest rather than
 *    convenient: once the approval POST has been accepted, a later failure reports
 *    `mutation: 'unknown'`, because from that moment we genuinely cannot promise otherwise.
 *
 * 3. **"The board is correct again" is measured, not asserted.** Verification re-runs the same
 *    collector and re-scores it with the same watcher against the *same* baseline object that
 *    produced the original verdict. If it still fires, the outcome is `not-fixed` and the loop
 *    says so as loudly as it would have said `healed`.
 *
 * Nothing here spawns a process directly: every invocation goes through the injected
 * `BrightDataCli`, whose `CommandRunner` is a fake in tests. This file has never billed a credit.
 */

import { REBUILD_ERROR_CODE, type BrightDataCli, type HealEnvelope } from '../brightdata/index.js';
import type { Baseline, Clock, Snapshot, Verdict, Watcher } from '../core/types.js';
import { createDriftWatcher } from '../watch/index.js';
import { estimateLoopCost, formatCostEstimate } from './cost.js';
import { diffPreview } from './diff.js';
import { CollectorIdChangedError, HealRefusedError } from './errors.js';
import { buildHealPrompt, MAX_HEAL_PROMPT_CHARS } from './prompt.js';
import { renderPreviewDiff } from './render.js';
import type {
  Approver,
  HealLoopResult,
  HealOutcome,
  HealPrompt,
  PreviewDiff,
  TemplateMutation,
} from './types.js';

/** The platform can park a heal at the gate more than once; the CLI handles it, so we do too. */
const DEFAULT_MAX_APPROVAL_ROUNDS = 3;

/** Statuses the CLI emits when the heal is parked awaiting a human. */
const AWAITING_APPROVAL = 'awaiting_approval';
/** The CLI's terminal success status, from `DONE_STATUS` in `dist/commands/scraper.js`. */
const DONE = 'done';
/** Emitted by `scraper approve --reject` once the platform has discarded the proposal. */
const REJECTED = 'rejected';

export interface HealLoopOptions {
  /** Injected. Tests pass one built on a fake `CommandRunner`; nothing here spawns a process. */
  cli: BrightDataCli;
  collectorId: string;
  /** The capture the drift watcher fired on. */
  broken: Snapshot;
  /** The baseline that verdict was scored against. The verify re-run is scored against this same object. */
  baseline: Baseline | null;
  /** The verdict that triggered the loop. A loop that starts without one is a loop spending credits on nothing. */
  verdict: Verdict;
  /** The collector's input URLs. Required: the verify re-run has to have something to run over. */
  urls: readonly string[];
  /** The last known good capture, used for the worked example in the prompt. */
  healthy?: Snapshot | undefined;
  /** Defaults to `createDriftWatcher()`. Injected so verification uses the same rules as detection. */
  watcher?: Watcher;
  /**
   * The approval gate's decision function. Required unless `autoApprove` is set — and validated
   * before the first billed call, so a missing reviewer costs nothing rather than a wasted heal.
   */
  approver?: Approver;
  /**
   * Use `heal --auto-approve` instead of stopping at the gate.
   *
   * Costs you the diff entirely: the CLI only attaches `preview_result` to an
   * `awaiting_approval` envelope, so this path has nothing to review. See `gate.ts`.
   */
  autoApprove?: boolean;
  /**
   * Send `--auto-save`. **Defaults to true, and the loop depends on it.**
   *
   * `auto_save` is what persists the approved template. Without it the refactor can complete
   * while the collector still runs the old code, and the verify re-run would then measure the
   * template we did not heal — turning the one measured claim in this project into a
   * coincidence. The flag is exposed only so the behaviour is visible, not because turning it
   * off is a good idea.
   */
  autoSave?: boolean;
  /** Polling timeout in seconds, passed through to `--timeout`. Heals run into the minutes. */
  timeoutSeconds?: number;
  /** Compute and report the cost, then stop. Nothing is invoked, nothing is billed. */
  dryRun?: boolean;
  /** Refuse to start when the estimated remaining page loads exceed this. */
  maxPageLoads?: number;
  maxApprovalRounds?: number;
  /** Override the generated prompt. Still validated against the 1,000-char cap. */
  promptText?: string;
  /** Heal even though the watcher did not fire. Off by default: do not pay to fix what works. */
  force?: boolean;
  clock?: Clock;
  /** Progress lines — the cost preflight and the stage markers. The diff is printed by the gate. */
  log?: (line: string) => void;
}

export async function runHealLoop(options: HealLoopOptions): Promise<HealLoopResult> {
  const clock = options.clock ?? ((): Date => new Date());
  const log = options.log ?? ((): void => {});
  const watcher = options.watcher ?? createDriftWatcher();
  const autoSave = options.autoSave ?? true;
  const maxRounds = options.maxApprovalRounds ?? DEFAULT_MAX_APPROVAL_ROUNDS;

  const prompt = preflight(options);
  const cost = estimateLoopCost({ urlCount: options.urls.length, detectRunAlreadySpent: true });
  log(formatCostEstimate(cost));

  const state = new LoopState(options.collectorId, cost, prompt);

  if (options.dryRun === true) {
    return state.finish('planned', 'none', [
      'DRY RUN: the cost above was computed and nothing was invoked. No page loads were billed.',
    ]);
  }

  if (options.maxPageLoads !== undefined && cost.remaining.max > options.maxPageLoads) {
    throw new HealRefusedError(
      `this loop could bill up to ${cost.remaining.max} more page loads and the ceiling is ` +
        `${options.maxPageLoads}`,
    );
  }

  /* -- 1. heal ------------------------------------------------------------------------- */

  log(`HEAL: ${options.collectorId} <- ${prompt.length} char prompt`);
  const url = affectedUrl(options);
  let heal;
  try {
    heal = await options.cli.scraperHeal({
      collectorId: options.collectorId,
      prompt: prompt.text,
      ...(options.autoApprove === true ? { autoApprove: true, autoSave } : {}),
      ...(url === undefined ? {} : { url }),
      ...(options.timeoutSeconds === undefined ? {} : { timeoutSeconds: options.timeoutSeconds }),
    });
  } catch (error) {
    // The CLI died without leaving a parseable envelope — a network failure, a bad key, a 429
    // that outlasted its retries. The trigger either never landed or never completed, so the
    // collector is untouched.
    return state.finish('failed', 'none', [
      `The heal command failed: ${(error as Error).message}`,
      untouched(options.collectorId),
    ]);
  }

  state.record(heal.envelopePath);
  state.healEnvelope = assertSameCollector('heal', options.collectorId, heal.value);

  if (heal.value.status !== AWAITING_APPROVAL && heal.value.status !== DONE) {
    const mutated = mutationAfterHealFailure(heal.value, options.autoApprove === true);
    return state.finish('failed', mutated, [
      `The heal did not complete: status "${heal.value.status}"` +
        (heal.value.error === null ? '.' : ` — ${heal.value.error}`),
      mutated === 'none' ? untouched(options.collectorId) : unknownMutation(options.collectorId),
    ]);
  }

  /* -- 2. the approval gate ------------------------------------------------------------ */

  let envelope = heal.value;
  let mutation: TemplateMutation = 'none';

  if (envelope.status === DONE) {
    // Either `--auto-approve` polled through the gate, or the platform never raised one. Both
    // mean the template changed, and neither hands back a preview to review.
    mutation = 'applied';
    state.messages.push(
      options.autoApprove === true
        ? 'Approved automatically via --auto-approve. The CLI attaches preview_result only to an ' +
          'awaiting_approval envelope, so there was no diff to review on this path.'
        : 'The platform applied the heal without raising an approval gate.',
    );
  } else {
    const gate = await runApprovalGate({
      cli: options.cli,
      collectorId: options.collectorId,
      broken: options.broken,
      prompt: prompt.text,
      envelope,
      approver: options.approver as Approver,
      autoSave,
      maxRounds,
      clock,
      state,
      ...(options.timeoutSeconds === undefined ? {} : { timeoutSeconds: options.timeoutSeconds }),
    });

    envelope = gate.envelope;
    state.diff = gate.diff;
    state.approveEnvelope = gate.approveEnvelope;

    if (gate.outcome !== null) return state.finish(gate.outcome, gate.mutation, gate.messages);
    mutation = gate.mutation;
    state.messages.push(...gate.messages);
  }

  /* -- 3. verify ----------------------------------------------------------------------- */

  log(`VERIFY: re-running ${options.collectorId} over ${options.urls.length} URLs`);
  let run;
  try {
    run = await options.cli.scraperRun({
      collectorId: options.collectorId,
      urls: options.urls,
      ...(options.timeoutSeconds === undefined ? {} : { timeoutSeconds: options.timeoutSeconds }),
    });
  } catch (error) {
    return state.finish('failed', mutation, [
      `The template was changed, but the verify re-run failed: ${(error as Error).message}`,
      'So "the board is correct again" is UNPROVEN. Re-run the collector before trusting the board.',
    ]);
  }

  state.record(run.envelopePath);
  assertSameCollectorId('verify', options.collectorId, run.value.collectorId);

  // A verify run that did not itself complete is not evidence that the heal failed. Scoring it
  // would report the CLI's own exit code back as a drift finding and call the board broken on
  // the strength of it, which is the same confusion between "the job" and "the data" that this
  // whole project exists to argue against — just pointed the other way.
  if (run.value.status === 'failed') {
    return state.finish('failed', mutation, [
      `The template was changed, but the verify re-run did not complete (status ` +
        `"${run.value.status}"${run.value.job.errorCode === null ? '' : `, ${run.value.job.errorCode}`}).`,
      'So "the board is correct again" is UNPROVEN. Re-run the collector before trusting the board.',
    ]);
  }

  const after = watcher.evaluate(run.value, options.baseline);
  state.verify = {
    snapshot: run.value,
    verdict: after,
    before: options.verdict,
    baseline: options.baseline,
  };

  return state.finish(after.fired ? 'not-fixed' : 'healed', mutation, [
    after.fired
      ? `The heal was applied but ${after.watcher} still fires on the re-run: ` +
        `${after.reasons.join('; ')}. The board is NOT correct yet.`
      : `${after.watcher} scores the re-run clean against the same baseline. The board is correct again.`,
    `Collector id ${options.collectorId} is unchanged across heal, approve and verify — asserted, not assumed.`,
  ]);
}

/* ---------------------------------------------------------------------- preflight -- */

/**
 * Everything that can be refused for free.
 *
 * Runs before the first billed call, and throws rather than returning a result: these are all
 * caller mistakes, and a caller that mishandles them would otherwise spend real credits finding
 * out. `BrightDataCli` applies the same policy to over-long prompts.
 */
function preflight(options: HealLoopOptions): HealPrompt {
  if (options.collectorId.trim().length === 0) {
    throw new HealRefusedError('no collector id');
  }
  if (options.urls.length === 0) {
    throw new HealRefusedError('no URLs to verify against — a heal we cannot verify is a guess');
  }
  if (options.broken.collectorId !== options.collectorId) {
    throw new HealRefusedError(
      `the broken snapshot belongs to collector ${options.broken.collectorId}, not ` +
        `${options.collectorId} — healing on another collector's evidence`,
    );
  }
  if (!options.verdict.fired && options.force !== true) {
    throw new HealRefusedError(
      'the watcher did not fire, so there is nothing to heal (pass force to override)',
    );
  }
  // `not_supported_in_code_worker` means the collector's frozen worker type cannot do what the
  // template needs — a browser-only call from a Code worker. No prompt can fix that; it is a
  // rebuild. Healing it anyway bills the heal and the verify re-run for a fix that cannot land.
  //
  // Read straight off the named error code rather than through `classifyFailure`, which is a
  // one-hour spike that says in its own header that nothing may depend on it.
  if (options.broken.job.errorCode === REBUILD_ERROR_CODE) {
    throw new HealRefusedError(
      `the collector failed with ${REBUILD_ERROR_CODE}: the worker type is frozen at build time, ` +
        'so this is a rebuild, not a heal — a heal would bill page loads for a fix that cannot land',
    );
  }
  if (options.autoApprove !== true && options.approver === undefined) {
    throw new HealRefusedError(
      'the attended path needs an approver (pass one, or set autoApprove to skip the gate)',
    );
  }

  if (options.promptText !== undefined) {
    const text = options.promptText.trim();
    if (text.length === 0) throw new HealRefusedError('the supplied prompt is empty');
    if (text.length > MAX_HEAL_PROMPT_CHARS) {
      throw new HealRefusedError(
        `the supplied prompt is ${text.length} chars; the platform caps it at ${MAX_HEAL_PROMPT_CHARS}`,
      );
    }
    return {
      text,
      length: text.length,
      included: [],
      dropped: [],
      fields: [],
      droppedFields: [],
    };
  }

  return buildHealPrompt({
    broken: options.broken,
    baseline: options.baseline,
    verdict: options.verdict,
    healthy: options.healthy,
    url: affectedUrl(options),
  });
}

function affectedUrl(options: HealLoopOptions): string | undefined {
  return options.broken.rows[0]?.url ?? options.urls[0];
}

/* --------------------------------------------------------------------------- gate -- */

interface GateInput {
  cli: BrightDataCli;
  collectorId: string;
  broken: Snapshot;
  prompt: string;
  envelope: HealEnvelope;
  approver: Approver;
  autoSave: boolean;
  maxRounds: number;
  clock: Clock;
  state: LoopState;
  timeoutSeconds?: number;
}

interface GateResult {
  envelope: HealEnvelope;
  /** The `approve` / `reject` envelope, or `null` when that command never returned one. */
  approveEnvelope: HealEnvelope | null;
  diff: PreviewDiff | null;
  mutation: TemplateMutation;
  /** Non-null when the loop is over — rejected or failed. `null` means carry on to verify. */
  outcome: HealOutcome | null;
  messages: string[];
}

/**
 * Show the diff, take a decision, act on it — as many times as the platform asks.
 *
 * The multi-round shape is not defensive padding: `handle_approve_scraper` in the pinned CLI
 * explicitly handles a resumed job hitting another approval gate, and a loop that assumed one
 * round would leave a heal parked forever with the operator told it had finished.
 */
async function runApprovalGate(input: GateInput): Promise<GateResult> {
  let envelope = input.envelope;
  let diff: PreviewDiff | null = null;
  const messages: string[] = [];

  for (let round = 1; round <= input.maxRounds; round += 1) {
    diff = diffPreview(input.broken, envelope.previewResult, {
      collectorId: input.collectorId,
      capturedAt: input.clock().toISOString(),
    });
    const rendered = renderPreviewDiff(diff, {
      collectorId: input.collectorId,
      round,
      viewUrl: envelope.viewUrl,
      diffSummary: envelope.diffSummary,
    });

    const decision = await input.approver({
      collectorId: input.collectorId,
      round,
      prompt: input.prompt,
      envelope,
      diff,
      rendered,
    });
    messages.push(`Round ${round}: ${decision.approve ? 'APPROVED' : 'REJECTED'} — ${decision.reason}`);

    let response;
    try {
      response = await input.cli.scraperApprove(input.collectorId, {
        ...(decision.approve ? { autoSave: input.autoSave } : { reject: true }),
        ...(input.timeoutSeconds === undefined ? {} : { timeoutSeconds: input.timeoutSeconds }),
      });
    } catch (error) {
      return {
        envelope,
        approveEnvelope: null,
        diff,
        // The approval POST may or may not have been accepted before the process died. On a
        // reject nothing can have been applied; on an approve we cannot honestly say.
        mutation: decision.approve ? 'unknown' : 'none',
        outcome: 'failed',
        messages: [
          ...messages,
          `The ${decision.approve ? 'approve' : 'reject'} command failed: ${(error as Error).message}`,
          decision.approve ? unknownMutation(input.collectorId) : untouched(input.collectorId),
        ],
      };
    }

    input.state.record(response.envelopePath);
    envelope = assertSameCollector('approve', input.collectorId, response.value);

    if (!decision.approve) {
      return {
        envelope,
        approveEnvelope: envelope,
        diff,
        mutation: 'none',
        outcome: 'rejected',
        messages: [
          ...messages,
          `The proposed template was rejected (status "${envelope.status}").`,
          untouched(input.collectorId),
          'Re-run the loop with a sharper prompt: the heal is billed either way, so the next one ' +
            'should say something the last one did not.',
        ],
      };
    }

    if (envelope.status === DONE) {
      return { envelope, approveEnvelope: envelope, diff, mutation: 'applied', outcome: null, messages };
    }
    if (envelope.status === REJECTED) {
      // Defensive: we approved, the platform reports rejected. Believe the platform.
      return {
        envelope,
        approveEnvelope: envelope,
        diff,
        mutation: 'none',
        outcome: 'rejected',
        messages: [...messages, 'The platform reported the heal as rejected.', untouched(input.collectorId)],
      };
    }
    if (envelope.status !== AWAITING_APPROVAL) {
      return {
        envelope,
        approveEnvelope: envelope,
        diff,
        mutation: 'unknown',
        outcome: 'failed',
        messages: [
          ...messages,
          `Approval finished with status "${envelope.status}"` +
            (envelope.error === null ? '.' : ` — ${envelope.error}`),
          unknownMutation(input.collectorId),
        ],
      };
    }
    // Still awaiting: the platform raised a second gate. Round again.
  }

  return {
    envelope,
    approveEnvelope: envelope,
    diff,
    mutation: 'unknown',
    outcome: 'failed',
    messages: [
      `Still awaiting approval after ${input.maxRounds} rounds; stopping rather than looping.`,
      unknownMutation(input.collectorId),
    ],
  };
}

/* --------------------------------------------------------------- collector identity -- */

/**
 * The assertion the whole submission rests on.
 *
 * A heal repairs a collector in place: `POST /dca/collectors/{id}/refactor_template` and
 * `.../resume_automation_job` both take the id and give it back. If the id we get back is not the
 * id we sent, then whatever we healed is not what our baseline describes, and the safest thing
 * this code can do is stop making claims.
 */
export function assertSameCollectorId(stage: string, expected: string, observed: string): void {
  if (observed !== expected) throw new CollectorIdChangedError(stage, expected, observed);
}

function assertSameCollector(stage: string, expected: string, envelope: HealEnvelope): HealEnvelope {
  assertSameCollectorId(stage, expected, envelope.collectorId);
  return envelope;
}

/* ------------------------------------------------------------------------ messages -- */

/**
 * The non-destructive guarantee, in the operator's words rather than ours.
 *
 * The CLI prints the same sentence from `print_heal_recovery_note` on every failing heal path:
 * the scraper "is unchanged and still works as it did before". Repeating it here means the
 * result object can be trusted without reading stderr.
 */
function untouched(collectorId: string): string {
  return (
    `NOTHING WAS MUTATED. Collector ${collectorId} is unchanged and still works exactly as it ` +
    'did before this loop ran. The existing template is still installed and still running.'
  );
}

function unknownMutation(collectorId: string): string {
  return (
    `MUTATION UNKNOWN. The approval was accepted before the failure, so collector ${collectorId} ` +
    'may or may not be running the new template. Inspect it before the next scheduled run — ' +
    'this is deliberately not reported as "unchanged", because we cannot prove that.'
  );
}

/**
 * A heal that failed before the gate leaves the collector alone; a heal that failed *after* an
 * auto-approve resume cannot make that promise. `resume_failed` and `poll_failed` on the
 * `--auto-approve` path are the two statuses that sit on the far side of that line.
 */
function mutationAfterHealFailure(envelope: HealEnvelope, autoApprove: boolean): TemplateMutation {
  if (!autoApprove) return 'none';
  return envelope.status === 'resume_failed' || envelope.status === 'poll_failed' ? 'unknown' : 'none';
}

/* --------------------------------------------------------------------------- state -- */

/** Accumulates the audit trail so every return path reports the same shape. */
class LoopState {
  healEnvelope: HealEnvelope | null = null;
  approveEnvelope: HealEnvelope | null = null;
  diff: PreviewDiff | null = null;
  verify: HealLoopResult['verify'] = null;
  readonly envelopePaths: string[] = [];
  readonly messages: string[] = [];

  constructor(
    private readonly collectorId: string,
    private readonly cost: HealLoopResult['cost'],
    private readonly prompt: HealPrompt,
  ) {}

  record(envelopePath: string): void {
    this.envelopePaths.push(envelopePath);
  }

  finish(outcome: HealOutcome, mutation: TemplateMutation, messages: string[]): HealLoopResult {
    return {
      collectorId: this.collectorId,
      outcome,
      mutation,
      cost: this.cost,
      prompt: this.prompt,
      healEnvelope: this.healEnvelope,
      approveEnvelope: this.approveEnvelope,
      diff: this.diff,
      verify: this.verify,
      envelopePaths: [...this.envelopePaths],
      messages: [...this.messages, ...messages],
    };
  }
}
