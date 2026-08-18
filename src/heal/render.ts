/**
 * The diff, rendered for a human at a terminal.
 *
 * This is the frame of the demo video where the whole submission either reads as a product or as
 * a wall of JSON, so it is written to the same rules as `src/replay/format.ts`: plain ASCII,
 * inside 80 columns, no colour, no unicode box-drawing that a recording might mangle. A reviewer
 * has to answer one question from it in about three seconds — *did this fix what broke, and did
 * it break anything else?* — so that answer is the second line on the screen, and everything
 * below it is the evidence for it.
 *
 * Three things are deliberately given more room than they "deserve" by size:
 *
 * - **The collector id**, on the top line, labelled unchanged. It is the claim the hackathon is
 *   themed on and it should be legible in a paused frame.
 * - **Regressions**, first in the sample list. The recoveries are what we asked for; the
 *   regressions are what nobody would have gone looking for.
 * - **Rewritten values** — non-null to a different non-null. A null rate cannot see them, and
 *   this is where a heal that captures the struck-through MRP instead of the live price hides.
 */

import type { HealLoopResult, PreviewDiff, VerifyResult } from './types.js';

const INDENT = '  ';
const RULE_WIDTH = 66;

export interface PreviewRenderMeta {
  collectorId: string;
  /** Which pass through the gate this is. Printed only when the platform parks a heal twice. */
  round?: number;
  /** `view_url` from the envelope — where the full both-templates diff lives. */
  viewUrl?: string | null;
  /** The CLI's own one-line summary, e.g. "proposed template has 7 step(s)". */
  diffSummary?: string | null;
}

export function renderPreviewDiff(diff: PreviewDiff, meta: PreviewRenderMeta): string {
  const lines: string[] = [];
  const round = meta.round !== undefined && meta.round > 1 ? ` (approval round ${meta.round})` : '';

  lines.push(`HEAL PREVIEW - collector ${meta.collectorId}${round}`);
  lines.push(`${INDENT}collector id UNCHANGED - a heal repairs in place, it never re-creates`);

  if (!diff.available) {
    lines.push('');
    lines.push(`${INDENT}!! NO REVIEWABLE PREVIEW`);
    lines.push(...wrapped(diff.reason ?? 'preview_result was missing or unreadable.'));
    lines.push('');
    lines.push(`${INDENT}Nothing has been approved and nothing has changed.`);
    if (meta.viewUrl != null) lines.push(`${INDENT}Full diff (both templates): ${meta.viewUrl}`);
    return lines.join('\n');
  }

  lines.push('');
  lines.push(`${INDENT}${headline(diff)}`);
  lines.push('');
  lines.push(`${INDENT}rows            ${diff.beforeRowCount} -> ${diff.afterRowCount}`);
  lines.push(`${INDENT}matched by url  ${diff.matchedRows}`);
  if (meta.diffSummary != null) lines.push(`${INDENT}template        ${meta.diffSummary}`);
  lines.push('');

  lines.push(
    `${INDENT}${'FIELD'.padEnd(11)}${'NULL BEFORE'.padStart(12)}${'NULL AFTER'.padStart(12)}` +
      `${'REWRITTEN'.padStart(11)}   RESULT`,
  );
  lines.push(INDENT + '-'.repeat(RULE_WIDTH));
  for (const delta of diff.fields) {
    lines.push(
      `${INDENT}${delta.field.padEnd(11)}` +
        fraction(delta.beforeNullRows, delta.beforeRows).padStart(12) +
        fraction(delta.afterNullRows, delta.afterRows).padStart(12) +
        String(delta.rewrittenRows).padStart(11) +
        `   ${label(delta.status)}`,
    );
  }

  if (diff.samples.length > 0) {
    lines.push('');
    lines.push(`${INDENT}WHAT THE HEAL REWROTE (first ${diff.samples.length}, worst first)`);
    const fieldWidth = Math.max(...diff.samples.map((sample) => sample.field.length));
    // The URL is printed once per run of samples that share it. Repeating a 40-character URL
    // above every field pushes the actual before/after values off the readable part of the frame.
    let lastUrl = '';
    for (const sample of diff.samples) {
      if (sample.url !== lastUrl) {
        lines.push(`${INDENT}${INDENT}${shortUrl(sample.url)}`);
        lastUrl = sample.url;
      }
      lines.push(
        `${INDENT}${INDENT}${INDENT}${sample.field.padEnd(fieldWidth)}  ${sample.before} -> ${sample.after}`,
      );
    }
  }

  if (meta.viewUrl != null) {
    lines.push('');
    lines.push(`${INDENT}Full diff (both templates): ${meta.viewUrl}`);
  }
  return lines.join('\n');
}

/** The three-second answer. */
function headline(diff: PreviewDiff): string {
  // Kept short on purpose: this line has to survive being read off a paused video frame, and
  // every character past ~72 is one the terminal may wrap into the table below it.
  const counts = `${diff.recovered} recovered, ${diff.regressed} regressed`;
  switch (diff.verdict) {
    case 'looks-correct':
      return `LOOKS CORRECT - ${counts}`;
    case 'mixed':
      return `MIXED - ${counts} - read the regressions before approving`;
    case 'no-improvement':
      return `NO IMPROVEMENT - ${counts} - nothing measurable changed`;
    default:
      return 'UNREADABLE';
  }
}

function label(status: string): string {
  return status === 'unchanged' ? 'unchanged' : status.toUpperCase();
}

/** `46/48 96%` - the count and the rate, because a rate alone hides the sample size. */
function fraction(nulls: number, rows: number): string {
  const percent = rows === 0 ? 0 : Math.round((nulls / rows) * 100);
  return `${nulls}/${rows} ${percent}%`;
}

/** Product URLs are long and their host is repeated on every line; keep the identifying tail. */
function shortUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.replace(/^www\./, '')}${parsed.pathname}`;
  } catch {
    return url;
  }
}

function wrapped(text: string): string[] {
  const words = text.split(' ');
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (current.length === 0) current = word;
    else if (current.length + 1 + word.length <= RULE_WIDTH) current += ` ${word}`;
    else {
      lines.push(current);
      current = word;
    }
  }
  if (current.length > 0) lines.push(current);
  return lines.map((line) => `${INDENT}${INDENT}${line}`);
}

/* ---------------------------------------------------------------- the outcome -- */

/**
 * The closing frame: what happened, whether anything was mutated, and whether the board is
 * actually correct again.
 *
 * "The board is correct again" is the claim the whole loop exists to support, so it is printed as
 * a *measurement* — the same watcher, the same baseline, before and after — and never as an
 * assertion. If the verify run still fires, this says so in the same place and with the same
 * prominence as a success.
 */
export function renderHealResult(result: HealLoopResult): string {
  const lines: string[] = [];
  lines.push(`HEAL LOOP - ${result.outcome.toUpperCase()}`);
  lines.push(`${INDENT}collector      ${result.collectorId} (unchanged, asserted at every stage)`);
  lines.push(`${INDENT}template       ${mutationLabel(result.mutation)}`);
  const sections =
    result.prompt.included.length === 0 ? 'supplied verbatim' : result.prompt.included.join(', ');
  lines.push(`${INDENT}prompt         ${result.prompt.length}/1000 chars, sections: ${sections}`);
  if (result.prompt.dropped.length > 0) {
    lines.push(`${INDENT}               dropped for budget: ${result.prompt.dropped.join(', ')}`);
  }

  if (result.verify !== null) {
    lines.push('');
    lines.push(...renderVerify(result.verify));
  }

  if (result.envelopePaths.length > 0) {
    lines.push('');
    lines.push(`${INDENT}ENVELOPES (raw, archived before parsing)`);
    for (const envelopePath of result.envelopePaths) lines.push(`${INDENT}${INDENT}${envelopePath}`);
  }

  lines.push('');
  for (const message of result.messages) lines.push(...wrapped(message));
  return lines.join('\n');
}

function renderVerify(verify: VerifyResult): string[] {
  const lines = [`${INDENT}VERIFY - same collector, same baseline, re-scored`];
  lines.push(
    `${INDENT}${INDENT}before  ${verify.before.watcher.padEnd(14)} ${verdictWord(verify.before.fired)}` +
      `  (${verify.before.reasons.length} reason(s))`,
  );
  lines.push(
    `${INDENT}${INDENT}after   ${verify.verdict.watcher.padEnd(14)} ${verdictWord(verify.verdict.fired)}` +
      `  (${verify.verdict.reasons.length} reason(s))`,
  );
  for (const reason of verify.verdict.reasons) {
    lines.push(`${INDENT}${INDENT}${INDENT}still firing: ${reason}`);
  }
  lines.push(
    `${INDENT}${INDENT}rows    ${verify.snapshot.rows.length} on snapshot ${verify.snapshot.snapshotId}`,
  );
  return lines;
}

function verdictWord(fired: boolean): string {
  return fired ? 'FIRED' : 'clean';
}

function mutationLabel(mutation: string): string {
  switch (mutation) {
    case 'applied':
      return 'CHANGED - the approved template was saved';
    case 'none':
      return 'unchanged - nothing was mutated';
    default:
      return 'UNKNOWN - approval was accepted but the outcome was not observed';
  }
}
