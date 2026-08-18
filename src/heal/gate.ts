/**
 * The approval gate.
 *
 * ---------------------------------------------------------------------------------------------
 * FOR ANYONE CHECKING THIS AGAINST THE COMMONLY-REPEATED CLAIM:
 *
 * The heal approval gate **is** reachable programmatically. The claim that Bright Data documents
 * no endpoint for it, and that an automated entry will therefore stall on a human click, is
 * wrong. Both halves ship in the pinned CLI (`@brightdata/cli@0.3.5`) and both were read out of
 * `dist/commands/scraper.js` rather than taken from release notes:
 *
 *   - `bdata scraper heal <id> "<prompt>" --auto-approve`
 *        -> on `pending_answer`, calls `resume_and_poll(..., approve = true)` and polls to `done`.
 *   - `bdata scraper approve <id> [--reject] [--auto-save]`
 *        -> POST /dca/collectors/{id}/resume_automation_job  {message: true|false, auto_save?}
 *
 * So this project stops at the gate **by choice, not by limitation.** An unattended heal silently
 * rewrites the extraction logic a price board is built on; surfacing the diff and requiring an
 * explicit yes is the better product, and it costs one command. Both paths are wired and both are
 * tested, because "we couldn't automate it" and "we chose not to" look identical in a demo and
 * are opposite engineering claims.
 *
 * There is also a hard technical reason the attended path is the default, and it is the single
 * most useful thing found by reading the CLI's source instead of its docs:
 *
 *     `preview_result` and `diff_summary` are attached to the envelope ONLY when the heal parks
 *     at the gate (`build_heal_envelope` adds them under `awaiting && params.progress`). The
 *     `--auto-approve` path polls straight through to `done`, and its terminal envelope carries
 *     no preview at all.
 *
 * There is therefore no such thing as "auto-approve, but show me the diff afterwards". Choosing
 * `--auto-approve` is choosing to never see what changed. That is a real trade-off, it is stated
 * here, and it is why `autoApprove` defaults to false.
 * ---------------------------------------------------------------------------------------------
 */

import { once } from 'node:events';
import { createInterface } from 'node:readline/promises';

import type { Approver, ApprovalDecision, HealReview } from './types.js';

/** Unattended yes. The programmatic equivalent of `--auto-approve`, but it still sees the diff. */
export const alwaysApprove: Approver = async (review: HealReview): Promise<ApprovalDecision> => ({
  approve: true,
  reason: `auto-approved without review (round ${review.round})`,
});

/** Unattended no. The safe default for anything running without a human. */
export const alwaysReject: Approver = async (): Promise<ApprovalDecision> => ({
  approve: false,
  reason: 'rejected: no reviewer was available to approve this heal',
});

/**
 * Approve only when the preview is measurably an improvement.
 *
 * Useful for a scheduled run that is allowed to self-heal unattended but must not rubber-stamp a
 * regression: it approves `looks-correct` and refuses `mixed`, `no-improvement` and `unreadable`.
 * Note this is strictly stronger than `--auto-approve`, which cannot make this judgement at all
 * because the platform gives it no preview to judge.
 */
export const approveIfClean: Approver = async (review: HealReview): Promise<ApprovalDecision> => {
  const { diff } = review;
  if (diff.verdict === 'looks-correct') {
    return { approve: true, reason: `${diff.recovered} field(s) recovered, none regressed` };
  }
  return {
    approve: false,
    reason: `preview verdict is "${diff.verdict}" (${diff.regressed} field(s) regressed) — a human should look`,
  };
};

export interface TerminalApproverOptions {
  /** Injected so tests never touch a TTY. Defaults to the real stdin/stdout. */
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}

/**
 * The attended path: print the diff, wait for an explicit decision.
 *
 * **Default deny.** Anything that is not an explicit yes — a bare newline, EOF, a closed pipe, a
 * typo — rejects. A gate whose failure mode is "approve" is not a gate, and this one guards a
 * template rewrite that a buyer's morning price board depends on.
 *
 * This is also the only place the rendered diff is printed. The loop deliberately does not print
 * it: an unattended approver has nobody to print it to, and two printers would double it on the
 * one screen that matters.
 */
export function createTerminalApprover(options: TerminalApproverOptions = {}): Approver {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;

  return async (review: HealReview): Promise<ApprovalDecision> => {
    const rl = createInterface({ input, output });
    try {
      output.write(`${review.rendered}\n\n`);
      const answer = await ask(rl, 'Approve this heal and save the new template? [y/N] ');
      if (answer === null) {
        return { approve: false, reason: 'rejected: input closed before a decision was made' };
      }
      const normalised = answer.trim().toLowerCase();
      if (normalised === 'y' || normalised === 'yes') {
        return { approve: true, reason: 'approved by the operator at the terminal' };
      }
      return {
        approve: false,
        reason: `rejected by the operator at the terminal (answered "${answer.trim()}")`,
      };
    } catch (error) {
      // A closed stdin, a killed pipe, a CI job with no terminal: all of them mean nobody said
      // yes, and the gate answers accordingly rather than falling through.
      return {
        approve: false,
        reason: `rejected: the terminal gate could not read a decision (${(error as Error).message})`,
      };
    } finally {
      rl.close();
    }
  };
}

/**
 * Ask, and treat a closed stream as a non-answer rather than as a hang.
 *
 * `readline.question()` never settles on EOF — a piped-in script that ends, a CI job with no
 * stdin, a terminal that goes away — so the gate would wait forever on exactly the inputs a
 * human is least likely to be behind. Racing the answer against the interface's own `close`
 * turns that into the same default-deny as an empty line.
 */
async function ask(
  rl: ReturnType<typeof createInterface>,
  query: string,
): Promise<string | null> {
  let answered = false;
  const closed = once(rl, 'close').then(() => (answered ? '' : null));
  const answer = rl.question(query).then((value) => {
    answered = true;
    return value;
  });
  return Promise.race([answer, closed]);
}
