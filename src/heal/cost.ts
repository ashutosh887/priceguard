/**
 * What one heal loop costs, counted before it runs.
 *
 * Scraper Studio bills **one credit per page load** against a 5,000/month pool. The loop this
 * module prices is a *triple bill*: the run that detected the break, the heal itself, and the
 * verify re-run that proves the board is correct again. On a 48-URL board that is roughly 150
 * page loads for a single self-healing cycle — 3% of the monthly pool per break, which is fine
 * once and ruinous in a retry loop.
 *
 * So the number is computed and printed **before** the first billed call, and the loop will
 * refuse to start if it exceeds a ceiling the caller sets. A budget you find out about afterwards
 * is not a budget.
 *
 * `src/seeds/costOfOneRun` prices a single run from the seed files and is the natural source for
 * `urlCount` here; the two must agree on what a page load is, which is why this module takes a
 * count rather than computing its own.
 *
 * One honesty note that shapes the whole file: `run` and the verify re-run are exactly one page
 * load per input URL and are certain. What a `heal` costs is **not documented**, and we have
 * never run one — the CLI posts `{prompt, custom_input: []}` to `refactor_template`, so the
 * platform decides for itself how many pages to load while testing the proposed template. That
 * is reported as a range with its assumption stated, rather than as a confident single number we
 * would have invented.
 */

import type { LoopCostEstimate, PageLoads } from './types.js';

/**
 * Lower bound on a heal: the refactor tests its proposal against at least one page.
 *
 * UNVERIFIED. Nothing in the CLI or the docs states this; it is the smallest number that is
 * consistent with the platform being able to produce a `preview_result` at all.
 */
export const HEAL_PAGE_LOADS_MIN = 1;

export interface LoopCostInput {
  /** URLs the collector runs over. One page load each, per the Scraper Studio pricing table. */
  urlCount: number;
  /**
   * Has the detecting run already happened? Normally yes — the loop starts from a snapshot the
   * drift watcher fired on, so those page loads are already spent and are reported as context.
   */
  detectRunAlreadySpent?: boolean;
  /** Override the heal range when a real invoice tells us what a heal actually costs. */
  healPageLoads?: PageLoads;
}

/**
 * Count the page loads a full loop bills.
 *
 * `total` is all three legs, because that is the number to say out loud when explaining what
 * self-healing costs. `remaining` is heal + verify: what is still unspent at the moment the
 * operator decides whether to go ahead.
 */
export function estimateLoopCost(input: LoopCostInput): LoopCostEstimate {
  const urlCount = Math.max(0, Math.floor(input.urlCount));
  const run: PageLoads = { min: urlCount, max: urlCount };
  const heal: PageLoads = input.healPageLoads ?? { min: HEAL_PAGE_LOADS_MIN, max: urlCount };

  const assumptions = [
    'Scraper Studio bills 1 credit per page load; a PDP collector loads 1 page per input URL.',
    `run and verify are ${urlCount} page loads each — certain.`,
    'heal is a RANGE, not a measurement: the CLI sends custom_input: [], so the platform ' +
      'chooses how many pages to load while testing the refactor. UNVERIFIED, replace with the ' +
      'real figure from `bdata budget` before and after the first live heal.',
    'A rejected heal still bills its page loads. Rejecting costs the same as approving.',
    'A heal that has to be retried with a sharper prompt bills again in full.',
  ];
  if (input.detectRunAlreadySpent === true) {
    assumptions.push('The detecting run is already billed; `remaining` is what is still unspent.');
  }

  return {
    urlCount,
    detectRun: run,
    heal,
    verifyRun: run,
    total: add(add(run, heal), run),
    remaining: add(heal, run),
    assumptions,
  };
}

function add(a: PageLoads, b: PageLoads): PageLoads {
  return { min: a.min + b.min, max: a.max + b.max };
}

/** `12` when certain, `1-48` when not. A single number would imply a precision we do not have. */
export function formatPageLoads(loads: PageLoads): string {
  return loads.min === loads.max ? String(loads.min) : `${loads.min}-${loads.max}`;
}

/**
 * The preflight block. Printed before anything is invoked, and again in the run log.
 *
 * Plain ASCII and under 80 columns, like every other artefact in this repo that ends up in a
 * terminal recording.
 */
export function formatCostEstimate(cost: LoopCostEstimate): string {
  const lines = [
    'COST PREFLIGHT - page loads billed by one heal loop',
    `  detect run   ${formatPageLoads(cost.detectRun).padStart(7)}   ${cost.urlCount} URLs, already spent`,
    `  heal         ${formatPageLoads(cost.heal).padStart(7)}   platform decides; range, not a measurement`,
    `  verify re-run${formatPageLoads(cost.verifyRun).padStart(7)}   the same ${cost.urlCount} URLs again`,
    '  ' + '-'.repeat(60),
    `  TOTAL        ${formatPageLoads(cost.total).padStart(7)}   the loop is a triple bill`,
    `  UNSPENT      ${formatPageLoads(cost.remaining).padStart(7)}   what proceeding from here costs`,
    '',
    '  ASSUMPTIONS',
  ];
  for (const assumption of cost.assumptions) {
    lines.push(...wrap(assumption, 72).map((line, index) => `    ${index === 0 ? '- ' : '  '}${line}`));
  }
  return lines.join('\n');
}

/** Word wrap, so a long assumption does not blow past the edge of the recording. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(' ')) {
    if (current.length === 0) {
      current = word;
    } else if (current.length + 1 + word.length <= width) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current.length > 0) lines.push(current);
  return lines;
}
