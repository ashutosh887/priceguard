#!/usr/bin/env node
/**
 * `npm run replay` — the offline proof.
 *
 * Loads the real captures from the local store, stages every break in the catalogue on top of
 * each of them, runs both watchers over the result, and prints the scoreboard. Costs zero
 * Bright Data credits and touches no network, so it runs in CI and on a judge's laptop.
 *
 * It also *is* the regression test: the exit code is non-zero unless the drift watcher beats
 * status polling on breaks caught while staying under the false-alarm ceiling. A change that
 * makes the detector trigger-happy fails the build.
 */

import { parseArgs } from 'node:util';
import path from 'node:path';

import type { Baseline, Snapshot } from '../core/types.js';
import { BASELINE_WINDOW, computeBaseline, SnapshotStore } from '../store/index.js';
import { createDriftWatcher, statusWatcher } from '../watch/index.js';
import { DEFAULT_SEED, formatReport, replay } from '../replay/index.js';

const DEFAULT_ROOT = 'fixtures/snapshots';
const DRIFT_WATCHER = 'row-drift';
const STATUS_WATCHER = 'status-polling';
/** A detector that cries wolf more often than this is worse than the baseline it replaces. */
const DEFAULT_MAX_FALSE_ALARM_RATE = 0.1;

const USAGE = `
Usage: npm run replay -- [options]

  --root <dir>              snapshot store root (default: ${DEFAULT_ROOT})
  --collector <id>          collector to replay (default: BRIGHTDATA_COLLECTOR_ID,
                            or the only collector in the store)
  --seed <n>                root seed for mutation randomness (default: ${DEFAULT_SEED})
  --window <n>              baseline window in snapshots (default: ${BASELINE_WINDOW})
  --max-false-alarms <r>    false-alarm ceiling for the drift watcher, 0..1
                            (default: ${DEFAULT_MAX_FALSE_ALARM_RATE})
  --json                    print the raw ReplayReport as JSON
  --help

Exit codes: 0 pass · 1 the drift watcher failed to beat status polling · 2 bad input.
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
    maxFalseAlarms: numeric('--max-false-alarms', values['max-false-alarms'], DEFAULT_MAX_FALSE_ALARM_RATE),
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

  const report = replay({
    snapshots,
    baseline: baselineFor(snapshots, parsed.window),
    watchers: [statusWatcher, createDriftWatcher()],
    seed: parsed.seed,
  });

  process.stdout.write(parsed.json ? `${JSON.stringify(report, null, 2)}\n` : `${formatReport(report)}\n`);

  return gate(report.watchers, parsed.maxFalseAlarms);
}

/**
 * The regression gate, stated as the claim the submission makes:
 * the drift watcher catches breaks status polling sleeps through, without crying wolf.
 */
function gate(
  scores: ReadonlyArray<{ watcher: string; caught: number; falseAlarmRate: number }>,
  maxFalseAlarms: number,
): number {
  const drift = scores.find((score) => score.watcher === DRIFT_WATCHER);
  const status = scores.find((score) => score.watcher === STATUS_WATCHER);
  if (drift === undefined || status === undefined) {
    process.stderr.write('FAIL: expected both watchers in the report.\n');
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
    process.stderr.write(`\nFAIL: ${failures.join('; ')}\n`);
    return 1;
  }

  process.stdout.write(
    `\nPASS: ${DRIFT_WATCHER} caught ${drift.caught} breaks vs ${status.caught} for ${STATUS_WATCHER}, ` +
      `false alarms ${percent(drift.falseAlarmRate)}.\n`,
  );
  return 0;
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
