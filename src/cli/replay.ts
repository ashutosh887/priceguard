#!/usr/bin/env node
/**
 * `npm run replay` — the offline proof.
 *
 * Loads the real captures from the local store, stages every break in the catalogue on top of
 * each of them, runs the watchers over the result, and prints the scoreboard. Costs zero Bright
 * Data credits and touches no network, so it runs in CI and on a judge's laptop.
 *
 * **Three blocks, never one total.** The null-rate detector's headline number was pre-registered
 * before it was built, so the pre-registered catalogue is replayed on its own, unchanged, and
 * scores exactly what it always scored. The value-plausibility shapes observed live on 19 Aug are
 * replayed as a second block with their own denominators, and the staleness shape as a third. A
 * single merged figure would let a signal added after the fact quietly improve a number registered
 * before it, which is the one move the registration exists to prevent — so this file cannot
 * produce one.
 *
 * It also *is* the regression test: the exit code is non-zero unless the drift watcher beats status
 * polling on breaks caught while staying under the false-alarm ceiling, unless the plausibility
 * signal catches the two live shapes without crying wolf on the ordinary days, and unless the
 * freshness signal catches the repeated capture that all three of the others sleep through. A
 * change that makes any of them trigger-happy fails the build.
 */

import { parseArgs } from 'node:util';
import path from 'node:path';

import type { Baseline, Snapshot } from '../core/types.js';
import { BASELINE_WINDOW, computeBaseline, SnapshotStore } from '../store/index.js';
import {
  createDriftWatcher,
  createPlausibilityWatcher,
  createStalenessWatcher,
  statusWatcher,
} from '../watch/index.js';
import {
  DEFAULT_SEED,
  formatReport,
  MAX_FALSE_ALARM_RATE,
  MUTATIONS,
  ORDINARY_MUTATIONS,
  PLAUSIBILITY_MUTATIONS,
  replay,
  STALENESS_MUTATIONS,
} from '../replay/index.js';
import type { ReplayReport, WatcherScore } from '../replay/index.js';

const DEFAULT_ROOT = 'fixtures/snapshots';
const DRIFT_WATCHER = 'row-drift';
const STATUS_WATCHER = 'status-polling';
const PLAUSIBILITY_WATCHER = 'value-plausibility';
const FRESHNESS_WATCHER = 'row-freshness';

const USAGE = `
Usage: npm run replay -- [options]

  --root <dir>              snapshot store root (default: ${DEFAULT_ROOT})
  --collector <id>          collector to replay (default: BRIGHTDATA_COLLECTOR_ID,
                            or the only collector in the store)
  --seed <n>                root seed for mutation randomness (default: ${DEFAULT_SEED})
  --window <n>              baseline window in snapshots (default: ${BASELINE_WINDOW})
  --max-false-alarms <r>    false-alarm ceiling for every detector, 0..1
                            (default: ${MAX_FALSE_ALARM_RATE})
  --json                    print all three raw ReplayReports as JSON
  --help

Exit codes: 0 pass · 1 a detector missed its claim or cried wolf · 2 bad input.
`.trim();

interface Options {
  root: string;
  collector: string | undefined;
  seed: number;
  window: number;
  maxFalseAlarms: number;
  json: boolean;
}

function parseOptions(argv: string[]): Options | 'help' {
  const { values } = parseArgs({
    args: argv,
    options: {
      root: { type: 'string' },
      collector: { type: 'string' },
      seed: { type: 'string' },
      window: { type: 'string' },
      'max-false-alarms': { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  });

  if (values.help === true) return 'help';

  return {
    root: values.root ?? DEFAULT_ROOT,
    collector: values.collector ?? process.env['BRIGHTDATA_COLLECTOR_ID'] ?? undefined,
    seed: numeric('--seed', values.seed, DEFAULT_SEED),
    window: numeric('--window', values.window, BASELINE_WINDOW),
    maxFalseAlarms: numeric('--max-false-alarms', values['max-false-alarms'], MAX_FALSE_ALARM_RATE),
    json: values.json === true,
  };
}

function numeric(flag: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) throw new UsageError(`${flag} expects a number, got "${raw}"`);
  return parsed;
}

class UsageError extends Error {}

/**
 * The store is laid out as `<root>/<collectorId>/*.json`, so with no `--collector` and no
 * env var we can still do the right thing when there is exactly one collector on disk.
 */
async function resolveCollectorId(root: string, requested: string | undefined): Promise<string> {
  if (requested !== undefined && requested !== '') return requested;

  const { readdir } = await import('node:fs/promises');
  let entries: string[];
  try {
    entries = (await readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    throw new UsageError(`No snapshot store at ${path.resolve(root)}. Pass --root.`);
  }

  const only = entries[0];
  if (entries.length === 1 && only !== undefined) return only;
  if (entries.length === 0) throw new UsageError(`No collectors found under ${path.resolve(root)}.`);
  throw new UsageError(`Several collectors under ${root} (${entries.join(', ')}). Pass --collector.`);
}

/**
 * Baseline over the most recent window. A store too thin to summarise is not fatal: the
 * watchers accept `null` and report "no history", which is itself a state worth seeing.
 */
function baselineFor(snapshots: Snapshot[], window: number): Baseline | null {
  try {
    return computeBaseline(snapshots.slice(-window));
  } catch (error) {
    process.stderr.write(`warning: no baseline (${(error as Error).message})\n`);
    return null;
  }
}

async function main(): Promise<number> {
  const parsed = parseOptions(process.argv.slice(2));
  if (parsed === 'help') {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  const collectorId = await resolveCollectorId(parsed.root, parsed.collector);
  const snapshots = await new SnapshotStore(parsed.root).list(collectorId);
  if (snapshots.length === 0) {
    throw new UsageError(`No snapshots for collector ${collectorId} under ${parsed.root}.`);
  }

  const baseline = baselineFor(snapshots, parsed.window);

  // Block 1: the pre-registered catalogue, the pre-registered watchers, untouched. The
  // plausibility watcher is deliberately absent — it was built after this number was registered,
  // and a column of its results here would invite someone to read across the rows and add up a
  // total the registration never covered.
  const registered = replay({
    snapshots,
    baseline,
    watchers: [statusWatcher, createDriftWatcher()],
    mutations: MUTATIONS,
    seed: parsed.seed,
  });

  // Block 2: the two shapes seen live on 19 Aug, plus every ordinary day from the catalogue
  // above so this signal reports a false-alarm rate of its own rather than a catch rate alone.
  // All three watchers run, because "the other two cannot see this" is the claim being made and
  // it has to be visible rather than asserted.
  const plausibility = replay({
    snapshots,
    baseline,
    watchers: [statusWatcher, createDriftWatcher(), createPlausibilityWatcher()],
    mutations: [...PLAUSIBILITY_MUTATIONS, ...ORDINARY_MUTATIONS],
    seed: parsed.seed,
  });

  // Block 3: the cached-template repeat, plus the same ordinary control set. All four watchers
  // run, and the point of the block is the shape of the column: three of them cannot see this
  // condition at all, because none of them is ever shown the previous capture's rows. The
  // freshness watcher is built per trial — one instance per base, closing over that base's own
  // predecessor — which is the whole reason `replay()` takes a factory.
  const staleness = replay({
    snapshots,
    baseline,
    watchers: ({ prior }) => [
      statusWatcher,
      createDriftWatcher(),
      createPlausibilityWatcher(),
      createStalenessWatcher({ prior }),
    ],
    mutations: [...STALENESS_MUTATIONS, ...ORDINARY_MUTATIONS],
    seed: parsed.seed,
  });

  if (parsed.json) {
    process.stdout.write(`${JSON.stringify({ registered, plausibility, staleness }, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatReport(registered, REGISTERED_HEADING)}\n`);
    process.stdout.write(`\n${'='.repeat(78)}\n\n`);
    process.stdout.write(`${formatReport(plausibility, PLAUSIBILITY_HEADING)}\n`);
    process.stdout.write(`\n${'='.repeat(78)}\n\n`);
    process.stdout.write(`${formatReport(staleness, STALENESS_HEADING)}\n`);
  }

  // Under `--json`, stdout is a document: a PASS line appended to it makes the whole thing
  // unparseable, so the gate's verdict goes to stderr and the exit code carries it instead.
  const verdict = parsed.json ? writeStderr : writeStdout;

  return Math.max(
    gateRegistered(registered, parsed.maxFalseAlarms, verdict),
    gatePlausibility(plausibility, parsed.maxFalseAlarms, verdict),
    gateStaleness(staleness, parsed.maxFalseAlarms, verdict),
  );
}

/** Where a gate's PASS line goes. Failures always go to stderr, whatever the mode. */
type Notify = (line: string) => void;

const writeStdout: Notify = (line) => process.stdout.write(line);
const writeStderr: Notify = (line) => process.stderr.write(line);

const REGISTERED_HEADING = {
  title: 'BLOCK 1 — PRE-REGISTERED: null-rate drift vs status polling',
  subtitle:
    '  The catalogue and the two watchers as registered before any of it was measured.\n' +
    '  This block is frozen. Nothing added after 19 Aug appears in it.',
} as const;

const STALENESS_HEADING = {
  title: 'BLOCK 3 — the repeated capture: what a summary of the past cannot see',
  subtitle:
    '  A cached or not-found template served with HTTP 200: tonight\'s timestamp, last night\'s\n' +
    '  rows, verbatim. Every field populated, every value real, the job green. The three\n' +
    '  watchers above judge (snapshot, baseline statistics) and a baseline is a summary, so\n' +
    '  none of them is ever shown the rows that are the only evidence. Same ordinary days as\n' +
    '  the control, because a rule this narrow is worth nothing without them.',
  banner: false,
} as const;

const PLAUSIBILITY_HEADING = {
  title: 'BLOCK 2 — ADDED 19 AUG: value plausibility, on shapes observed live',
  subtitle:
    '  The two defects the first live captures actually produced, plus every ordinary day\n' +
    '  from block 1 as a false-alarm control. Separate denominators, separate claim: these\n' +
    '  are breaks the null-rate detector is structurally blind to, not extra credit for it.',
  banner: false,
} as const;

/**
 * The regression gate on block 1, stated as the claim the submission has always made:
 * the drift watcher catches breaks status polling sleeps through, without crying wolf.
 */
function gateRegistered(report: ReplayReport, maxFalseAlarms: number, pass: Notify): number {
  const drift = scoreFor(report, DRIFT_WATCHER);
  const status = scoreFor(report, STATUS_WATCHER);
  if (drift === undefined || status === undefined) {
    process.stderr.write('FAIL: expected both watchers in the pre-registered report.\n');
    return 1;
  }

  const failures: string[] = [];
  if (drift.caught <= status.caught) {
    failures.push(`${DRIFT_WATCHER} caught ${drift.caught}, ${STATUS_WATCHER} caught ${status.caught}`);
  }
  if (drift.falseAlarmRate > maxFalseAlarms) {
    failures.push(
      `${DRIFT_WATCHER} false-alarm rate ${percent(drift.falseAlarmRate)} exceeds the ${percent(maxFalseAlarms)} ceiling`,
    );
  }

  if (failures.length > 0) {
    process.stderr.write(`\nFAIL (block 1): ${failures.join('; ')}\n`);
    return 1;
  }

  pass(
    `\nPASS (block 1): ${DRIFT_WATCHER} caught ${drift.caught}/${drift.totalBreaks} breaks vs ` +
      `${status.caught}/${status.totalBreaks} for ${STATUS_WATCHER}, ` +
      `false alarms ${percent(drift.falseAlarmRate)}.\n`,
  );
  return 0;
}

/**
 * The gate on block 2, and it asks for more than block 1 does.
 *
 * Both halves must hold. Catching the two live shapes is only half the claim: the block also
 * stages a 65%-off clearance and a mis-joined higher-spec variant, which are ordinary days that
 * look exactly like the defect. A plausibility signal that fires on those is worse than not
 * shipping one, so a single false alarm on them fails the build.
 */
function gatePlausibility(report: ReplayReport, maxFalseAlarms: number, pass: Notify): number {
  const plausibility = scoreFor(report, PLAUSIBILITY_WATCHER);
  const drift = scoreFor(report, DRIFT_WATCHER);
  if (plausibility === undefined || drift === undefined) {
    process.stderr.write('FAIL: expected the plausibility watcher in the second report.\n');
    return 1;
  }

  const failures: string[] = [];
  if (plausibility.caught <= drift.caught) {
    failures.push(
      `${PLAUSIBILITY_WATCHER} caught ${plausibility.caught}, ${DRIFT_WATCHER} caught ${drift.caught} ` +
        '— the second signal has to see something the first cannot',
    );
  }
  if (plausibility.falseAlarmRate > maxFalseAlarms) {
    failures.push(
      `${PLAUSIBILITY_WATCHER} false-alarm rate ${percent(plausibility.falseAlarmRate)} exceeds the ` +
        `${percent(maxFalseAlarms)} ceiling — it fired on a real sale`,
    );
  }

  if (failures.length > 0) {
    process.stderr.write(`\nFAIL (block 2): ${failures.join('; ')}\n`);
    return 1;
  }

  pass(
    `PASS (block 2): ${PLAUSIBILITY_WATCHER} caught ${plausibility.caught}/${plausibility.totalBreaks} ` +
      `of the live shapes that ${DRIFT_WATCHER} scored ${drift.caught}/${drift.totalBreaks} on, ` +
      `false alarms ${percent(plausibility.falseAlarmRate)} over ${plausibility.totalOrdinary} ordinary days.\n`,
  );
  return 0;
}

/**
 * The gate on block 3.
 *
 * Shaped like block 2's and asking the same two things, with one addition: the freshness signal
 * must beat **every** watcher above it, not just one. The claim being made is that this condition
 * is invisible to a detector that only sees a snapshot and a summary of the past, so any of the
 * other three catching it would mean the claim is wrong — or that the mutation is staging something
 * else, which is exactly the failure this mutation used to have.
 */
function gateStaleness(report: ReplayReport, maxFalseAlarms: number, pass: Notify): number {
  const freshness = scoreFor(report, FRESHNESS_WATCHER);
  const blind = [STATUS_WATCHER, DRIFT_WATCHER, PLAUSIBILITY_WATCHER].map((name) =>
    scoreFor(report, name),
  );
  if (freshness === undefined || blind.some((score) => score === undefined)) {
    process.stderr.write('FAIL: expected all four watchers in the staleness report.\n');
    return 1;
  }

  const failures: string[] = [];
  const best = Math.max(...blind.map((score) => score?.caught ?? 0));
  if (freshness.caught <= best) {
    failures.push(
      `${FRESHNESS_WATCHER} caught ${freshness.caught}, the best of the other three caught ${best} ` +
        '— the third signal has to see something the first three cannot',
    );
  }
  if (freshness.falseAlarmRate > maxFalseAlarms) {
    failures.push(
      `${FRESHNESS_WATCHER} false-alarm rate ${percent(freshness.falseAlarmRate)} exceeds the ` +
        `${percent(maxFalseAlarms)} ceiling — it called a quiet night a cached template`,
    );
  }

  if (failures.length > 0) {
    process.stderr.write(`\nFAIL (block 3): ${failures.join('; ')}\n`);
    return 1;
  }

  pass(
    `PASS (block 3): ${FRESHNESS_WATCHER} caught ${freshness.caught}/${freshness.totalBreaks} ` +
      `repeated captures that the other three scored ${best}/${freshness.totalBreaks} on, ` +
      `false alarms ${percent(freshness.falseAlarmRate)} over ${freshness.totalOrdinary} ordinary days.\n`,
  );
  return 0;
}

function scoreFor(report: ReplayReport, watcher: string): WatcherScore | undefined {
  return report.watchers.find((score) => score.watcher === watcher);
}

function percent(rate: number): string {
  return `${Math.round(rate * 100)}%`;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    const usage = error instanceof UsageError;
    process.stderr.write(`${usage ? '' : 'replay failed: '}${(error as Error).message}\n`);
    if (usage) process.stderr.write(`\n${USAGE}\n`);
    process.exitCode = 2;
  });
