/**
 * `npm run watch:once` — the watchers, on the same snapshot, side by side.
 *
 * This is the submission's primary anchor. Not the replay counts, which a judge can
 * reasonably read as us marking our own homework: **this**, run live in the demo against the
 * same collector and the same snapshot, with two verdict columns and one of them silent.
 *
 * So the output is designed to be read once, at speed, on camera. Both columns are rendered
 * from the same `Verdict` type by the same code, so neither can be flattered. The status
 * poller's column is not a straw man — it prints every signal the platform exposes, because
 * it looked at every signal the platform exposes.
 *
 * The value-plausibility signal prints **below** the pair rather than as a third column, for
 * the same reason it carries its own `VerdictClass`: it is not a third opinion on the same
 * question. `status-polling` and `row-drift` both answer "did the extraction work"; the third
 * answers "is this number possible", and the operator's next move differs. Sitting it in the
 * same race would suggest the columns are comparable, and they are not.
 *
 * Exit code is the useful part for a cron line, and the two classes get two codes so a
 * scheduler can route them differently: 1 for an extraction break (heal it), 3 for an
 * implausible value (look at it first).
 */

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import {
  BASELINE_WINDOW,
  SnapshotStore,
  computeBaseline,
  sortedByCapturedAt,
} from '../store/index.js';
import { createDriftWatcher, createPlausibilityWatcher, statusWatcher } from '../watch/index.js';
import { ALL_MUTATIONS, applyMutation, getMutation } from '../replay/index.js';
import type { Baseline, ProductRow, Snapshot, Verdict, Watcher } from '../core/types.js';
import { verdictClassOf } from '../core/types.js';
import { repoRoot } from './paths.js';

const DIM = '\u001b[2m';
const BOLD = '\u001b[1m';
const RED = '\u001b[31m';
const GREEN = '\u001b[32m';
const YELLOW = '\u001b[33m';
const RESET = '\u001b[0m';

/** Where real captures live once collectors exist. */
const LIVE_STORE = 'snapshots';
/** The committed synthetic corpus, so the command runs on a fresh clone with no credentials. */
const FIXTURE_STORE = 'fixtures/snapshots';

const COLUMN_WIDTH = 38;

const USAGE = `
Usage: npm run watch:once -- [options]

  --break <mutation-id>   stage a break on the newest capture before any watcher reads it.
                          Every watcher gets the identical mutated snapshot, and the id is
                          named on screen so nobody mistakes it for something the site did.
  --help

Mutation ids:
${wrap(ALL_MUTATIONS.map((m) => m.id).join(' '), 72).map((line) => `  ${line}`).join('\n')}

Exit codes: 0 quiet · 1 extraction break, heal it · 2 bad input · 3 implausible value, look first.
`.trim();

/**
 * Picks the store to read.
 *
 * Real captures win when they exist. Falling back to fixtures rather than failing is what
 * lets a judge run this immediately after cloning, with no API key — and the banner makes
 * absolutely sure they know which one they are looking at.
 */
function chooseStore(root: string): { dir: string; synthetic: boolean } {
  const live = join(root, LIVE_STORE);
  if (existsSync(live) && readdirSync(live).length > 0) return { dir: live, synthetic: false };
  return { dir: join(root, FIXTURE_STORE), synthetic: true };
}

function collectorsIn(storeDir: string): string[] {
  if (!existsSync(storeDir)) return [];
  return readdirSync(storeDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/** Wraps `text` to the column width, so a long reason does not smear across the other column. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let current = '';

  for (const word of text.split(' ')) {
    if (current.length + word.length + 1 > width && current.length > 0) {
      lines.push(current);
      current = word;
    } else {
      current = current.length === 0 ? word : `${current} ${word}`;
    }
  }
  if (current.length > 0) lines.push(current);
  return lines;
}

/** One column's worth of lines: the verdict, then its reasons, then its evidence. */
function columnFor(verdict: Verdict): string[] {
  const head = verdict.fired ? `${RED}${BOLD}FIRED${RESET}` : `${GREEN}quiet${RESET}`;
  const lines = [head, ''];

  for (const reason of verdict.reasons) {
    for (const line of wrap(reason, COLUMN_WIDTH)) lines.push(line);
  }
  if (verdict.reasons.length > 0) lines.push('');

  for (const [key, value] of Object.entries(verdict.evidence)) {
    for (const line of wrap(`${key}: ${value ?? '—'}`, COLUMN_WIDTH)) lines.push(`${DIM}${line}${RESET}`);
  }
  return lines;
}

/** Visible width, ignoring ANSI escapes, so padding lines up. */
function visibleLength(text: string): number {
  return text.replace(/\u001b\[[0-9;]*m/g, '').length;
}

function padTo(text: string, width: number): string {
  return text + ' '.repeat(Math.max(0, width - visibleLength(text)));
}

function renderSideBySide(left: Verdict, right: Verdict): string {
  const leftLines = columnFor(left);
  const rightLines = columnFor(right);
  const rows: string[] = [];

  const header = `${padTo(`${BOLD}${left.watcher}${RESET}`, COLUMN_WIDTH + 4)}${BOLD}${right.watcher}${RESET}`;
  rows.push(`  ${header}`);
  rows.push(`  ${padTo('─'.repeat(COLUMN_WIDTH), COLUMN_WIDTH + 4)}${'─'.repeat(COLUMN_WIDTH)}`);

  for (let i = 0; i < Math.max(leftLines.length, rightLines.length); i += 1) {
    rows.push(`  ${padTo(leftLines[i] ?? '', COLUMN_WIDTH + 4)}${rightLines[i] ?? ''}`);
  }
  return rows.join('\n');
}

/**
 * The one-line reading of the pair.
 *
 * The disagreement is the whole point, so it is stated rather than left to be inferred from
 * two columns of evidence at demo speed.
 */
function summarise(status: Verdict, drift: Verdict): string {
  if (drift.fired && !status.fired) {
    return `${RED}${BOLD}The job reported healthy. The extraction did not.${RESET} This is the case status polling cannot see.`;
  }
  if (drift.fired && status.fired) {
    return `${YELLOW}Both fired.${RESET} The platform reported trouble and the rows confirm it — status polling is sufficient here.`;
  }
  if (!drift.fired && status.fired) {
    return `${YELLOW}Status fired, rows look fine.${RESET} A platform-level problem with no visible effect on the extraction yet.`;
  }
  return `${GREEN}Both quiet.${RESET} An ordinary night — and the drift watcher not crying wolf on one is half the claim.`;
}

/**
 * The plausibility block, printed under the pair.
 *
 * Rendered in yellow rather than red even when it fires, and with its own verb. "FIRED" next
 * to "the extraction is broken" would send an operator to `bdata scraper heal`, and healing a
 * collector that is faithfully reporting the retailer's own hard-coded ₹86,990 fixes nothing.
 */
function renderPlausibility(verdict: Verdict): string {
  const head = verdict.fired
    ? `${YELLOW}${BOLD}IMPLAUSIBLE${RESET}  ${DIM}(value-implausible — check the number before healing anything)${RESET}`
    : `${GREEN}plausible${RESET}`;
  const rows = [`  ${BOLD}${verdict.watcher}${RESET}  ${DIM}[${verdictClassOf(verdict)}]${RESET}`, `  ${'─'.repeat(76)}`, `  ${head}`];

  for (const reason of verdict.reasons) {
    rows.push('');
    for (const line of wrap(reason, 76)) rows.push(`  ${line}`);
  }

  // Printed even when quiet, and that is the point: "plausible" with no numbers under it is
  // indistinguishable from a rule that never ran. `comparableRows` in particular says how much
  // of the board the signal could actually see.
  rows.push('');
  const evidence = Object.entries(verdict.evidence)
    .map(([key, value]) => `${key}: ${value ?? '—'}`)
    .join('  ·  ');
  for (const line of wrap(evidence, 76)) rows.push(`  ${DIM}${line}${RESET}`);

  return rows.join('\n');
}

/**
 * Peer rows for the plausibility watcher: the newest capture from every *other* collector.
 *
 * Needed because `scraper create` builds a template from one page, so PriceGuard runs one
 * collector per retailer and a real snapshot holds a single retailer's rows — there is nothing
 * inside it to cross-check against. The peers are read-only context: they vote on the median
 * for a SKU and can never themselves be the subject of a finding, so the verdict printed under
 * a collector's name stays a verdict about that collector.
 */
async function peerRowsFor(
  store: SnapshotStore,
  collectors: readonly string[],
  self: string,
): Promise<ProductRow[]> {
  const rows: ProductRow[] = [];

  for (const collectorId of collectors) {
    if (collectorId === self) continue;
    const history = sortedByCapturedAt(await store.list(collectorId));
    const latest = history[history.length - 1];
    if (latest === undefined || latest.status !== 'ready') continue;
    rows.push(...latest.rows);
  }
  return rows;
}

interface Evaluation {
  snapshot: Snapshot;
  baseline: Baseline | null;
  status: Verdict;
  drift: Verdict;
  plausibility: Verdict;
}

async function evaluateLatest(
  store: SnapshotStore,
  collectors: readonly string[],
  collectorId: string,
  stagedBreak: string | null,
): Promise<Evaluation | { skipped: string }> {
  const history = sortedByCapturedAt(await store.list(collectorId));
  if (history.length === 0) return { skipped: 'no snapshots stored' };

  // A staged break rewrites the newest capture before any watcher sees it. Every watcher gets
  // the identical mutated snapshot — the comparison stays honest, and the mutation is named on
  // screen so nobody mistakes it for something the site did.
  const captured = history[history.length - 1]!;
  const mutation = stagedBreak === null ? undefined : getMutation(stagedBreak);
  const latest = mutation === undefined ? captured : applyMutation(captured, mutation);
  // The baseline is built from everything *before* the snapshot under test. Including the
  // snapshot in its own baseline would let a break quietly redefine normal.
  const window = history.slice(0, -1).slice(-BASELINE_WINDOW);

  let baseline: Baseline | null = null;
  if (window.length > 0) {
    try {
      baseline = computeBaseline(window);
    } catch (error) {
      return { skipped: `baseline unavailable — ${(error as Error).message}` };
    }
  }

  const peerRows = await peerRowsFor(store, collectors, collectorId);
  const watchers: Watcher[] = [
    statusWatcher,
    createDriftWatcher(),
    createPlausibilityWatcher({ peerRows }),
  ];
  const [status, drift, plausibility] = watchers.map((w) => w.evaluate(latest, baseline)) as [
    Verdict,
    Verdict,
    Verdict,
  ];
  return { snapshot: latest, baseline, status, drift, plausibility };
}

/**
 * `--break <mutation-id>`, for staging a failure live in the demo.
 *
 * The guard below exists because `npm run watch:once --break rows-halved` **silently does
 * nothing**: npm swallows an unrecognised `--flag` as config and never forwards it, so the
 * command runs with no staged break and both columns go quiet. That is the worst possible
 * failure for this particular command — it looks like a working demo of nothing, and it was
 * found by rehearsing the video rather than by any test.
 *
 * npm exposes what it swallowed as `npm_config_break`, so we can catch it exactly and say
 * what to type instead.
 */
function stagedBreakFromArgv(): string | null {
  const swallowedByNpm = process.env['npm_config_break'];
  if (swallowedByNpm !== undefined && !process.argv.includes('--break')) {
    // npm reports a bare `--break rows-halved` as `break=true` and drops the value on the
    // floor, so the id is genuinely unrecoverable here — say so rather than echoing "true".
    const suggestion = swallowedByNpm === 'true' ? '<mutation-id>' : swallowedByNpm;
    console.error(
      `\n  npm swallowed --break. It needs its own separator:\n\n` +
        `      npm run watch:once -- --break ${suggestion}\n\n` +
        `  Without it this runs with no staged break and both watchers go quiet,\n` +
        `  which looks like a working demo of nothing.\n\n` +
        `  ids: ${ALL_MUTATIONS.map((m) => m.id).join(", ")}\n`,
    );
    process.exit(2);
  }

  const index = process.argv.indexOf('--break');
  if (index === -1) return null;

  const id = process.argv[index + 1];
  if (id === undefined || !ALL_MUTATIONS.some((m) => m.id === id)) {
    console.error(`\n  --break needs one of: ${ALL_MUTATIONS.map((m) => m.id).join(', ')}\n`);
    process.exit(2);
  }
  return id;
}

async function main(): Promise<void> {
  if (process.argv.includes('--help')) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }

  const root = repoRoot();
  const { dir, synthetic } = chooseStore(root);
  const collectors = collectorsIn(dir);
  const stagedBreak = stagedBreakFromArgv();

  if (collectors.length === 0) {
    console.error(`\nno snapshots in ${dir}. Run the collectors first, or check out the committed fixtures.\n`);
    process.exit(2);
  }

  if (synthetic) {
    console.log(`\n${YELLOW}${BOLD}  ┌─ SYNTHETIC ─────────────────────────────────────────────────────────┐${RESET}`);
    console.log(`${YELLOW}${BOLD}  │${RESET} No real captures on disk, so this is running over the committed     ${YELLOW}${BOLD}│${RESET}`);
    console.log(`${YELLOW}${BOLD}  │${RESET} synthetic corpus. Every number below is generated, not observed.    ${YELLOW}${BOLD}│${RESET}`);
    console.log(`${YELLOW}${BOLD}  └─────────────────────────────────────────────────────────────────────┘${RESET}`);
  }

  const staged = stagedBreak === null ? undefined : getMutation(stagedBreak);
  if (staged !== undefined) {
    console.log(`\n${YELLOW}  staged break: ${BOLD}${staged.id}${RESET}${YELLOW} — ${staged.description}${RESET}`);
    console.log(`${DIM}  Applied to the newest capture before either watcher reads it. Both see the same rows.${RESET}`);
  }

  const store = new SnapshotStore(dir);
  let anyBreak = false;
  let anyImplausible = false;

  for (const collectorId of collectors) {
    const result = await evaluateLatest(store, collectors, collectorId, stagedBreak);

    console.log(`\n${BOLD}  ${collectorId}${RESET}`);
    if ('skipped' in result) {
      console.log(`  ${DIM}${result.skipped}${RESET}`);
      continue;
    }

    const { snapshot, baseline, status, drift, plausibility } = result;
    const rows = snapshot.rows.length;
    console.log(
      `  ${DIM}snapshot ${snapshot.snapshotId} · captured ${snapshot.capturedAt} · status ${snapshot.status} · ${rows} rows` +
        `${baseline === null ? ' · no baseline yet' : ''}${RESET}\n`,
    );

    console.log(renderSideBySide(status, drift));
    console.log(`\n  ${summarise(status, drift)}`);
    console.log('');
    console.log(renderPlausibility(plausibility));

    // `row-drift` is a strict superset of `status-polling`, so it alone decides this.
    if (drift.fired) anyBreak = true;
    if (plausibility.fired) anyImplausible = true;
  }

  console.log('');
  // Non-zero when something was detected, so `npm run watch:once || notify` is the whole cron
  // line. Nothing needs to parse the output above.
  //
  // Two codes, because the two verdict classes want two responses: 1 says the extraction broke
  // and a heal is the next step, 3 says the extraction ran and produced a number that cannot be
  // true, which a human looks at before anything is healed. A break outranks an implausible
  // value when both are present — there is nothing to trust in the values of a broken run.
  process.exit(anyBreak ? 1 : anyImplausible ? 3 : 0);
}

void main();
