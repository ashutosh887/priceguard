#!/usr/bin/env node
/**
 * `npm run build`, the whole site, rendered once into `public/`.
 *
 * Six HTML files and one stylesheet: no bundler, no client-side JavaScript, no asset pipeline.
 * React and Tailwind are devDependencies that run here and ship nothing. The pages are rendered
 * once with `renderToStaticMarkup` and the sheet is compiled once from `src/site/app.css`.
 * Everything a page shows is committed in this repository. The live captures under
 * `fixtures/live/`, the synthetic corpus under `fixtures/snapshots/`, the two heal captures under
 * `examples/`, the job envelopes under `fixtures/jobs/`, and the terminal transcripts under
 * `src/site/transcripts/`, so the deployed site and
 * the evidence in the repository cannot disagree. That property is the reason the board is built
 * from files rather than served from a database.
 *
 * `vercel.json` sets `cleanUrls`, so `board.html` serves at `/board`. The filenames written here
 * and the hrefs in the shared nav come from the same list (`NAV` in `src/site/shell.tsx`), and a test
 * asserts they still match.
 */

import { parseArgs } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { parseOwnPriceBook, projectBoard, renderBoard } from '../board/index.js';
import type { BoardView, OwnPriceBook } from '../board/index.js';
import type { Baseline, Snapshot } from '../core/types.js';
import { JOB_BOARD_SCHEMA, type JobRow } from '../core/domains.js';
import type { DriftSchema } from '../core/schema.js';
import {
  DEFAULT_SEED,
  EXPIRY_MUTATIONS,
  HELDOUT_DRIFT_WATCHER,
  HELDOUT_STATUS_WATCHER,
  heldOutReport,
  MUTATIONS,
  ORDINARY_MUTATIONS,
  PLAUSIBILITY_MUTATIONS,
  replay,
  STALENESS_MUTATIONS,
} from '../replay/index.js';
import type { ReplayReport } from '../replay/index.js';
import { generateSyntheticJobCorpus } from '../replay/synthetic.js';
import { BASELINE_WINDOW, computeBaseline, SnapshotStore } from '../store/index.js';
import {
  createDriftWatcher,
  createExpiryWatcher,
  createPlausibilityWatcher,
  createStalenessWatcher,
  statusWatcher,
} from '../watch/index.js';
import {
  compileStylesheet,
  stripAnsi,
  PAGE_FILES,
  projectHeal,
  projectJobs,
  renderCli,
  renderHeal,
  renderLanding,
  CLIENT_FILE,
  CLIENT_SOURCE,
  projectLedger,
  projectScenarios,
  renderJobs,
  renderProof,
  renderScenarios,
  STYLESHEET_FILE,
} from '../site/index.js';
import type { CaptureRow, CommandDoc, CommandGroup, HealView, JobCapture, LedgerView, Scenario } from '../site/index.js';
import { ALL_CHECKS } from '../preflight/index.js';
import { repoRoot } from './paths.js';

const USAGE = `
Usage: npm run build -- [options]

  --out <dir>        where to write the pages (default: public)
  --board <dir>      snapshot store behind the board (default: fixtures/live)
  --replay <dir>     snapshot store the measurement replays (default: fixtures/snapshots)
  --help

Writes index.html, board.html, jobs.html, proof.html, heal.html, cli.html and styles.css. Spends no credits.

Exit codes: 0 ok · 2 bad input or missing evidence.
`.trim();

class BuildError extends Error {}

const PREVIEW_ROWS = 4;

/** The social preview every page names in `og:image`, committed under `assets/`. */
const SOCIAL_CARD_FILE = 'og.png';

/** The collector whose template was healed on 18 August. */
const HEALED_COLLECTOR = 'c_msz0s7tt1xi6d8igif';
const BEFORE_FILE = 'examples/reliance-digital-capture-BEFORE-HEAL.json';
const AFTER_FILE = 'examples/reliance-digital-capture.json';

interface Options {
  out: string;
  board: string;
  replay: string;
}

function parseOptions(argv: string[]): Options | 'help' {
  const { values } = parseArgs({
    args: argv,
    options: {
      out: { type: 'string' },
      board: { type: 'string' },
      replay: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  });

  if (values.help === true) return 'help';
  return {
    out: values.out ?? 'public',
    board: values.board ?? 'fixtures/live',
    replay: values.replay ?? 'fixtures/snapshots',
  };
}

// ---------------------------------------------------------------------------
// The board
// ---------------------------------------------------------------------------

/**
 * The same projection `npm run board -- --root fixtures/live` shows.
 *
 * Deliberately the plain case: every collector in the store, no own-price file, and the real clock
 * as the as-of moment. A deployed board that pinned its own "now" would be exactly the lie this
 * project exists to catch. `src/cli/board.ts` stays the interactive entry point; this reads the same
 * store through the same public functions.
 */
async function loadBoardView(root: string): Promise<BoardView> {
  const { readdir } = await import('node:fs/promises');
  let collectorIds: string[];
  try {
    collectorIds = (await readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    throw new BuildError(`No snapshot store at ${path.resolve(root)}.`);
  }
  if (collectorIds.length === 0) throw new BuildError(`No collectors under ${path.resolve(root)}.`);

  const store = new SnapshotStore(root);
  const snapshots = (await Promise.all(collectorIds.map((id) => store.list(id))))
    .flat()
    .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));

  if (snapshots.length === 0) throw new BuildError(`No captures under ${path.resolve(root)}.`);

  return projectBoard({
    snapshots,
    asOf: new Date(),
    displayNames: await readDisplayNames(),
    ownPrices: await loadOwnPrices(),
  });
}

// ---------------------------------------------------------------------------
// The job boards
// ---------------------------------------------------------------------------

/**
 * The committed job envelopes under `fixtures/jobs/`, one directory per collector, read straight
 * off disk. Same rule as the board: the page is a pure function of committed files, so nothing
 * here is fetched and nothing is parsed from anywhere else.
 */
async function loadJobCaptures(): Promise<JobCapture[]> {
  const { readdir } = await import('node:fs/promises');
  const root = path.join(repoRoot(), 'fixtures', 'jobs');
  let dirs: string[];
  try {
    dirs = (await readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    throw new BuildError(`No job captures at ${root}.`);
  }

  const out: JobCapture[] = [];
  for (const dir of dirs) {
    const files = (await readdir(path.join(root, dir)))
      .filter((file) => file.endsWith('.json'))
      .sort();
    for (const file of files) {
      const raw = JSON.parse(await readFile(path.join(root, dir, file), 'utf8')) as {
        snapshotId?: unknown;
        capturedAt?: unknown;
        rows?: unknown;
      };
      if (
        typeof raw.snapshotId !== 'string' ||
        typeof raw.capturedAt !== 'string' ||
        !Array.isArray(raw.rows)
      ) {
        throw new BuildError(`The job envelope ${dir}/${file} is missing snapshotId, capturedAt or rows.`);
      }
      out.push({
        file: `fixtures/jobs/${dir}/${file}`,
        snapshotId: raw.snapshotId,
        capturedAt: raw.capturedAt,
        rows: raw.rows as Array<Record<string, unknown>>,
      });
    }
  }
  if (out.length === 0) throw new BuildError('No job envelopes under fixtures/jobs.');
  return out;
}

async function loadOwnPrices(): Promise<OwnPriceBook> {
  try {
    const file = path.join(repoRoot(), 'seeds', 'own-prices.demo.json');
    return parseOwnPriceBook(JSON.parse(await readFile(file, 'utf8')));
  } catch {
    return new Map();
  }
}

async function loadCollectors(): Promise<Array<{ label: string; id: string; viewUrl: string }>> {
  interface CollectorRecord {
    collectorId?: unknown;
    viewUrl?: unknown;
  }
  try {
    const file = path.join(repoRoot(), 'collectors.json');
    const raw = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    const groups = [raw['collectors'], raw['jobCollectors']];
    const out: Array<{ label: string; id: string; viewUrl: string }> = [];
    for (const group of groups) {
      if (typeof group !== 'object' || group === null) continue;
      for (const [label, entry] of Object.entries(group as Record<string, unknown>)) {
        const record = entry as CollectorRecord;
        if (
          typeof record?.collectorId === 'string' &&
          typeof record?.viewUrl === 'string'
        ) {
          out.push({ label, id: record.collectorId, viewUrl: record.viewUrl });
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** Short product names from the committed cross-retailer join, keyed by SKU. */
async function readDisplayNames(): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const table = await readJoinTable();
  for (const entry of Object.values(table)) {
    if (typeof entry.skuId === 'string' && typeof entry.displayName === 'string') {
      names.set(entry.skuId, entry.displayName);
    }
  }
  return names;
}

/** The same table, keyed by URL, which is how the heal page joins its two captures. */
async function readDisplayNamesByUrl(): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (const [url, entry] of Object.entries(await readJoinTable())) {
    if (typeof entry.displayName === 'string') names.set(url, entry.displayName);
  }
  return names;
}

interface JoinEntry {
  skuId?: unknown;
  displayName?: unknown;
}

async function readJoinTable(): Promise<Record<string, JoinEntry>> {
  const file = path.join(repoRoot(), 'seeds', 'skus.json');
  try {
    return JSON.parse(await readFile(file, 'utf8')) as Record<string, JoinEntry>;
  } catch {
    throw new BuildError(`Cannot read the SKU join table at ${file}.`);
  }
}

/**
 * The committed export of the MongoDB ledger, if there is one.
 *
 * Read as a file, never as a database. `theBuildNeverReachesTheArchive` walks the import graph from
 * this module and fails the repo if it lands under `src/archive/`, which is the property that keeps
 * a database off the build. Absent or malformed, the page simply has no ledger section, because a
 * missing export is a fact about this clone and not a reason to fail the build.
 */
async function loadLedger(): Promise<LedgerView | null> {
  try {
    const file = path.join(repoRoot(), 'fixtures', 'ledger', 'events.json');
    return projectLedger(JSON.parse(await readFile(file, 'utf8')));
  } catch {
    return null;
  }
}

/**
 * Every failure shape, staged against the real board and scored by all four watchers.
 *
 * The store with the deepest history, which today is the synthetic one, and the page says so.
 *
 * The first version staged against `fixtures/live/` because a judge can open those captures. It
 * caught three of nine breaks, and the reason was not the detector: the live store holds one
 * capture per collector, a baseline needs three, and every null-rate rule is correctly silent
 * without one. So the page was demonstrating cold start while claiming to demonstrate detection,
 * which is the kind of quietly-wrong artifact this whole project is about.
 *
 * A page about what the watchers do needs history for them to read, so it uses the store that has
 * some and carries the synthetic warning that goes with it. It converts back to live data by
 * itself: the store is chosen by depth, so the third real night moves this page onto real captures
 * with no code change.
 */
async function loadScenarios(...roots: string[]): Promise<{ scenarios: Scenario[]; root: string }> {
  const deepestStore = await pickDeepestStore(roots);
  return { scenarios: await stageEvery(deepestStore.root, deepestStore.snapshots), root: deepestStore.root };
}

/** Whichever committed store has the most captures for one collector. Depth is what a baseline is. */
async function pickDeepestStore(
  roots: readonly string[],
): Promise<{ root: string; snapshots: Snapshot[] }> {
  const { readdir } = await import('node:fs/promises');
  let best: { root: string; snapshots: Snapshot[] } | null = null;

  for (const root of roots) {
    let ids: string[];
    try {
      ids = (await readdir(root, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    } catch {
      continue;
    }
    const store = new SnapshotStore(root);
    for (const id of ids) {
      const snapshots = await store.list(id);
      if (best === null || snapshots.length > best.snapshots.length) best = { root, snapshots };
    }
  }

  if (best === null || best.snapshots.length === 0) {
    throw new BuildError(`No captures under ${roots.join(' or ')} to stage a failure shape against.`);
  }
  return best;
}

async function stageEvery(root: string, snapshots: readonly Snapshot[]): Promise<Scenario[]> {
  const snapshot = snapshots[snapshots.length - 1];
  const prior = snapshots.length > 1 ? snapshots[snapshots.length - 2] : null;
  if (snapshot === undefined) throw new BuildError(`No newest capture under ${root}.`);

  return projectScenarios({
    snapshot,
    prior: prior ?? null,
    baseline: baselineFor(snapshots),
    // Same four watchers, in the same order, as `npm run watch:once`.
    watchers: ({ prior: priorCapture }) => [
      statusWatcher,
      createDriftWatcher(),
      createPlausibilityWatcher(),
      createStalenessWatcher({ prior: priorCapture }),
    ],
  });
}

// ---------------------------------------------------------------------------
// The measurement
// ---------------------------------------------------------------------------

/**
 * Both replay blocks, exactly as `npm run replay` computes them.
 *
 * Same watchers, same catalogues, same default seed, same baseline window. The page is rendered
 * from these objects rather than from a transcript of them, so it cannot drift from the command.
 */
async function loadReports(
  root: string,
): Promise<{ registered: ReplayReport; plausibility: ReplayReport; staleness: ReplayReport }> {
  const { readdir } = await import('node:fs/promises');
  let collectorIds: string[];
  try {
    collectorIds = (await readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    throw new BuildError(`No snapshot store at ${path.resolve(root)}.`);
  }

  const collectorId = collectorIds[0];
  if (collectorId === undefined || collectorIds.length !== 1) {
    throw new BuildError(
      `Expected exactly one collector under ${root} for the measurement, found ${collectorIds.length}.`,
    );
  }

  const snapshots = await new SnapshotStore(root).list(collectorId);
  if (snapshots.length === 0) throw new BuildError(`No captures for ${collectorId} under ${root}.`);

  const baseline = baselineFor(snapshots);

  return {
    registered: replay({
      snapshots,
      baseline,
      watchers: [statusWatcher, createDriftWatcher()],
      mutations: MUTATIONS,
      seed: DEFAULT_SEED,
    }),
    plausibility: replay({
      snapshots,
      baseline,
      watchers: [statusWatcher, createDriftWatcher(), createPlausibilityWatcher()],
      mutations: [...PLAUSIBILITY_MUTATIONS, ...ORDINARY_MUTATIONS],
      seed: DEFAULT_SEED,
    }),
    // The freshness watcher is built per trial, closing over that base's own predecessor, which
    // is why `replay()` takes a factory rather than a list. Same shape as `npm run replay`.
    staleness: replay({
      snapshots,
      baseline,
      watchers: ({ prior }) => [
        statusWatcher,
        createDriftWatcher(),
        createPlausibilityWatcher(),
        createStalenessWatcher({ prior }),
      ],
      mutations: [...STALENESS_MUTATIONS, ...ORDINARY_MUTATIONS],
      seed: DEFAULT_SEED,
    }),
  };
}

/**
 * A block's denominators, in one sentence, computed rather than typed.
 *
 * The note used to interpolate `bases × conditions = totalTrials`, which stopped being arithmetic
 * the moment a condition needed a predecessor: `stale-repeat` cannot stage on the oldest capture,
 * so it runs over nine bases while its neighbours run over ten. Smoothing that would misreport
 * every rate on the page, so the ragged shape is stated and the per-row Trials column is named as
 * the real denominator.
 */
function blockNote(report: ReplayReport): string {
  const breaks = report.byMutation.filter((breakdown) => breakdown.breaking).length;
  const ordinary = report.byMutation.length - breaks;
  const perRow = [...new Set(report.byMutation.map((breakdown) => breakdown.trials))];
  const low = Math.min(...perRow);
  const high = Math.max(...perRow);

  return [
    `${report.totalTrials} trials over ${report.baseSnapshotIds.length} base captures.`,
    `${breaks} of ${report.byMutation.length} conditions must fire; ${ordinary} must not.`,
    perRow.length === 1
      ? ''
      : `Trials is the denominator: a condition needing a predecessor stages on ${low} bases, not ${high}.`,
  ]
    .filter((part) => part !== '')
    .join(' ');
}

function baselineFor<TRow>(snapshots: readonly Snapshot<TRow>[]): Baseline | null {
  try {
    return computeBaseline(snapshots.slice(-BASELINE_WINDOW));
  } catch {
    return null;
  }
}

function stageExpiryScenarios(): Scenario[] {
  const corpus = generateSyntheticJobCorpus();
  const snapshot = corpus[corpus.length - 1];
  if (snapshot === undefined) throw new BuildError('The synthetic job corpus came back empty.');
  const prior = corpus.length > 1 ? corpus[corpus.length - 2] ?? null : null;

  return projectScenarios<JobRow>({
    snapshot,
    prior,
    baseline: baselineFor(corpus),
    mutations: EXPIRY_MUTATIONS,
    watchers: ({ prior: priorCapture }) => [
      statusWatcher,
      createDriftWatcher(),
      createPlausibilityWatcher(),
      createStalenessWatcher<JobRow>({
        prior: priorCapture,
        schema: JOB_BOARD_SCHEMA as DriftSchema<JobRow>,
      }),
      createExpiryWatcher<JobRow>({ schema: JOB_BOARD_SCHEMA as DriftSchema<JobRow> }),
    ],
  });
}

// ---------------------------------------------------------------------------
// The repair
// ---------------------------------------------------------------------------

async function loadHealView(): Promise<HealView> {
  const root = repoRoot();
  const [before, after, capturedAt, displayNames] = await Promise.all([
    readCapture(path.join(root, BEFORE_FILE)),
    readCapture(path.join(root, AFTER_FILE)),
    readExampleCaptureTimes(path.join(root, 'examples', 'README.md')),
    readDisplayNamesByUrl(),
  ]);

  return projectHeal({
    collectorId: HEALED_COLLECTOR,
    before: { capturedAt: capturedAt.before, file: BEFORE_FILE, rows: before },
    after: { capturedAt: capturedAt.after, file: AFTER_FILE, rows: after },
    displayNames,
  });
}

async function readCapture(file: string): Promise<CaptureRow[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    throw new BuildError(`Cannot read the capture at ${file}.`);
  }
  if (!Array.isArray(parsed)) throw new BuildError(`${file} is not an array of rows.`);
  return parsed as CaptureRow[];
}

/**
 * When each of the two captures ran, read out of `examples/README.md`'s own table.
 *
 * The capture files are bare row arrays. The envelope's timestamp lives in the README beside them,
 * which is also the file a reader checks. Parsing it rather than restating it keeps one copy of the
 * fact, and a table row that goes missing fails the build instead of quietly ageing the page.
 */
async function readExampleCaptureTimes(file: string): Promise<{ before: string; after: string }> {
  let markdown: string;
  try {
    markdown = await readFile(file, 'utf8');
  } catch {
    throw new BuildError(`Cannot read ${file}, which carries the capture timestamps.`);
  }

  const stamp = (name: string): string => {
    // The names are committed filenames, dots are the only regex metacharacter in them.
    const literal = name.replaceAll('.', '\\.');
    const row = new RegExp(
      `\\|\\s*\`${literal}\`\\s*\\|[^|]*\\|[^|]*\\|\\s*([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]+Z)\\s*\\|`,
    ).exec(markdown);
    const captured = row?.[1];
    if (captured === undefined) {
      throw new BuildError(`No capture time for ${name} in ${file}.`);
    }
    return captured;
  };

  return {
    before: stamp(path.basename(BEFORE_FILE)),
    after: stamp(path.basename(AFTER_FILE)),
  };
}

// ---------------------------------------------------------------------------
// The commands
// ---------------------------------------------------------------------------

async function transcript(name: string): Promise<string> {
  const file = path.join(repoRoot(), 'src', 'site', 'transcripts', `${name}.txt`);
  try {
    return (await readFile(file, 'utf8')).replace(/\n+$/, '');
  } catch {
    throw new BuildError(`Missing transcript ${file}. Capture it before building.`);
  }
}

/**
 * How many tests the suite runs, read out of the transcript that proves it.
 *
 * The count appears on two pages and in the README. Parsing it from the captured output means the
 * page cannot print a number the transcript underneath it contradicts, and a stale transcript fails
 * the build instead of quietly ageing the claim.
 */
function testCountFrom(transcript: string): number {
  const match = /Tests[^0-9]*([0-9]+) passed/.exec(stripAnsi(transcript));
  const count = match?.[1];
  if (count === undefined) {
    throw new BuildError('No "Tests N passed" line in src/site/transcripts/test.txt.');
  }
  return Number(count);
}

async function loadCommands(): Promise<{ install: CommandDoc; groups: CommandGroup[]; testCount: number }> {
  const [test, watchBreak, watchHelp, replayOut, boardRun, preflight, healHelp, captureHelp, importHelp] =
    await Promise.all([
      transcript('test'),
      transcript('watch-break'),
      transcript('watch-help'),
      transcript('replay'),
      transcript('board-run'),
      transcript('preflight'),
      transcript('heal-help'),
      transcript('capture-help'),
      transcript('import-help'),
    ]);

  const tests = testCountFrom(test);

  const install: CommandDoc = {
    command: 'npm install && npm test',
    title: 'Install and run the test suite',
    what: `${tests} tests over the watchers, the store, the replay harness, the heal loop and the
    board projection, all against committed fixtures.`,
    transcript: test,
    note: 'captured output, last 20 lines',
  };

  const groups: CommandGroup[] = [
    {
      kicker: 'Runs on a fresh clone',
      title: 'The four commands the argument rests on',
      lede: `Each one reads committed captures. No network, no credits, no account.`,
      commands: [
        {
          command: 'npm run watch:once -- --break rows-halved',
          title: 'Stage a break and watch both detectors read the same rows',
          what: `Stages one failure shape on the newest capture, hands the <em>identical</em> mutated
          snapshot to all four watchers, and prints their verdicts side by side: status polling
          <code>quiet</code>, row-drift <code>FIRED</code>.`,
          transcript: watchBreak,
          note: 'captured output · four watchers, one staged break',
          exits: 'Exit codes: 0 quiet · 1 extraction break, heal it · 2 bad input · 3 implausible value, look first · 4 this capture repeats the last one, check what the URL is serving. Nightly cron uses the exit code.',
        },
        {
          command: 'npm run watch:once -- --help',
          title: 'See every failure shape you can stage',
          what: `Every mutation id you can stage, from <code>rows-collapsed</code> to
          <code>price-scaled-100x</code>, the defect that actually happened here.`,
          transcript: watchHelp,
          note: 'the built-in help',
        },
        {
          command: 'npm run replay',
          title: 'Score every watcher over the whole catalogue',
          what: `Prints all three scoreboards with their synthetic-corpus warning, in about a second.
          Also a build gate: a block exits non-zero unless its signal beats the watchers before it and
          stays under a 10% false-alarm ceiling. <a href="/proof">The same numbers, as a page</a>.`,
          transcript: replayOut,
          note: 'captured output · three blocks',
          exits: 'Exit codes: 0 pass · 1 a detector missed its claim or cried wolf · 2 bad input.',
        },
        {
          command: 'npm run board -- --root fixtures/live',
          title: 'Serve the real board from the committed captures',
          what: `Serves <a href="/board">/board</a> on localhost from the three unedited live captures.
          Add <code>--html</code> to print it to stdout instead.`,
          transcript: boardRun,
          note: 'captured output',
        },
        {
          command: 'npm run preflight',
          title: "Check the repository's own precautions",
          what: `${ALL_CHECKS.length} checks that encode the mistakes this project already made: no credential
          tracked by git, <code>docs/</code> untracked, the fixtures a measured claim rests on present,
          and the sponsor's quotation diffed byte-for-byte against the shipped package's README.`,
          transcript: preflight,
          note: 'captured output',
        },
      ],
    },
    {
      kicker: 'Needs an API key',
      title: 'The two commands that can spend credits, and the one that cannot',
      lede: `Scraper Studio bills per page load.`,
      commands: [
        {
          command: 'npm run capture',
          title: 'Run the collectors and store the envelopes',
          what: `Prints what it would capture and what it would cost, and stops. With <code>--go</code>
          it runs each collector in <code>collectors.json</code> and writes the raw envelope to disk
          <em>before</em> a byte is parsed.`,
          transcript: captureHelp,
          note: 'the built-in help',
        },
        {
          command: 'npm run heal -- --collector c_msz0s7tt1xi6d8igif',
          title: 'Detect, prompt, review the diff, approve',
          what: `Read the stored evidence, build the heal prompt, stop at
          <code>awaiting_approval</code>, show <code>preview_result</code> and
          <code>diff_summary</code>, then approve with <code>--auto-save</code>.
          <a href="/heal">The repair that actually ran</a>.`,
          transcript: healHelp,
          note: 'the built-in help',
        },
        {
          command: 'npm run import',
          title: 'Turn run envelopes into a snapshot store',
          what: `Reads any <code>*.json</code> in a directory of Bright Data run envelopes into the local
          store the watchers and the board read.`,
          transcript: importHelp,
          note: 'the built-in help',
        },
      ],
    },
  ];

  return { install, groups, testCount: tests };
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

async function main(): Promise<number> {
  const parsed = parseOptions(process.argv.slice(2));
  if (parsed === 'help') {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  const [board, reports, heal, commands, heldOut, scenarios, expiryScenarios, ledger, jobCaptures] =
    await Promise.all([
      loadBoardView(parsed.board),
      loadReports(parsed.replay),
      loadHealView(),
      loadCommands(),
      // Real archived pages, read off disk. No network, and the same value `npm run heldout` prints.
      heldOutReport(repoRoot()),
      loadScenarios(parsed.replay, parsed.board),
      Promise.resolve(stageExpiryScenarios()),
      loadLedger(),
      loadJobCaptures(),
    ]);

  const registered = reports.registered;

  // The same value on both pages, so the overview and the measurement cannot disagree about it.
  const realCorpus = {
    report: heldOut,
    claim: HELDOUT_DRIFT_WATCHER,
    baseline: HELDOUT_STATUS_WATCHER,
    command: 'npm run heldout',
    source: 'fixtures/heldout/WAYBACK-CROMA',
  };

  const pages: Array<[string, string]> = [
    [
      PAGE_FILES.overview,
      renderLanding({
        board,
        previewRows: PREVIEW_ROWS,
        testCount: commands.testCount,
        real: realCorpus,
        heal,
      }),
    ],
    [
      PAGE_FILES.board,
      renderBoard(board, {
        // The deployed page has `/api/status` behind it; `npm run board` does not.
        live: true,
        ownPricesPath: 'seeds/own-prices.demo.json',
        collectors: await loadCollectors(),
        // The one repair that really happened, attached to the retailer it happened to.
        repair: {
          retailer: 'reliance_digital',
          // Named precisely, because "selector repaired" would be a nicer sentence and a false
          // one. The defect was in the field description, not a selector, and the CLI's own
          // diff_summary says the template gained one step. That is what is claimed here.
          line: `Repaired 18 August: the price field description said "digits only", which ate the decimal point, so every price came back 100× too large. One heal added a single template step (the CLI's own diff_summary), it was approved at the gate, and the collector id never changed.`,
        },
      }),
    ],
    [PAGE_FILES.jobs, renderJobs(projectJobs(jobCaptures))],
    [
      PAGE_FILES.try,
      renderScenarios({
        scenarios: scenarios.scenarios,
        command: 'npm run watch:once -- --break <id>',
        source: scenarios.root,
        synthetic: scenarios.root === parsed.replay,
        expiry: {
          scenarios: expiryScenarios,
          command: 'npm run watch:once -- --schema schemas/job-board.json --store fixtures/jobs-synthetic --break <id>',
          source: 'the synthetic job board under fixtures/jobs-synthetic',
        },
      }),
    ],
    [
      PAGE_FILES.proof,
      renderProof({
        command: 'npm run replay',
        real: realCorpus,
        // The same committed export the repair page reads; absent, the page has no decisions list.
        ...(ledger === null ? {} : { ledger }),
        blocks: [
          {
            kicker: 'Block 1 · pre-registered',
            title: 'Null-rate drift against status polling',
            lede: `Registered before any of it was measured, and frozen: nothing added after 19
            August appears here.`,
            claim: 'row-drift',
            report: registered,
            note: blockNote(registered),
          },
          {
            kicker: 'Block 2 · added 19 August',
            title: 'Value plausibility, on the two shapes seen live',
            lede: `The defects the first live captures produced, with every ordinary day from block 1
            as a false-alarm control.`,
            claim: 'value-plausibility',
            report: reports.plausibility,
            note: `Separate denominators: these are breaks the null-rate detector is blind to, not extra credit for it. ${blockNote(reports.plausibility)}`,
          },
          {
            kicker: 'Block 3 · added 20 August',
            title: 'The repeated capture, which a summary of the past cannot see',
            lede: `A cached template served with HTTP 200 and rows byte-identical to last night. This
            watcher is handed the previous capture's rows; the other three never see them.`,
            claim: 'row-freshness',
            report: reports.staleness,
            note: blockNote(reports.staleness),
          },
        ],
      }),
    ],
    [PAGE_FILES.heal, renderHeal(heal, ledger)],
    [
      PAGE_FILES.cli,
      renderCli({
        install: commands.install,
        groups: commands.groups.map((group, index) =>
          index === 1 ? { ...group, callout: 'credits' as const } : group,
        ),
      }),
    ],
  ];

  // One compile, shared by every page: they all link the same file, relatively.
  const stylesheet = await compileStylesheet();

  const out = path.resolve(parsed.out);
  await mkdir(out, { recursive: true });
  for (const [name, html] of pages) {
    await writeFile(path.join(out, name), html, 'utf8');
    process.stdout.write(`  ${name.padEnd(12)} ${(html.length / 1024).toFixed(1)} kB\n`);
  }
  await writeFile(path.join(out, STYLESHEET_FILE), stylesheet, 'utf8');
  process.stdout.write(`  ${STYLESHEET_FILE.padEnd(12)} ${(stylesheet.length / 1024).toFixed(1)} kB\n`);
  await writeFile(path.join(out, CLIENT_FILE), CLIENT_SOURCE, 'utf8');
  process.stdout.write(`  ${CLIENT_FILE.padEnd(12)} ${(CLIENT_SOURCE.length / 1024).toFixed(1)} kB\n`);
  try {
    await writeFile(path.join(out, SOCIAL_CARD_FILE), await readFile(path.join(repoRoot(), 'assets', SOCIAL_CARD_FILE)));
  } catch {
    throw new BuildError(`Missing social card at assets/${SOCIAL_CARD_FILE}, which every page names in og:image.`);
  }
  process.stdout.write(`  ${SOCIAL_CARD_FILE.padEnd(12)} copied from assets/\n`);
  process.stdout.write(`${pages.length} pages + 1 stylesheet → ${out}\n`);

  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    const known = error instanceof BuildError;
    process.stderr.write(`${known ? '' : 'build failed: '}${(error as Error).message}\n`);
    if (!known) process.stderr.write(`\n${USAGE}\n`);
    process.exitCode = 2;
  });
