/**
 * The vocabulary of the heal path.
 *
 * The loop this describes is the one the hackathon is themed on:
 *
 *     run -> inspect -> heal (with a specific prompt) -> review preview_result -> approve -> verify
 *
 * Two invariants shape every type here:
 *
 * 1. **The collector id never changes.** It is carried on every result and asserted at every
 *    stage rather than assumed — see `CollectorIdChangedError`.
 * 2. **Whether anything was mutated is always stated, never inferred.** A failed heal leaves the
 *    existing scraper working, and the operator must be able to read that off the result object
 *    without parsing prose. Hence `TemplateMutation`.
 */

import type { HealEnvelope } from '../brightdata/index.js';
import type { Baseline, ExtractedField, Snapshot, Verdict } from '../core/types.js';

/* ---------------------------------------------------------------------- prompt -- */

/**
 * Ordered by priority, highest first. When the 1,000-character budget runs out, sections are
 * dropped from the bottom of this list — see `buildHealPrompt` for the full truncation rule.
 */
export type HealPromptSectionId =
  | 'instruction'
  | 'fields'
  | 'rows'
  | 'expected'
  | 'url'
  | 'guard'
  | 'signals';

export interface HealPromptSection {
  id: HealPromptSectionId;
  text: string;
}

export interface HealPromptInput {
  /** The capture the drift watcher fired on. */
  broken: Snapshot;
  /** The rolling baseline the verdict was scored against. `null` at cold start. */
  baseline: Baseline | null;
  /** The watcher's call. Used for the low-priority `signals` section and for the refusal check. */
  verdict?: Verdict;
  /** The most recent healthy capture, for the worked example of correct output. */
  healthy?: Snapshot | undefined;
  /** One affected page, named in the prompt. Defaults to a URL from a broken row. */
  url?: string | undefined;
  /** Overrides the 1,000-char platform cap. Tests only. */
  maxChars?: number;
}

export interface HealPrompt {
  /** What gets passed to `bdata scraper heal`. Guaranteed within the character cap. */
  text: string;
  length: number;
  /** Sections that made it in, in the order they appear. */
  included: HealPromptSectionId[];
  /** Sections dropped for budget, so the truncation is inspectable rather than invisible. */
  dropped: HealPromptSectionId[];
  /** Fields named in the prompt, most-broken first. */
  fields: FieldBreak[];
  /** Broken fields the budget could not name. */
  droppedFields: ExtractedField[];
}

/** One field's contribution to the break, as the prompt states it. */
export interface FieldBreak {
  field: ExtractedField;
  nullRows: number;
  totalRows: number;
  /** `nullRows / totalRows`, in [0, 1]. */
  observedRate: number;
  /** The same rate over the baseline window, or `null` when there is no baseline. */
  baselineRate: number | null;
}

/* ------------------------------------------------------------------------ cost -- */

/**
 * A page-load count we are not certain of, reported as a range rather than a single number.
 *
 * Scraper Studio bills one credit per page load. `run` and the verify re-run are exactly one
 * page load per input URL and are therefore certain. What a `heal` costs is not documented and
 * we have never run one, so it is a range with its assumption stated — quoting a confident
 * single number for it would be the same kind of invented precision this project exists to
 * argue against.
 */
export interface PageLoads {
  min: number;
  max: number;
}

export interface LoopCostEstimate {
  /** URLs in the collector's input set. */
  urlCount: number;
  /** The run that produced the broken snapshot. Already billed by the time we are here. */
  detectRun: PageLoads;
  heal: PageLoads;
  /** The re-run that measures whether the board is correct again. */
  verifyRun: PageLoads;
  /** All three: the loop is a triple bill, and this is the number to say out loud. */
  total: PageLoads;
  /** What this loop is about to spend from here: heal + verify. */
  remaining: PageLoads;
  /** Everything the numbers above assume, printed with them. */
  assumptions: string[];
}

/* ------------------------------------------------------------------------ diff -- */

export type FieldDeltaStatus = 'recovered' | 'improved' | 'unchanged' | 'regressed';

/** What the proposed template does to one field, against the broken capture. */
export interface FieldDelta {
  field: ExtractedField;
  beforeNullRows: number;
  afterNullRows: number;
  /** Rows present on each side; they can differ, which is itself a finding. */
  beforeRows: number;
  afterRows: number;
  /** Matched rows where both sides had a value and the values differ. */
  rewrittenRows: number;
  status: FieldDeltaStatus;
}

/** One concrete before/after, printed so a reviewer can sanity-check the fix by eye. */
export interface RowSample {
  /** The row's URL — the only key that is an input on both sides. */
  url: string;
  field: ExtractedField;
  before: string;
  after: string;
}

export interface PreviewDiff {
  /** False when `preview_result` was absent or unreadable. Never auto-approve on false. */
  available: boolean;
  /** Why it is unavailable, in one line, when it is. */
  reason: string | null;
  beforeRowCount: number;
  afterRowCount: number;
  fields: FieldDelta[];
  samples: RowSample[];
  recovered: number;
  regressed: number;
  /** Rows matched by URL across both sides — the denominator for `rewrittenRows`. */
  matchedRows: number;
  /**
   * The one-word summary a reviewer reads first.
   *
   * `looks-correct` — something recovered and nothing regressed.
   * `mixed` — something recovered and something else broke.
   * `no-improvement` — the proposed template fixes nothing we can measure.
   * `unreadable` — there was no preview to judge.
   */
  verdict: 'looks-correct' | 'mixed' | 'no-improvement' | 'unreadable';
}

/* -------------------------------------------------------------------- approval -- */

/** Everything the reviewer — human or code — gets to decide on. */
export interface HealReview {
  collectorId: string;
  /** Which pass through the gate this is; the platform can park a heal more than once. */
  round: number;
  prompt: string;
  envelope: HealEnvelope;
  diff: PreviewDiff;
  /** The diff, rendered for a terminal. Exactly what the attended path prints. */
  rendered: string;
}

export interface ApprovalDecision {
  approve: boolean;
  /** Recorded in the run log either way. Required on a reject so the log says why. */
  reason: string;
}

/** The approval gate's decision function. Async so a human at a terminal is a valid implementation. */
export type Approver = (review: HealReview) => Promise<ApprovalDecision>;

/* ------------------------------------------------------------------------ loop -- */

/**
 * Whether the collector's template was changed.
 *
 * `'unknown'` is a real state and not a cop-out: once the approval POST is accepted the platform
 * begins applying the refactor, so a failure *after* that point genuinely cannot be reported as
 * "nothing changed". Saying so is the honest answer and tells the operator to look at the
 * collector before re-running, instead of trusting a reassurance we cannot back.
 */
export type TemplateMutation = 'none' | 'applied' | 'unknown';

export type HealOutcome =
  /** Approved, and the verify re-run scores clean against the same baseline. */
  | 'healed'
  /** Approved and applied, but the verify re-run still fires. The board is still wrong. */
  | 'not-fixed'
  /** The reviewer said no. The collector is untouched. */
  | 'rejected'
  /** The heal never reached the gate, or died at it. Nothing was mutated. */
  | 'failed'
  /** Cost preflight only — nothing was invoked. */
  | 'planned';

export interface VerifyResult {
  snapshot: Snapshot;
  /** Scored by the same watcher against the *same* baseline as the original break. */
  verdict: Verdict;
  /** The verdict that started all this, for the side-by-side in the summary. */
  before: Verdict;
  baseline: Baseline | null;
}

export interface HealLoopResult {
  /** Asserted identical at every stage. See `CollectorIdChangedError`. */
  collectorId: string;
  outcome: HealOutcome;
  mutation: TemplateMutation;
  cost: LoopCostEstimate;
  prompt: HealPrompt;
  healEnvelope: HealEnvelope | null;
  /** The last `approve` / `reject` envelope, when the gate was reached. */
  approveEnvelope: HealEnvelope | null;
  diff: PreviewDiff | null;
  verify: VerifyResult | null;
  /** Every `docs/runs/` file this loop wrote, in order. The audit trail. */
  envelopePaths: string[];
  /** Human-readable, ordered, and always ends with a plain statement of what was mutated. */
  messages: string[];
}
