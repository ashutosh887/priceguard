/**
 * F3: the heal path.
 *
 *     run -> inspect -> heal (with a specific prompt) -> review preview_result -> approve -> verify
 *
 * The claim this module exists to make good on is that **the collector id never changes across a
 * heal**. It is asserted at every stage (`assertSameCollectorId`), it is on the first line of
 * every rendered artefact, and a mismatch is a thrown error rather than a log line.
 *
 * Read in this order:
 *
 * - `classify.ts`, the heal-vs-rebuild read of the evidence, decided before anything bills.
 * - `prompt.ts`, drift evidence in, a specific heal prompt out, inside a hard 1,000-char cap.
 * - `cost.ts`. What the loop bills, counted before it runs. `run` + `heal` + verify re-run is
 *                 a triple bill and the number is stated up front.
 * - `gate.ts`. The approval gate, both paths, and why the attended one is the default.
 * - `diff.ts`, `preview_result` measured against the broken capture with the watcher's own
 *                 statistic, plus the values the heal silently rewrote.
 * - `render.ts`, that diff, legible in a terminal at a glance.
 * - `loop.ts`. The loop itself, including the failure paths that leave the collector working.
 *
 * Nothing in here spawns a process: every Bright Data call goes through the injected
 * `BrightDataCli`, whose runner is a fake under test. No test in this repo can bill a credit.
 */

export { classifyHeal } from './classify.js';
export type { Classification, HealVerdict } from './classify.js';

export { estimateLoopCost, formatCostEstimate, formatPageLoads, HEAL_PAGE_LOADS_MIN } from './cost.js';
export type { LoopCostInput } from './cost.js';

export { diffPreview, renderValue } from './diff.js';
export type { PreviewDiffContext } from './diff.js';

export { CollectorIdChangedError, HealRefusedError } from './errors.js';

export { alwaysApprove, alwaysReject, approveIfClean, createTerminalApprover } from './gate.js';
export type { TerminalApproverOptions } from './gate.js';

export { assertSameCollectorId, runHealLoop } from './loop.js';
export type { HealLoopOptions } from './loop.js';

export { buildHealPrompt, fieldBreaks, MAX_HEAL_PROMPT_CHARS } from './prompt.js';

export { renderHealResult, renderPreviewDiff } from './render.js';
export type { PreviewRenderMeta } from './render.js';

export type {
  ApprovalDecision,
  Approver,
  FieldBreak,
  FieldDelta,
  FieldDeltaStatus,
  HealLoopResult,
  HealOutcome,
  HealPrompt,
  HealPromptInput,
  HealPromptSection,
  HealPromptSectionId,
  HealReview,
  LoopCostEstimate,
  PageLoads,
  PreviewDiff,
  RowSample,
  TemplateMutation,
  VerifyResult,
} from './types.js';
