#!/usr/bin/env node
/**
 * `npm run build` — the whole site, rendered once into `public/`.
 *
 * Five HTML files and one stylesheet: no bundler, no client-side JavaScript, no asset pipeline.
 * React and Tailwind are devDependencies that run here and ship nothing — the pages are rendered
 * once with `renderToStaticMarkup` and the sheet is compiled once from `src/site/app.css`.
 * Everything a page shows is committed in this repository — the live captures under
 * `fixtures/live/`, the synthetic corpus under `fixtures/snapshots/`, the two heal captures under
 * `examples/`, and the terminal transcripts under `src/site/transcripts/` — so the deployed site and
 * the evidence in the repository cannot disagree. That property is the reason the board is built
 * from files rather than served from a database.
 *
 * `vercel.json` sets `cleanUrls`, so `board.html` serves at `/board`. The filenames written here
 * and the hrefs in the shared nav come from the same list (`NAV` in `src/site/shell.ts`), and a test
 * asserts they still match.
 */

import { parseArgs } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { projectBoard, renderBoard } from '../board/index.js';
import type { BoardView } from '../board/index.js';
import type { Baseline, Snapshot } from '../core/types.js';
import { DEFAULT_SEED, MUTATIONS, ORDINARY_MUTATIONS, PLAUSIBILITY_MUTATIONS, replay } from '../replay/index.js';
import type { ReplayReport } from '../replay/index.js';
import { BASELINE_WINDOW, computeBaseline, SnapshotStore } from '../store/index.js';
import { createDriftWatcher, createPlausibilityWatcher, statusWatcher } from '../watch/index.js';
import {
  compileStylesheet,
  stripAnsi,
  PAGE_FILES,
  projectHeal,
  renderCli,
  renderHeal,
  renderLanding,
  renderProof,
  STYLESHEET_FILE,
} from '../site/index.js';
import type { CaptureRow, CommandDoc, CommandGroup, HealView } from '../site/index.js';
import { repoRoot } from './paths.js';

const USAGE = `
Usage: npm run build -- [options]

  --out <dir>        where to write the pages (default: public)
  --board <dir>      snapshot store behind the board (default: fixtures/live)
  --replay <dir>     snapshot store the measurement replays (default: fixtures/snapshots)
  --help

Writes index.html, board.html, proof.html, heal.html, cli.html and styles.css. Spends no credits.

Exit codes: 0 ok · 2 bad input or missing evidence.
`.trim();

class BuildError extends Error {}

const PREVIEW_ROWS = 4;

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
 * as the as-of moment — a deployed board that pinned its own "now" would be exactly the lie this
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
  });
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

/** The same table, keyed by URL — which is how the heal page joins its two captures. */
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

// ---------------------------------------------------------------------------
// The measurement
// ---------------------------------------------------------------------------

/**
 * Both replay blocks, exactly as `npm run replay` computes them.
 *
 * Same watchers, same catalogues, same default seed, same baseline window. The page is rendered
 * from these objects rather than from a transcript of them, so it cannot drift from the command.
 */
async function loadReports(root: string): Promise<{ registered: ReplayReport; plausibility: ReplayReport }> {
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
  };
}

function baselineFor(snapshots: readonly Snapshot[]): Baseline | null {
  try {
    return computeBaseline(snapshots.slice(-BASELINE_WINDOW));
  } catch {
    return null;
  }
}

function scoreFor(report: ReplayReport, watcher: string) {
  const score = report.watchers.find((entry) => entry.watcher === watcher);
  if (score === undefined) throw new BuildError(`The replay report has no watcher named ${watcher}.`);
  return score;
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
 * The capture files are bare row arrays — the envelope's timestamp lives in the README beside them,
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
    // The names are committed filenames — dots are the only regex metacharacter in them.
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
    board projection. No network, no API key, no Bright Data credit — every test reads committed
    fixtures.`,
    transcript: test,
    note: 'captured output, last 20 lines',
  };

  const groups: CommandGroup[] = [
    {
      kicker: 'Runs on a fresh clone',
      title: 'The four commands the argument rests on',
      lede: `Each one reads captures committed in the repository. Nothing here touches the network or
      spends a credit, so the numbers on this site can be reproduced before you have an account.`,
      commands: [
        {
          command: 'npm run watch:once -- --break rows-halved',
          title: 'Stage a break and watch both detectors read the same rows',
          what: `The single most useful command in the repository. It stages one failure shape on the
          newest capture, hands the <em>identical</em> mutated snapshot to every watcher, and prints
          their verdicts side by side — status polling <code>quiet</code>, row-drift
          <code>FIRED</code>, with the evidence each one used underneath. Seventeen mutation ids are
          available; <code>--help</code> lists them.`,
          transcript: watchBreak,
          note: 'captured output · three collectors, one staged break',
          exits: 'Exit codes: 0 quiet · 1 extraction break, heal it · 2 bad input · 3 implausible value, look first. Nightly cron uses the exit code.',
        },
        {
          command: 'npm run watch:once -- --help',
          title: 'See every failure shape you can stage',
          what: `Seventeen ids, each modelling a shape taken from the real failure surface — from
          <code>rows-collapsed</code> (zero rows on a <code>ready</code> snapshot) to
          <code>price-scaled-100x</code>, which is the defect that actually happened here.`,
          transcript: watchHelp,
          note: 'the built-in help',
        },
        {
          command: 'npm run replay',
          title: 'Score every watcher over the whole catalogue',
          what: `Stages all 13 pre-registered conditions over all 10 base captures, then the two live
          shapes over the same bases, and prints both scoreboards with their synthetic-corpus warning.
          About a second. It is also a build gate: it exits non-zero unless drift beats status polling
          and stays under a 10% false-alarm ceiling. <a href="/proof">The same numbers, as a page</a>.`,
          transcript: replayOut,
          note: 'captured output · 220 trials',
          exits: 'Exit codes: 0 pass · 1 a detector missed its claim or cried wolf · 2 bad input.',
        },
        {
          command: 'npm run board -- --root fixtures/live',
          title: 'Serve the real board from the committed captures',
          what: `Reads the three unedited live captures and serves the board on localhost — the same
          page as <a href="/board">/board</a>, from the same projection. No key, no network, no import
          step. Add <code>--html</code> to print it to stdout instead.`,
          transcript: boardRun,
          note: 'captured output',
        },
        {
          command: 'npm run preflight',
          title: "Check the repository's own precautions",
          what: `Nine checks that encode the mistakes this project already made: no credential tracked
          by git, the internal <code>docs/</code> folder untracked, the fixtures a measured claim rests
          on actually present, and — because two internal transcriptions of it were both subtly wrong —
          the sponsor's quotation diffed byte-for-byte against the shipped package's own README.`,
          transcript: preflight,
          note: 'captured output',
        },
      ],
    },
    {
      kicker: 'Needs an API key',
      title: 'The two commands that can spend credits, and the one that cannot',
      lede: `Scraper Studio bills per page load. Both credit-spending commands print the plan first and
      do nothing until you pass <code>--go</code>.`,
      commands: [
        {
          command: 'npm run capture',
          title: 'Run the collectors and store the envelopes',
          what: `Prints what it would capture and what it would cost, and stops. With <code>--go</code>
          it runs each collector in <code>collectors.json</code> and writes the raw envelope to disk
          <em>before</em> a byte is parsed — which is why a parser bug on the first live capture cost
          nothing to fix.`,
          transcript: captureHelp,
          note: 'the built-in help',
          exits: 'Exit codes: 0 ok · 1 nothing matched --only · 2 no API key configured.',
        },
        {
          command: 'npm run heal -- --collector c_msz0s7tt1xi6d8igif',
          title: 'Detect, prompt, review the diff, approve',
          what: `The loop this project is about: read the stored evidence, build the heal prompt from it,
          stop at <code>awaiting_approval</code>, show <code>preview_result</code> and
          <code>diff_summary</code>, and only then approve with <code>--auto-save</code>. Dry by
          default, and it refuses to start if the loop could bill more than
          <code>--max-page-loads</code>. <a href="/heal">The repair that actually ran</a>.`,
          transcript: healHelp,
          note: 'the built-in help',
          exits: 'Exit codes: 0 planned or healed · 1 rejected, not fixed, or failed · 2 bad input or refused.',
        },
        {
          command: 'npm run import',
          title: 'Turn run envelopes into a snapshot store',
          what: `Reads any <code>*.json</code> in a directory of Bright Data run envelopes and writes
          them into the local store the watchers and the board read. Spends nothing; needs no key.`,
          transcript: importHelp,
          note: 'the built-in help',
          exits: 'Exit codes: 0 ok · 2 bad input.',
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

  const [board, reports, heal, commands] = await Promise.all([
    loadBoardView(parsed.board),
    loadReports(parsed.replay),
    loadHealView(),
    loadCommands(),
  ]);

  const registered = reports.registered;
  const claim = scoreFor(registered, 'row-drift');
  const baseline = scoreFor(registered, 'status-polling');

  const pages: Array<[string, string]> = [
    [
      PAGE_FILES.overview,
      renderLanding({
        board,
        previewRows: PREVIEW_ROWS,
        testCount: commands.testCount,
        claims: {
          claim,
          baseline,
          conditions: registered.mutationCount,
          bases: registered.baseSnapshotIds.length,
          synthetic: registered.corpus !== 'real',
          collectorIds: registered.baseCollectorIds,
        },
        heal,
      }),
    ],
    [PAGE_FILES.board, renderBoard(board)],
    [
      PAGE_FILES.proof,
      renderProof({
        command: 'npm run replay',
        blocks: [
          {
            kicker: 'Block 1 · pre-registered',
            title: 'Null-rate drift against status polling',
            lede: `Registered before any of it was measured, and frozen: nothing added after 19
            August appears here, which is why the value signal below is absent rather than helping
            this number.`,
            claim: 'row-drift',
            report: registered,
            note: `${registered.baseSnapshotIds.length} base captures × ${registered.mutationCount} conditions = ${registered.totalTrials} trials, seed ${registered.seed}. 8 conditions are breaks a correct detector must catch; 5 are ordinary days it must ignore.`,
          },
          {
            kicker: 'Block 2 · added 19 August',
            title: 'Value plausibility, on the two shapes seen live',
            lede: `The defects the first live captures produced, with every ordinary day from block 1
            as a false-alarm control — including a 50–65% clearance and a mis-joined higher-spec
            variant, which look exactly like the defect and must not fire.`,
            claim: 'value-plausibility',
            report: reports.plausibility,
            note: `Separate denominators on purpose: these are breaks the null-rate detector is structurally blind to, not extra credit for it. ${reports.plausibility.totalTrials} trials, seed ${reports.plausibility.seed}.`,
          },
        ],
      }),
    ],
    [PAGE_FILES.heal, renderHeal(heal)],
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
