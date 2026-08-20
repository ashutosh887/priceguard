/**
 * `npm run archive`, move captures between the local store and the durable archive.
 *
 * Why this exists: Bright Data deletes batch results after 16 days, judging runs into September,
 * and the drift watcher's baseline is only as long as the history we still hold. The local
 * `SnapshotStore` answers platform retention. It does not answer a laptop dying, and it does not
 * let the baseline grow past what is committed to the repository.
 *
 * Spends no Bright Data credits, it moves bytes we already paid for. It does need `MONGODB_URI`,
 * and it refuses with a sentence rather than a stack trace when that is absent, because every
 * other command in this repo works without it.
 *
 * Structured for testing the way `heal.ts` is: `parseOptions` and `run` are exported and pure with
 * respect to the archive, which arrives as `deps.openArchive`. The suite drives the whole flag
 * surface against `createMemoryArchive`, no cluster, no credentials, and it passes with the
 * `mongodb` driver uninstalled, which is the invariant this command must never be the one to break.
 */

import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import {
  archiveReader,
  ArchiveUnavailableError,
  buildHealEvent,
  buildNightEvent,
  describeConflict,
  describeEvent,
  digestOf,
  HEAL_GATES,
  HEAL_OUTCOMES,
  openMongoArchive,
} from '../archive/index.js';
import type {
  ArchiveConflict,
  DurableArchive,
  HealGate,
  HealOutcome,
  LedgerEvent,
} from '../archive/index.js';
import { loadEnvValue } from '../config/index.js';
import type { Baseline, Clock, ProductRow, Snapshot, Verdict } from '../core/types.js';
import { asProductRows, BASELINE_WINDOW, BaselineError, computeBaseline, SnapshotStore } from '../store/index.js';
import { createDriftWatcher, createPlausibilityWatcher, statusWatcher } from '../watch/index.js';
import { repoRoot } from './paths.js';

/** Where real captures live once collectors exist. */
const LIVE_STORE = 'snapshots';
/** The committed synthetic corpus, so `--root` can be omitted on a fresh clone. */
const FIXTURE_STORE = 'fixtures/snapshots';

/** Captures one `--pull` will materialise unless told otherwise. */
export const DEFAULT_PULL_LIMIT = 200;

/** Events `--events` prints unless told otherwise. */
export const DEFAULT_EVENT_LIMIT = 20;

export const USAGE = `
  npm run archive -- [--push | --pull | --record-night | --record-heal | --events] [options]

  Captures and verdicts, somewhere that outlives Bright Data's 16-day deletion and one laptop.
  No Bright Data credits are spent: these are bytes already captured.

  --push              local store -> archive (default). Idempotent; re-running inserts nothing.
  --pull              archive -> local store. Skips captures already on disk.
  --baseline          compute a baseline from archived history, the window Bright Data deleted.
                      Reads the archive as a store, so it is the same computeBaseline the
                      watchers use over a window one laptop could not have held.
  --record-night      score tonight's capture per collector and write the verdicts to the ledger.
                      Run by scripts/nightly-capture.sh, after the watchers.
  --record-heal       write one heal event: the prompt, the gate, the outcome, and whether the
                      collector id survived. That last one is the hackathon's whole thesis.
  --events            print the ledger, newest first.
  --json <file>       --events: also write the events to a file as JSON, for the build to read.
                      The site cannot read MongoDB (a disqualifying preflight check walks the
                      import graph from src/cli/site.ts and fails if it reaches src/archive/), so
                      an export committed to fixtures/ is how the ledger reaches the page without
                      putting a database on the request path or in the build.

  --root <dir>        local store (default: snapshots, falling back to fixtures/snapshots)
  --collector <id>    limit to one collector; checked against the ids that exist
  --limit <n>         bound on any read (default ${DEFAULT_PULL_LIMIT} for --pull,
                      ${DEFAULT_EVENT_LIMIT} for --events). Every read is bounded: this store is
                      meant to outgrow platform retention.
  --since <iso>       --events: only events recorded at or after this timestamp
  --kind <night|heal> --events: only one kind
  --window <n>        --baseline / --record-night: nights in the window (default ${BASELINE_WINDOW})
  --since <iso>       --baseline: start of the window instead of a night count
  --exit-code <n>     --record-night: what npm run watch:once returned, recorded beside the
                      verdicts so the two can be compared

  --gate <status>     --record-heal: ${HEAL_GATES.join(' | ')}
  --outcome <status>  --record-heal: ${HEAL_OUTCOMES.join(' | ')}
  --prompt <text>     --record-heal: the prompt the heal was given
  --page-loads <n>    --record-heal: credits the loop spent
  --trigger <watcher> --record-heal: whose verdict the loop acted on
  --collector-after <id>  --record-heal: the collector id afterwards, if it somehow changed

  Needs MONGODB_URI in .env. Every other command in this repo works without it.

  Exit codes: 0 something moved or was recorded · 1 nothing to move · 2 bad input or no archive
  configured · 3 the archive and this machine disagree (same capture id, different bytes) or a
  write was refused
`;

export class UsageError extends Error {}

export type Mode = 'push' | 'pull' | 'baseline' | 'record-night' | 'record-heal' | 'events';

export interface Options {
  mode: Mode;
  root: string | undefined;
  collector: string | undefined;
  limit: number;
  since: string | undefined;
  kind: LedgerEvent['kind'] | undefined;
  window: number;
  exitCode: number | undefined;
  gate: HealGate | undefined;
  outcome: HealOutcome | undefined;
  prompt: string;
  pageLoads: number | undefined;
  trigger: string;
  collectorAfter: string | undefined;
  /** `--events --json <file>`: where to write the export the build reads. */
  json: string | undefined;
}

export function parseOptions(argv: string[]): Options | 'help' {
  // Checked before parsing, the way `run.ts` and `watch.ts` do it: `--help` is what you reach for
  // when you have just been told a flag is wrong, and a strict parser that refuses to print the
  // usage block until the rest of the line is valid is the least helpful moment to be strict.
  if (argv.includes('--help')) return 'help';

  let values: Record<string, string | boolean | undefined>;

  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        push: { type: 'boolean' },
        pull: { type: 'boolean' },
        baseline: { type: 'boolean' },
        'record-night': { type: 'boolean' },
        'record-heal': { type: 'boolean' },
        events: { type: 'boolean' },
        root: { type: 'string' },
        collector: { type: 'string' },
        limit: { type: 'string' },
        since: { type: 'string' },
        kind: { type: 'string' },
        window: { type: 'string' },
        'exit-code': { type: 'string' },
        gate: { type: 'string' },
        outcome: { type: 'string' },
        prompt: { type: 'string' },
        'page-loads': { type: 'string' },
        trigger: { type: 'string' },
        'collector-after': { type: 'string' },
        json: { type: 'string' },
        help: { type: 'boolean' },
      },
      strict: true,
    }) as { values: Record<string, string | boolean | undefined> });
  } catch (error) {
    // `parseArgs` throws on an unknown flag. Left unwrapped it reached the top-level catch and
    // exited 1, "nothing to move", for what is a typo, which the usage block calls a 2.
    throw new UsageError(`${error instanceof Error ? error.message : String(error)}\n  See --help.`);
  }

  const modes: Mode[] = (['push', 'pull', 'baseline', 'record-night', 'record-heal', 'events'] as const).filter(
    (mode) => values[mode] === true,
  );
  if (modes.length > 1) {
    throw new UsageError(`pick one of ${modes.map((mode) => `--${mode}`).join(', ')}, not several.`);
  }
  const mode = modes[0] ?? 'push';

  const kind = text(values['kind']);
  if (kind !== undefined && kind !== 'night' && kind !== 'heal') {
    throw new UsageError(`--kind takes night or heal, not ${JSON.stringify(kind)}.`);
  }

  const gate = text(values['gate']);
  if (gate !== undefined && !HEAL_GATES.includes(gate as HealGate)) {
    throw new UsageError(`--gate takes one of ${HEAL_GATES.join(', ')}, not ${JSON.stringify(gate)}.`);
  }
  const outcome = text(values['outcome']);
  if (outcome !== undefined && !HEAL_OUTCOMES.includes(outcome as HealOutcome)) {
    throw new UsageError(`--outcome takes one of ${HEAL_OUTCOMES.join(', ')}, not ${JSON.stringify(outcome)}.`);
  }

  if (mode === 'record-heal') {
    // A heal event with no outcome records that something happened and refuses to say what, which
    // is worse than no event: the ledger is read to make claims from.
    if (text(values['collector']) === undefined) throw new UsageError('--record-heal needs --collector.');
    if (gate === undefined) throw new UsageError(`--record-heal needs --gate (${HEAL_GATES.join(' | ')}).`);
    if (outcome === undefined) throw new UsageError(`--record-heal needs --outcome (${HEAL_OUTCOMES.join(' | ')}).`);
  }

  return {
    mode,
    root: text(values['root']),
    collector: text(values['collector']),
    limit: positiveInteger(values['limit'], mode === 'events' ? DEFAULT_EVENT_LIMIT : DEFAULT_PULL_LIMIT, '--limit'),
    since: text(values['since']),
    kind,
    window: positiveInteger(values['window'], BASELINE_WINDOW, '--window'),
    exitCode: wholeNumber(values['exit-code'], '--exit-code'),
    gate: gate as HealGate | undefined,
    outcome: outcome as HealOutcome | undefined,
    prompt: text(values['prompt']) ?? '',
    pageLoads: wholeNumber(values['page-loads'], '--page-loads'),
    trigger: text(values['trigger']) ?? 'unspecified',
    collectorAfter: text(values['collector-after']),
    json: text(values['json']),
  };
}

function text(value: string | boolean | undefined): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function positiveInteger(raw: string | boolean | undefined, fallback: number, flag: string): number {
  const value = text(raw);
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new UsageError(`${flag} takes a positive whole number, not ${JSON.stringify(value)}.`);
  }
  return parsed;
}

function wholeNumber(raw: string | boolean | undefined, flag: string): number | undefined {
  const value = text(raw);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new UsageError(`${flag} takes a whole number, not ${JSON.stringify(value)}.`);
  }
  return parsed;
}

/**
 * The store this command reads or writes.
 *
 * The same rule as `watch.ts` and `heal.ts`, which is what the previous comment here claimed and
 * only half did: a `--root` is honoured exactly as given (so `--root /tmp/x` stays outside the
 * tree), and with no `--root` the live store is used when it has anything in it, falling back to
 * the committed fixtures. Resolving against the working directory *without* the fallback meant
 * `npm run archive -- --push` from a fresh clone reported "nothing to archive" while the corpus
 * every other command reads sat two directories away.
 */
export async function chooseStore(root: string, requested: string | undefined): Promise<string> {
  if (requested !== undefined && requested !== '') return path.resolve(requested);

  const live = path.join(root, LIVE_STORE);
  return (await collectorDirectories(live)).length > 0 ? live : path.join(root, FIXTURE_STORE);
}

/** Collector directories in a local store. */
export async function collectorDirectories(storeRoot: string): Promise<string[]> {
  try {
    const entries = await readdir(storeRoot, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    // Only "there is no such directory" is an answer. Swallowing everything hid a permissions
    // problem as an empty store, and reported "nothing to archive" for a store full of captures.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

export interface ArchiveDeps {
  /** Repository root. Defaults to git's answer, or the working directory. */
  root?: string;
  /** Reads configuration. Injected so the suite never needs a `.env`. */
  env?: (key: string) => string | null;
  /** Opens the archive. Injected so the suite never needs a cluster or the driver. */
  openArchive?: (uri: string, dbName: string) => Promise<DurableArchive>;
  out?: (text: string) => void;
  err?: (text: string) => void;
  /** Injected so a recorded event's timestamp is deterministic under test. */
  now?: Clock;
}

/**
 * The command, as a number.
 *
 * The two refusals, a typo in the flags, and no usable archive, are handled here rather than
 * thrown at the process, so the suite asserts the documented exit code by calling this. Anything
 * else propagates: an unexpected failure should not be quietly turned into a tidy code.
 */
export async function run(argv: string[], deps: ArchiveDeps = {}): Promise<number> {
  const err = deps.err ?? ((text: string) => void process.stderr.write(text));
  try {
    return await execute(argv, deps);
  } catch (error) {
    if (error instanceof UsageError || error instanceof ArchiveUnavailableError) {
      err(`\n  ${error.message}\n\n`);
      return 2;
    }
    throw error;
  }
}

async function execute(argv: string[], deps: ArchiveDeps): Promise<number> {
  const out = deps.out ?? ((text: string) => void process.stdout.write(text));
  const err = deps.err ?? ((text: string) => void process.stderr.write(text));

  const parsed = parseOptions(argv);
  if (parsed === 'help') {
    out(`${USAGE}\n`);
    return 0;
  }

  const root = deps.root ?? repoRoot();
  const env = deps.env ?? ((key: string) => loadEnvValue(key, root));

  const uri = env('MONGODB_URI');
  if (uri === null) {
    err(
      '\n  no MONGODB_URI in .env, so there is no archive to talk to. This command is optional, \n' +
        '  the board, the watchers and the replay all work without it.\n\n',
    );
    return 2;
  }
  const dbName = env('MONGODB_DB') ?? 'priceguard';

  const storeRoot = await chooseStore(root, parsed.root);
  const store = new SnapshotStore(storeRoot);
  const openArchive = deps.openArchive ?? openMongoArchive;
  const archive = await openArchive(uri, dbName);

  const context: Context = {
    archive,
    store,
    storeRoot,
    out,
    err,
    now: deps.now ?? (() => new Date()),
  };

  try {
    switch (parsed.mode) {
      case 'push':
        return await push(parsed, context);
      case 'pull':
        return await pull(parsed, context);
      case 'baseline':
        return await baseline(parsed, context);
      case 'record-night':
        return await recordNight(parsed, context);
      case 'record-heal':
        return await recordHeal(parsed, context);
      case 'events':
        return await printEvents(parsed, context);
    }
  } finally {
    // Always, on every path: the driver keeps a socket pool open and the process does not exit
    // while it is up.
    await archive.close();
  }
}

interface Context {
  archive: DurableArchive;
  store: SnapshotStore;
  storeRoot: string;
  out: (text: string) => void;
  err: (text: string) => void;
  now: Clock;
}

async function push(options: Options, context: Context): Promise<number> {
  const { archive, store, storeRoot, out, err } = context;
  const available = await collectorDirectories(storeRoot);

  if (options.collector !== undefined && !available.includes(options.collector)) {
    // Previously reported "0 new" for a collector that does not exist, which reads as "already
    // archived", the most reassuring possible answer to a typo.
    err(
      `\n  no collector ${options.collector} under ${storeRoot}/.\n` +
        `  ${available.length === 0 ? 'That store is empty.' : `Found: ${available.join(', ')}`}\n\n`,
    );
    return 2;
  }

  const collectorIds = options.collector !== undefined ? [options.collector] : available;
  if (collectorIds.length === 0) {
    err(`\n  nothing under ${storeRoot}/ to archive.\n\n`);
    return 1;
  }

  let inserted = 0;
  let skipped = 0;
  const conflicts: ArchiveConflict[] = [];
  const failures: string[] = [];

  for (const collectorId of collectorIds) {
    const snapshots = await store.list(collectorId);
    const result = await archive.push(snapshots);
    inserted += result.inserted;
    skipped += result.skipped;
    conflicts.push(...result.conflicts);
    failures.push(...result.failures);
    out(
      `  ${collectorId.padEnd(24)} ${String(result.inserted).padStart(3)} new, ${result.skipped} already held` +
        `${result.conflicts.length > 0 ? `, ${result.conflicts.length} in conflict` : ''}` +
        `${result.failures.length > 0 ? `, ${result.failures.length} refused` : ''}\n`,
    );
  }

  out(`\n  archived ${inserted} new capture(s); ${skipped} were already there.\n`);
  reportTrouble({ conflicts, failures, err, side: 'the archive' });
  out('\n');

  if (conflicts.length > 0 || failures.length > 0) return 3;
  return inserted === 0 ? 1 : 0;
}

async function pull(options: Options, context: Context): Promise<number> {
  const { archive, store, storeRoot, out, err } = context;
  const available = await archive.collectorIds();

  if (options.collector !== undefined && !available.includes(options.collector)) {
    err(
      `\n  the archive holds nothing for ${options.collector}.\n` +
        `  ${available.length === 0 ? 'It is empty. Run `npm run archive -- --push` first.' : `Found: ${available.join(', ')}`}\n\n`,
    );
    return 2;
  }

  const collectorIds = options.collector !== undefined ? [options.collector] : available;
  if (collectorIds.length === 0) {
    err('\n  the archive is empty. Run `npm run archive -- --push` first.\n\n');
    return 1;
  }

  let written = 0;
  const conflicts: ArchiveConflict[] = [];

  for (const collectorId of collectorIds) {
    const held = await archive.count(collectorId);
    // Bounded, and bounded to the *newest* captures: a store designed to outlive platform
    // retention will eventually hold more history for one collector than fits in memory with its
    // rows attached.
    const snapshots = await archive.recent(collectorId, options.limit);

    for (const snapshot of snapshots) {
      const existing = await store.load(snapshot.collectorId, snapshot.snapshotId);
      if (existing !== null) {
        // The same compare-and-report the archive does, on the disk side. `SnapshotStore.save`
        // keys on `snapshotId` and deletes a same-id file whose `capturedAt` changed, so an
        // overwrite here would silently replace committed evidence, and a pull can land inside
        // `fixtures/`, which is what the deployed site is built from.
        const heldDigest = digestOf(existing);
        const arriving = digestOf(snapshot);
        if (heldDigest !== arriving) {
          conflicts.push({
            collectorId: snapshot.collectorId,
            snapshotId: snapshot.snapshotId,
            held: heldDigest,
            arriving,
          });
        }
        continue;
      }
      await store.save(snapshot);
      written += 1;
    }

    out(
      `  ${collectorId.padEnd(24)} ${String(snapshots.length).padStart(3)} read of ${held} held\n`,
    );
  }

  out(`\n  wrote ${written} capture(s) into ${storeRoot}/.\n`);
  reportTrouble({ conflicts, failures: [], err, side: 'this machine' });
  out('\n');

  if (conflicts.length > 0) return 3;
  // Symmetry with --push, which the usage block always claimed and only push implemented: a pull
  // that moved nothing is "nothing to move", not success.
  return written === 0 ? 1 : 0;
}


/* --------------------------------------------------------- the long-horizon baseline -- */

/**
 * A baseline over history that is not on this disk.
 *
 * This is the archive earning its place rather than being a backup. `BASELINE_WINDOW` is 7 and the
 * window is a `slice` over `SnapshotStore.list`, so "what does a normal night look like" could only
 * ever be answered from what one laptop still had, while Bright Data deletes batch results after 16
 * days. The archive holds the months before that, and `archiveReader` gives it the same three-method
 * read surface the store has, so this is the identical `computeBaseline` over a longer window rather
 * than a second statistic that has to agree with the first one.
 *
 * The count on disk is printed beside the count in the archive, because the difference between them
 * is the entire argument for this command existing.
 */
async function baseline(options: Options, context: Context): Promise<number> {
  const { archive, store, out, err } = context;
  const available = await archive.collectorIds();

  if (options.collector !== undefined && !available.includes(options.collector)) {
    err(`\n  the archive holds nothing for ${options.collector}.\n\n`);
    return 2;
  }
  const collectorIds = options.collector !== undefined ? [options.collector] : available;
  if (collectorIds.length === 0) {
    err('\n  the archive is empty. Run `npm run archive -- --push` first.\n\n');
    return 1;
  }

  const reader = archiveReader(archive);
  let computed = 0;

  for (const collectorId of collectorIds) {
    const window =
      options.since === undefined
        ? await reader.recent(collectorId, options.window)
        : await archive.since(collectorId, options.since, options.window);
    const onDisk = (await store.recent(collectorId, options.window)).length;

    if (window.length === 0) {
      out(`  ${collectorId.padEnd(24)} nothing archived in that window\n`);
      continue;
    }

    const computedBaseline = baselineOf(window);
    if (computedBaseline === null) {
      // Every capture in the window was unusable, not `ready`, or `ready` with no rows. The
      // watchers report that as "no history" rather than inventing a baseline of zero.
      out(`  ${collectorId.padEnd(24)} ${window.length} archived, none of them a healthy night\n`);
      continue;
    }

    const first = window[0]?.capturedAt.slice(0, 10) ?? '?';
    const last = window[window.length - 1]?.capturedAt.slice(0, 10) ?? '?';
    const nulls = Object.entries(computedBaseline.nullRate)
      .map(([field, rate]) => `${field} ${(rate * 100).toFixed(1)}%`)
      .join('  ·  ');

    out(
      `\n  ${collectorId}\n` +
        `    ${computedBaseline.sampleIds.length} healthy night(s) of ${window.length} archived, ${first} to ${last}` +
        ` (${onDisk} of them on this disk)\n` +
        `    rows  mean ${computedBaseline.rowCount.mean.toFixed(1)}  sd ${computedBaseline.rowCount.stdDev.toFixed(2)}` +
        `  min ${computedBaseline.rowCount.min}  max ${computedBaseline.rowCount.max}\n` +
        `    null  ${nulls}\n`,
    );
    computed += 1;
  }

  if (computed === 0) {
    err('\n  no collector had enough archived history for a baseline.\n\n');
    return 1;
  }
  out('\n');
  return 0;
}

/* ------------------------------------------------------------------ the ledger -- */

/**
 * Tonight's verdicts, per collector, into the ledger.
 *
 * Run by `scripts/nightly-capture.sh` after the watchers, not from inside `watch.ts`: that command
 * is on every default path and must never import the archive, let alone the driver. So the nightly
 * script runs the watchers for the human-readable output and then runs this, which scores the same
 * capture from the same store and persists the result.
 *
 * The verdicts are recomputed here rather than parsed out of the watcher's stdout, a log format is
 * not an interface, and `--exit-code` carries what `watch:once` actually returned, so the two can
 * be compared afterwards instead of one being assumed from the other.
 */
async function recordNight(options: Options, context: Context): Promise<number> {
  const { archive, store, storeRoot, out, err, now } = context;
  const available = await collectorDirectories(storeRoot);

  if (options.collector !== undefined && !available.includes(options.collector)) {
    err(`\n  no collector ${options.collector} under ${storeRoot}/.\n\n`);
    return 2;
  }
  const collectorIds = options.collector !== undefined ? [options.collector] : available;
  if (collectorIds.length === 0) {
    err(`\n  nothing under ${storeRoot}/ to score.\n\n`);
    return 1;
  }

  const recordedAt = now().toISOString();
  const events: LedgerEvent[] = [];

  for (const collectorId of collectorIds) {
    // window + 1: the newest capture is the one under test, and the baseline is the nights before
    // it. A break allowed into its own baseline quietly redefines normal.
    const history = await store.recent(collectorId, options.window + 1);
    const captured = history[history.length - 1];
    if (captured === undefined) {
      out(`  ${collectorId.padEnd(24)} no captures stored\n`);
      continue;
    }

    const baseline = baselineOf(history.slice(0, -1));
    const verdicts = evaluateAll(captured, baseline, await peerRowsFor(store, available, collectorId));
    const event = buildNightEvent({
      snapshot: captured,
      baseline,
      verdicts,
      recordedAt,
      exitCode: options.exitCode ?? null,
    });

    events.push(event);
    out(`  ${describeEvent(event)}\n`);
  }

  if (events.length === 0) {
    err('\n  nothing to record: no collector had a capture.\n\n');
    return 1;
  }

  const written = await archive.ledger.record(events);
  out(
    `\n  recorded ${written.inserted} night(s); ${written.updated} re-evaluated` +
      `${options.exitCode === undefined ? '' : `; watch:once exited ${options.exitCode}`}.\n\n`,
  );
  return 0;
}

/** The rolling baseline over the nights before tonight, or null when there is not enough history. */
function baselineOf(history: Snapshot[]): Baseline | null {
  if (history.length === 0) return null;
  try {
    return computeBaseline(history);
  } catch (error) {
    // "Not enough usable history yet" is a state the watchers already handle by taking a null
    // baseline. It is not a failure of the night.
    if (error instanceof BaselineError) return null;
    throw error;
  }
}

/**
 * Every watcher's reading of one capture.
 *
 * The same three the nightly run prints. Constructed here rather than imported as a list because
 * `src/watch/` deliberately exports factories, and the plausibility watcher needs its peer rows.
 */
function evaluateAll(
  captured: Snapshot,
  baseline: Baseline | null,
  peerRows: readonly ProductRow[],
): Verdict[] {
  const watchers = [
    statusWatcher,
    createDriftWatcher(),
    createPlausibilityWatcher({ peerRows: [...peerRows] }),
  ];
  return watchers.map((watcher) => watcher.evaluate(captured, baseline));
}

/**
 * The newest capture from every *other* collector, as read-only context.
 *
 * `scraper create` builds a template from one page, so this project runs one collector per retailer
 * and a single capture holds one retailer's rows. There is nothing inside it to cross-check a price
 * against. Peers vote on the median for a SKU and are never themselves the subject of a finding.
 */
async function peerRowsFor(
  store: SnapshotStore,
  collectors: readonly string[],
  self: string,
): Promise<ProductRow[]> {
  const rows: ProductRow[] = [];

  for (const collectorId of collectors) {
    if (collectorId === self) continue;
    const history = await store.recent(collectorId, 1);
    const latest = history[history.length - 1];
    if (latest === undefined || latest.status !== 'ready') continue;
    const priced = asProductRows(latest.rows);
    if (priced === null) continue;
    rows.push(...priced);
  }
  return rows;
}

/**
 * One heal attempt into the ledger.
 *
 * A separate invocation rather than a hook inside `npm run heal`, for the same boundary reason:
 * the heal command is a default path and may not import the archive. The seam is deliberate, the
 * loop prints what it did, and this records it.
 */
async function recordHeal(options: Options, context: Context): Promise<number> {
  const { archive, out, now } = context;
  // Checked in `parseOptions`; narrowed here.
  if (options.collector === undefined || options.gate === undefined || options.outcome === undefined) {
    throw new UsageError('--record-heal needs --collector, --gate and --outcome.');
  }

  const startedAt = now().toISOString();
  const event = buildHealEvent({
    collectorIdBefore: options.collector,
    collectorIdAfter: options.collectorAfter ?? options.collector,
    startedAt,
    recordedAt: startedAt,
    trigger: options.trigger,
    prompt: options.prompt,
    gate: options.gate,
    outcome: options.outcome,
    pageLoads: options.pageLoads ?? null,
  });

  const written = await archive.ledger.record([event]);
  out(`  ${describeEvent(event)}\n`);
  out(
    `\n  recorded ${written.inserted} heal event(s); ${written.skipped} already held.\n` +
      `  The collector id ${event.collectorIdChanged ? 'CHANGED, which contradicts the whole thesis' : 'is unchanged, which is the thesis'}.\n\n`,
  );
  return written.inserted === 0 ? 1 : 0;
}

/**
 * The ledger, newest first.
 *
 * The summary line is the point of the whole collection: how many heals this system has done, and
 * in how many of them the collector id survived. That is the hackathon's claim, and here it is a
 * count rather than a sentence.
 */
async function printEvents(options: Options, context: Context): Promise<number> {
  const { archive, out, err } = context;

  const query = {
    limit: options.limit,
    ...(options.collector === undefined ? {} : { collectorId: options.collector }),
    ...(options.kind === undefined ? {} : { kind: options.kind }),
    ...(options.since === undefined ? {} : { since: options.since }),
  };
  const events = await archive.ledger.recent(query);

  if (events.length === 0) {
    err('\n  the ledger holds nothing matching that. Run `npm run archive -- --record-night`.\n\n');
    return 1;
  }

  for (const event of events) out(`  ${describeEvent(event)}\n`);

  // The site cannot import this module: a disqualifying preflight check walks the import graph
  // from `src/cli/site.ts` and fails if it reaches `src/archive/`. So the ledger reaches the page
  // the same way every capture does, as bytes committed to the repository, and the export says
  // when it was taken so nobody reads it as live.
  if (options.json !== undefined) {
    const { writeFile, mkdir } = await import('node:fs/promises');
    const target = path.resolve(options.json);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(
      target,
      `${JSON.stringify({ exportedAt: context.now().toISOString(), events }, null, 2)}\n`,
      'utf8',
    );
    out(`  exported ${events.length} event(s) to ${options.json}\n`);
  }

  const heals = events.filter((event) => event.kind === 'heal');
  const changed = heals.filter((event) => event.kind === 'heal' && event.collectorIdChanged);
  const quiet = events.filter((event) => event.kind === 'night' && event.classification === 'quiet');

  out(
    `\n  ${events.length} event(s): ${events.length - heals.length} night(s), ${quiet.length} of them quiet; ` +
      `${heals.length} heal(s), collector id changed in ${changed.length}.\n\n`,
  );
  return 0;
}

function reportTrouble(options: {
  conflicts: readonly ArchiveConflict[];
  failures: readonly string[];
  err: (text: string) => void;
  side: string;
}): void {
  const { conflicts, failures, err, side } = options;
  if (conflicts.length > 0) {
    err(`\n  ${conflicts.length} capture id(s) hold different bytes on ${side}:\n`);
    for (const conflict of conflicts) err(`    ${describeConflict(conflict)}\n`);
    err(
      '  A snapshot is immutable evidence. Either the capture pipeline rewrote history, or two\n' +
        '  machines are writing the same --label. Nothing was overwritten.\n',
    );
  }
  if (failures.length > 0) {
    err(`\n  ${failures.length} write(s) refused:\n`);
    for (const failure of failures) err(`    ${failure}\n`);
  }
}

// Run only when invoked as a command, so the suite can drive `run` directly against an in-memory
// archive instead of spawning a process that would need a cluster.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      process.stderr.write(
        `\n  archive failed: ${error instanceof Error ? error.message : String(error)}\n\n`,
      );
      process.exitCode = 1;
    });
}
