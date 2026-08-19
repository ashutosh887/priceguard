/**
 * `npm run preflight` — the precautions, run against the repo as it stands.
 *
 * Exits non-zero only on a `disqualifying` failure. Weak failures are printed and forgiven,
 * because a gate that blocks on everything gets bypassed within a day and then protects
 * nothing.
 */

import { ALL_CHECKS, gatherRepoFacts, runPreflight } from '../preflight/index.js';
import type { CheckResult } from '../preflight/index.js';
import { repoRoot } from './paths.js';

export const USAGE = `
Usage: npm run preflight

  Runs ${ALL_CHECKS.length} checks over this repository and reports what a judge would find. Reads
  git and the working tree; writes nothing, spends no Bright Data credits, needs no API key.

  --help

  Exit codes: 0 nothing disqualifying · 1 at least one disqualifying failure. Weak failures are
  printed and forgiven — a gate that blocks on everything gets bypassed within a day.
`;

const GREEN = '\u001b[32m';
const RED = '\u001b[31m';
const YELLOW = '\u001b[33m';
const DIM = '\u001b[2m';
const BOLD = '\u001b[1m';
const RESET = '\u001b[0m';

function render(result: CheckResult): string {
  const mark = result.passed ? `${GREEN}pass${RESET}` : result.severity === 'disqualifying' ? `${RED}FAIL${RESET}` : `${YELLOW}warn${RESET}`;
  const lines = [`  ${mark}  ${result.title}`];

  // A passing check earns one dim line of evidence; a failing one earns all of it, because
  // the next question is always "says who?". Exemptions are the exception: a rule that
  // quietly skipped a file has to say so even when it passed, or the escape hatch stops
  // being an escape hatch and becomes a blind spot.
  const evidence = result.passed
    ? [...result.evidence.slice(0, 1), ...result.evidence.slice(1).filter((line) => line.startsWith('exempt'))]
    : result.evidence;
  for (const line of evidence) lines.push(`        ${DIM}${line}${RESET}`);
  if (!result.passed && result.remedy) lines.push(`        ${BOLD}→${RESET} ${result.remedy}`);

  return lines.join('\n');
}

function main(): void {
  // The README says every command takes --help. This one silently ignored it, which is the kind of
  // small untruth that costs more than the feature would have.
  if (process.argv.includes('--help')) {
    console.log(USAGE);
    return;
  }

  const report = runPreflight(gatherRepoFacts(repoRoot()));

  console.log(`\n${BOLD}preflight${RESET} ${DIM}— would this repo survive being handed to a judge right now?${RESET}\n`);
  for (const result of report.results) console.log(render(result));

  const { disqualifyingFailures: hard, weakFailures: weak } = report;
  console.log('');

  if (report.ok && weak === 0) {
    console.log(`${GREEN}${BOLD}clean${RESET} — ${report.results.length} checks, nothing to fix.\n`);
  } else if (report.ok) {
    console.log(`${YELLOW}${BOLD}${weak} weak${RESET} — nothing disqualifying. Fix before submitting, not before committing.\n`);
  } else {
    console.log(`${RED}${BOLD}${hard} disqualifying${RESET}${weak > 0 ? `, ${weak} weak` : ''} — do not submit or push until these are clear.\n`);
  }

  process.exit(report.ok ? 0 : 1);
}

main();
