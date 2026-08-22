/**
 * `npm run watch:once`, the watchers, on the same snapshot, side by side.
 *
 * This is the submission's primary anchor. Not the replay counts, which a judge can
 * reasonably read as us marking our own homework: **this**, run live in the demo against the
 * same collector and the same snapshot, with two verdict columns and one of them silent.
 *
 * So the output is designed to be read once, at speed, on camera. Both columns are rendered
 * from the same `Verdict` type by the same code, so neither can be flattered. The status
 * poller's column is not a straw man. It prints every signal the platform exposes, because
 * it looked at every signal the platform exposes.
 *
 * The value-plausibility and freshness signals print **below** the pair rather than as extra
 * columns, for the same reason each carries its own `VerdictClass`: they are not further opinions
 * on the same question. `status-polling` and `row-drift` both answer "did the extraction work";
 * the third answers "is this number possible", the fourth answers "is any of this from today", and
 * the operator's next move differs in each case. Sitting them in the same race would suggest the
 * columns are comparable, and they are not.
 *
 * Exit code is the useful part for a cron line, and the three classes get three codes so a
 * scheduler can route them differently: 1 for an extraction break (heal it), 3 for an implausible
 * value (look at it first), 4 for a capture that repeats the previous one (look at what the URL is
 * serving: there is no template to heal). Where several fire, the sharpest finding sets the code;
 * every block still prints.
 *
 * `--schema <file>` runs the same comparison over somebody else's collector. It is the only thing
 * needed to point this detector at a domain this repo has never heard of: no TypeScript, no
 * rebuild, and the drift column is computed by the identical `createDriftWatcher`. What it cannot
 * carry across is the value-plausibility block, which reads `price`, `sku` and `retailer` by name,
 * so that block says it did not run rather than quietly printing "plausible".
 */

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import {
  BASELINE_WINDOW,
  SnapshotStore,
  asProductRows,
  computeBaseline,
  describeBaselineWindow,
  sortedByCapturedAt,
  validateOpaqueRow,
  windowFromArchive,
  windowFromHistory,
} from '../store/index.js';
import type { BaselineWindow, SnapshotReader } from '../store/index.js';
import { archiveFlagHelp, ArchiveNotUsableError, openArchiveReader } from './archive-seam.js';
import {
  createDriftWatcher,
  createExpiryWatcher,
  createPlausibilityWatcher,
  createStalenessWatcher,
  statusWatcher,
} from '../watch/index.js';
import {
  ALL_MUTATIONS,
  applyMutation,
  DEFAULT_SEED,
  EXPIRY_MUTATIONS,
  getMutation,
  isPriorRelative,
} from '../replay/index.js';
import type { Baseline, ProductRow, Snapshot, Verdict, Watcher } from '../core/types.js';
import { verdictClassOf } from '../core/types.js';
import type { DriftSchema } from '../core/schema.js';
import { measuredFields } from '../core/schema.js';
import { PRICE_BOARD_SCHEMA } from '../core/domains.js';
import { loadDriftSchemaFile, SchemaFileError } from '../schema/index.js';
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
  --schema <file>         measure a domain declared in a JSON schema file instead of this
                          price board, see schemas/README.md. Rows are then read as opaque
                          JSON and the schema's paths are the only claim about their shape,
                          so this also works on a collector this repo has never seen.
  --store <dir>           read captures from that store instead of snapshots/ (repo-root
                          relative). The job-board demo: --store fixtures/jobs together
                          with --schema schemas/job-board.json.
${archiveFlagHelp(24).split('\n').map((line) => `  ${line}`).join('\n')}
  --help

Mutation ids (price board):
${wrap(ALL_MUTATIONS.map((m) => m.id).join(' '), 72).map((line) => `  ${line}`).join('\n')}

Job-board ids, which need --schema schemas/job-board.json and --store fixtures/jobs:
${wrap(EXPIRY_MUTATIONS.map((m) => m.id).join(' '), 72).map((line) => `  ${line}`).join('\n')}

Exit codes: 0 quiet · 1 extraction break, heal it · 2 bad input · 3 implausible value, look
first · 4 capture repeats the previous one or its validity windows have lapsed, check what
the URL is serving.
`.trim();

/**
 * Picks the store to read.
 *
 * Real captures win when they exist. Falling back to fixtures rather than failing is what
 * lets a judge run this immediately after cloning, with no API key, and the banner makes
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
    return `${YELLOW}Both fired.${RESET} The platform reported trouble and the rows confirm it, status polling is sufficient here.`;
  }
  if (!drift.fired && status.fired) {
    return `${YELLOW}Status fired, rows look fine.${RESET} A platform-level problem with no visible effect on the extraction yet.`;
  }
  return `${GREEN}Both quiet.${RESET} An ordinary night, and the drift watcher not crying wolf on one is half the claim.`;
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
    ? `${YELLOW}${BOLD}IMPLAUSIBLE${RESET}  ${DIM}(value-implausible, check the number before healing anything)${RESET}`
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
 * The freshness block, printed under the plausibility one.
 *
 * Its own verb again, and for the same reason: "STALE" must not read as "broken". There is no
 * template to heal here. The collector did its job and read the page it was served. What needs
 * looking at is what the URL is serving: a CDN cache, a soft 404, a bot wall answering 200.
 *
 * Prints its evidence when quiet, like the block above, and the two lines that matter are
 * `valueDistance`: how much of the board moved since the previous capture, and `priorCapture`,
 * which says whether there was anything to compare against at all. A rule whose comparison did not
 * run and a rule that ran and found the board alive must not look the same on screen.
 */
function renderFreshness(verdict: Verdict): string {
  return renderVerdictBlock(verdict, {
    fired: `${YELLOW}${BOLD}STALE${RESET}  ${DIM}(data-stale, nothing to heal; check what the URL is serving)${RESET}`,
    quiet: `${GREEN}fresh${RESET}`,
  });
}

function renderExpiry(verdict: Verdict): string {
  return renderVerdictBlock(verdict, {
    fired: `${YELLOW}${BOLD}EXPIRED${RESET}  ${DIM}(data-stale, nothing to heal; the bytes predate their own expiry stamps)${RESET}`,
    quiet: `${GREEN}current${RESET}`,
  });
}

function renderVerdictBlock(
  verdict: Verdict,
  head: { fired: string; quiet: string },
): string {
  const top = verdict.fired ? head.fired : head.quiet;
  const rows = [
    `  ${BOLD}${verdict.watcher}${RESET}  ${DIM}[${verdictClassOf(verdict)}]${RESET}`,
    `  ${'─'.repeat(76)}`,
    `  ${top}`,
  ];

  for (const reason of verdict.reasons) {
    rows.push('');
    for (const line of wrap(reason, 76)) rows.push(`  ${line}`);
  }

  rows.push('');
  const evidence = Object.entries(verdict.evidence)
    .map(([key, value]) => `${key}: ${value ?? '—'}`)
    .join('  ·  ');
  for (const line of wrap(evidence, 76)) rows.push(`  ${DIM}${line}${RESET}`);

  return rows.join('\n');
}

/**
 * What prints where the plausibility block would have gone, when the rows are not price-board rows.
 *
 * Printed rather than omitted, for the same reason that block prints its evidence when it is quiet:
 * a signal that silently did not run is indistinguishable from a signal that found nothing, and
 * "plausible" over rows it never understood would be the worse of the two lies.
 */
function renderPlausibilityUnavailable(schema: DriftSchema<unknown>): string {
  const note =
    `The value rules read price, sku and retailer by name. They are the one part of this ` +
    `detector that is not schema-driven. These rows are declared by the ${schema.name} schema, ` +
    `so there is nothing here for them to compare.`;

  return [
    `  ${BOLD}value-plausibility${RESET}  ${DIM}[did not run]${RESET}`,
    `  ${'─'.repeat(76)}`,
    ...wrap(note, 76).map((line) => `  ${DIM}${line}${RESET}`),
  ].join('\n');
}

/**
 * Peer rows for the plausibility watcher: the newest capture from every *other* collector.
 *
 * Needed because `scraper create` builds a template from one page, so PriceGuard runs one
 * collector per retailer and a real snapshot holds a single retailer's rows, there is nothing
 * inside it to cross-check against. The peers are read-only context: they vote on the median
 * for a SKU and can never themselves be the subject of a finding, so the verdict printed under
 * a collector's name stays a verdict about that collector.
 */
async function peerRowsFor(
  store: SnapshotReader<unknown>,
  collectors: readonly string[],
  self: string,
): Promise<ProductRow[]> {
  const rows: ProductRow[] = [];

  for (const collectorId of collectors) {
    if (collectorId === self) continue;
    const history = sortedByCapturedAt(await store.list(collectorId));
    const latest = history[history.length - 1];
    if (latest === undefined || latest.status !== 'ready') continue;
    // A peer whose rows are not price-board rows is skipped rather than coerced. Peers exist only
    // to vote on the cross-retailer median for a SKU, and a row with no price cannot vote.
    const priced = asProductRows(latest.rows);
    if (priced === null) continue;
    rows.push(...priced);
  }
  return rows;
}

interface Evaluation {
  snapshot: Snapshot<unknown>;
  baseline: Baseline | null;
  /** Which store the nights came from and how many there were. Printed on every run. */
  window: BaselineWindow<unknown>;
  status: Verdict;
  drift: Verdict;
  /** Null when the rows are not price-board rows, so the value rules could not have run. */
  plausibility: Verdict | null;
  /** Schema-driven like `drift`, so it runs on any domain and is never null. */
  freshness: Verdict;
  /** Runs only when the schema declares an expiryField; null means this domain has none. */
  expiry: Verdict | null;
}

async function evaluateLatest(
  store: SnapshotReader<unknown>,
  collectors: readonly string[],
  collectorId: string,
  stagedBreak: string | null,
  schema: DriftSchema<unknown>,
  /** `--archive`: where the baseline nights come from, when it is not this disk. */
  archive: SnapshotReader<unknown> | null,
): Promise<Evaluation | { skipped: string }> {
  const history = sortedByCapturedAt(await store.list(collectorId));
  if (history.length === 0) return { skipped: 'no snapshots stored' };

  const captured = history[history.length - 1]!;

  // The two price-specific parts of this command, the staged breaks, which edit `price`,
  // `listPrice` and `retailer`, and the plausibility watcher, which reads them, are available
  // exactly when the rows really are price-board rows. That is settled by running the store's own
  // row validator over them rather than by trusting the presence of a flag, so a schema file that
  // describes this board keeps the whole demo, and a foreign one loses only the parts that could
  // not have been honest.
  const priceRows = asProductRows(captured.rows);

  // The baseline is built from everything *before* the snapshot under test. Including the
  // snapshot in its own baseline would let a break quietly redefine normal.
  //
  // Which store those nights come from is the only thing `--archive` changes. The capture under
  // test is always tonight's, off this disk, the archive supplies history, not the subject.
  const nights =
    archive === null
      ? windowFromHistory(history, BASELINE_WINDOW)
      : await windowFromArchive(archive, captured, BASELINE_WINDOW);
  const window = nights.nights;
  // The capture immediately before the one under test. The baseline is a summary of the window;
  // this is the last night of it, unsummarised, which is what the freshness rule compares against
  // and what a prior-relative staged break needs in order to stage anything at all.
  const previous = nights.previous;

  // A staged break rewrites the newest capture before any watcher sees it. Every watcher gets
  // the identical mutated snapshot. The comparison stays honest, and the mutation is named on
  // screen so nobody mistakes it for something the site did.
  const priceMutation = stagedBreak === null ? undefined : getMutation(stagedBreak);
  const expiryMutation =
    stagedBreak === null ? undefined : EXPIRY_MUTATIONS.find((m) => m.id === stagedBreak);
  if (priceMutation !== undefined && priceRows === null) {
    return {
      skipped:
        `--break ${priceMutation.id} stages a price-board failure, it edits price, listPrice and ` +
        `retailer: and these rows are described by the ${schema.name} schema instead`,
    };
  }
  // `stale-repeat` stages "tonight's rows are last night's", so on a store holding a single
  // capture there is nothing to repeat. Refusing beats staging something else under that name.
  const previousPriceRows = previous === null ? null : asProductRows(previous.rows);
  if (priceMutation !== undefined && isPriorRelative(priceMutation) && previousPriceRows === null) {
    return {
      skipped:
        `--break ${priceMutation.id} stages a capture that repeats the one before it, and there ` +
        'is no usable capture before this one to repeat',
    };
  }
  let staged: Snapshot<unknown> | null = null;
  if (expiryMutation !== undefined) {
    staged = applyMutation(
      captured,
      expiryMutation as unknown as Parameters<typeof applyMutation>[1],
      DEFAULT_SEED,
      previous,
    ) as unknown as Snapshot<unknown>;
  } else if (priceMutation !== undefined && priceRows !== null) {
    staged = applyMutation(
      { ...captured, rows: priceRows },
      priceMutation,
      DEFAULT_SEED,
      previous === null || previousPriceRows === null
        ? null
        : { ...previous, rows: previousPriceRows },
    );
  }

  const latest: Snapshot<unknown> = staged ?? captured;
  // The plausibility watcher must see the *mutated* rows when a break is staged, or the two
  // columns above it would be judging a different snapshot from the block below them.
  const valueRows: ProductRow[] | null = staged?.rows != null ? (staged.rows as ProductRow[]) : priceRows;

  let baseline: Baseline | null = null;
  if (window.length > 0) {
    try {
      baseline = computeBaseline(window, undefined, schema);
    } catch (error) {
      return { skipped: `baseline unavailable, ${(error as Error).message}` };
    }
  }

  // All three of these are schema-driven, so all three run whatever domain the rows describe. The
  // freshness watcher takes the previous capture through its factory, the same seam the
  // plausibility watcher takes its peer rows through, which is why `evaluate` is still a pure
  // function of `(snapshot, baseline)` for every one of them.
  const watchers: Watcher<unknown>[] = [
    statusWatcher,
    createDriftWatcher(undefined, schema),
    createStalenessWatcher<unknown>({ prior: previous, schema }),
  ];
  const [status, drift, freshness] = watchers.map((w) => w.evaluate(latest, baseline)) as [
    Verdict,
    Verdict,
    Verdict,
  ];

  const expiry =
    schema.expiryField === undefined
      ? null
      : createExpiryWatcher({ schema }).evaluate(latest, baseline);

  if (valueRows === null || valueRows === undefined) {
    return { snapshot: latest, baseline, window: nights, status, drift, plausibility: null, freshness, expiry };
  }

  const peerRows = await peerRowsFor(store, collectors, collectorId);
  const plausibility = createPlausibilityWatcher({ peerRows }).evaluate(
    { ...latest, rows: valueRows },
    baseline,
  );
  return { snapshot: latest, baseline, window: nights, status, drift, plausibility, freshness, expiry };
}

/**
 * `--break <mutation-id>`, for staging a failure live in the demo.
 *
 * The guard below exists because `npm run watch:once --break rows-halved` **silently does
 * nothing**: npm swallows an unrecognised `--flag` as config and never forwards it, so the
 * command runs with no staged break and both columns go quiet. That is the worst possible
 * failure for this particular command. It looks like a working demo of nothing, and it was
 * found by rehearsing the video rather than by any test.
 *
 * npm exposes what it swallowed as `npm_config_break`, so we can catch it exactly and say
 * what to type instead.
 */
function stagedBreakFromArgv(): string | null {
  const swallowedByNpm = process.env['npm_config_break'];
  if (swallowedByNpm !== undefined && !process.argv.includes('--break')) {
    // npm reports a bare `--break rows-halved` as `break=true` and drops the value on the
    // floor, so the id is genuinely unrecoverable here. Say so rather than echoing "true".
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

  const catalogue = [...ALL_MUTATIONS, ...EXPIRY_MUTATIONS];
  const id = process.argv[index + 1];
  if (id === undefined || !catalogue.some((m) => m.id === id)) {
    console.error(`\n  --break needs one of: ${catalogue.map((m) => m.id).join(', ')}\n`);
    process.exit(2);
  }
  return id;
}

/**
 * `--store <dir>`, for pointing the run at a store that is not snapshots/.
 *
 * The job-board collectors write under fixtures/jobs, and a domain whose rows are read through
 * a schema file has no reason to pretend they live beside the price board's.
 */
function storeFromArgv(): string | null {
  const swallowedByNpm = process.env['npm_config_store'];
  if (swallowedByNpm !== undefined && !process.argv.includes('--store')) {
    const suggestion = swallowedByNpm === 'true' ? '<dir>' : swallowedByNpm;
    console.error(
      `\n  npm swallowed --store. It needs its own separator:\n\n` +
        `      npm run watch:once -- --store ${suggestion}\n\n` +
        `  Without it this reads the price board's store while looking like it read yours.\n`,
    );
    process.exit(2);
  }

  const index = process.argv.indexOf('--store');
  if (index === -1) return null;

  const dir = process.argv[index + 1];
  if (dir === undefined || dir.startsWith('--')) {
    console.error(`\n  --store needs a directory, e.g. fixtures/jobs.\n`);
    process.exit(2);
  }
  return dir;
}

/**
 * `--schema <file>`, for pointing this command at a collector that is not this board.
 *
 * Guarded against the same npm trap as `--break`, because it fails in the same silent way:
 * `npm run watch:once --schema mine.json` is swallowed as npm config and never forwarded, and the
 * command would then measure the built-in price board while appearing to have read the file. Every
 * number on screen would be about the wrong domain.
 */
function schemaPathFromArgv(): string | null {
  const swallowedByNpm = process.env['npm_config_schema'];
  if (swallowedByNpm !== undefined && !process.argv.includes('--schema')) {
    const suggestion = swallowedByNpm === 'true' ? '<file>' : swallowedByNpm;
    console.error(
      `\n  npm swallowed --schema. It needs its own separator:\n\n` +
        `      npm run watch:once -- --schema ${suggestion}\n\n` +
        `  Without it this measures the built-in price board while looking like it\n` +
        `  read your file, so every number on screen is about the wrong domain.\n`,
    );
    process.exit(2);
  }

  const index = process.argv.indexOf('--schema');
  if (index === -1) return null;

  const file = process.argv[index + 1];
  if (file === undefined || file.startsWith('--')) {
    console.error(
      `\n  --schema needs a path to a schema file, e.g. schemas/price-board.json.\n` +
        `  The format is documented in schemas/README.md.\n`,
    );
    process.exit(2);
  }
  return file;
}

/**
 * `--archive`, for computing the baseline over history the platform has already deleted.
 *
 * `BASELINE_WINDOW` is 7 nights, Bright Data deletes batch results after 16 days and judging runs
 * into September, so the nights that make "normal" mean anything are nights only the archive still
 * holds. The flag exists for that one sentence.
 *
 * Guarded against the npm trap like `--break` and `--schema`, and it matters more here than for
 * either of them: a swallowed `--archive` runs the seven nights on this disk while the operator
 * believes they are looking at ninety. Every number would be about a shorter history than the one
 * they asked for, which is precisely the quiet wrongness this detector exists to refuse.
 */
function archiveFromArgv(): boolean {
  const swallowedByNpm = process.env['npm_config_archive'];
  if (swallowedByNpm !== undefined && !process.argv.includes('--archive')) {
    console.error(
      `\n  npm swallowed --archive. It needs its own separator:\n\n` +
        `      npm run watch:once -- --archive\n\n` +
        `  Without it the baseline comes from this disk while looking like it came from the\n` +
        `  archive, so every number below would be about a shorter history than you asked for.\n`,
    );
    process.exit(2);
  }
  return process.argv.includes('--archive');
}

/**
 * The reader the baseline is computed over: this disk, or the archive when `--archive` says so.
 *
 * The import of `src/archive/` happens inside `openArchiveReader` and nowhere else, which is what
 * keeps the driver optional for every other run of this command. There is no third outcome, no
 * usable archive is a refusal with a sentence, never a silent fall back to the seven nights on
 * disk, because a baseline that quietly answers a different question is the failure this whole
 * command is built to catch.
 */
async function openArchive(
  root: string,
  wanted: boolean,
  opaqueRows: boolean,
): Promise<{ reader: SnapshotReader<unknown>; close: () => Promise<void> } | null> {
  if (!wanted) return null;

  try {
    const handle = await openArchiveReader<unknown>({
      root,
      // With `--schema` the archived rows are read as opaque JSON, exactly as the disk store reads
      // them: an archive validated as price-board rows would refuse a foreign collector's captures.
      ...(opaqueRows ? { parseRow: validateOpaqueRow } : {}),
    });
    return { reader: handle.reader, close: handle.close };
  } catch (error) {
    if (error instanceof ArchiveNotUsableError) {
      console.error(`\n  ${error.message}\n`);
      process.exit(2);
    }
    throw error;
  }
}

/**
 * The domain to measure: a schema file if one was named, otherwise the built-in price board.
 *
 * Nothing about the default path changes when no file is given. It is the same object the watcher
 * has always imported, so a run with no `--schema` cannot differ from a run before this flag
 * existed.
 */
async function resolveSchema(schemaPath: string | null): Promise<DriftSchema<unknown>> {
  if (schemaPath === null) return PRICE_BOARD_SCHEMA as DriftSchema<unknown>;

  try {
    return await loadDriftSchemaFile(schemaPath);
  } catch (error) {
    if (!(error instanceof SchemaFileError)) throw error;
    // The whole point of the loader's messages: a sentence naming the key and what was wrong, with
    // no stack trace between the operator and it.
    console.error(`\n  ${error.message}\n`);
    process.exit(2);
  }
}

/** Says which domain the numbers below are about, and which fields are exempt from measurement. */
function schemaBanner(schema: DriftSchema<unknown>, schemaPath: string): string {
  const exempt =
    schema.optionalFields.length === 0
      ? ''
      : ` · absent-as-information, not measured: ${schema.optionalFields.join(', ')}`;

  return (
    `\n${DIM}  schema ${BOLD}${schema.name}${RESET}${DIM} from ${schemaPath}, grouping by ` +
    `${schema.groupLabel} over ${schema.groups.length} groups · measuring ` +
    `${measuredFields(schema).join(', ')}${exempt}${RESET}`
  );
}

async function main(): Promise<void> {
  if (process.argv.includes('--help')) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }

  const root = repoRoot();
  const storeDir = storeFromArgv();
  const { dir, synthetic } =
    storeDir === null ? chooseStore(root) : { dir: join(root, storeDir), synthetic: false };
  const collectors = collectorsIn(dir);
  const stagedBreak = stagedBreakFromArgv();
  const schemaPath = schemaPathFromArgv();
  const schema = await resolveSchema(schemaPath);
  const wantArchive = archiveFromArgv();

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
    console.log(`\n${YELLOW}  staged break: ${BOLD}${staged.id}${RESET}${YELLOW}, ${staged.description}${RESET}`);
    console.log(`${DIM}  Applied to the newest capture before either watcher reads it. Both see the same rows.${RESET}`);
  }

  if (schemaPath !== null) console.log(schemaBanner(schema, schemaPath));

  // Opened before the loop and closed after it: the driver holds a socket pool, and the process
  // does not exit while it is up.
  const archive = await openArchive(root, wantArchive, schemaPath !== null);
  if (archive !== null) {
    console.log(
      `\n${DIM}  baseline source ${BOLD}the MongoDB archive${RESET}${DIM}. The nights below are read ` +
        `from it, not from ${dir}/.\n  The capture under test is still tonight's, off this disk.${RESET}`,
    );
  }

  // Without `--schema` every row is validated as a `ProductRow`, exactly as it always has been.
  // With one, a row only has to be a JSON object and the schema's paths are the sole claim about
  // its shape, which is what lets this read a store written by a collector we have never seen.
  const store =
    schemaPath === null
      ? new SnapshotStore<unknown>(dir)
      : new SnapshotStore<unknown>(dir, validateOpaqueRow);
  let anyBreak = false;
  let anyImplausible = false;
  let anyStale = false;

  for (const collectorId of collectors) {
    const result = await evaluateLatest(
      store,
      collectors,
      collectorId,
      stagedBreak,
      schema,
      archive?.reader ?? null,
    );

    console.log(`\n${BOLD}  ${collectorId}${RESET}`);
    if ('skipped' in result) {
      console.log(`  ${DIM}${result.skipped}${RESET}`);
      continue;
    }

    const { snapshot, baseline, window, status, drift, plausibility, freshness, expiry } = result;
    const rows = snapshot.rows.length;
    console.log(
      `  ${DIM}snapshot ${snapshot.snapshotId} · captured ${snapshot.capturedAt} · status ${snapshot.status} · ${rows} rows` +
        `${baseline === null ? ' · no baseline yet' : ''}${RESET}`,
    );
    // Printed on every run, with or without --archive. "Normal" is only as meaningful as the
    // history behind it, and a reader who cannot see how many nights that was, or which store
    // they came from. Cannot tell a 90-night baseline from a 2-night one.
    console.log(`  ${DIM}baseline ${describeBaselineWindow(window)}${RESET}\n`);

    console.log(renderSideBySide(status, drift));
    console.log(`\n  ${summarise(status, drift)}`);
    console.log('');
    console.log(
      plausibility === null ? renderPlausibilityUnavailable(schema) : renderPlausibility(plausibility),
    );
    console.log('');
    console.log(renderFreshness(freshness));
    if (expiry !== null) {
      console.log('');
      console.log(renderExpiry(expiry));
    }

    // `row-drift` is a strict superset of `status-polling`, so it alone decides this.
    if (drift.fired) anyBreak = true;
    if (plausibility?.fired === true) anyImplausible = true;
    if (freshness.fired) anyStale = true;
    // Same class as the freshness verdict: what needs looking at is what the URL is serving.
    if (expiry?.fired === true) anyStale = true;
  }

  console.log('');
  await archive?.close();
  // Non-zero when something was detected, so `npm run watch:once || notify` is the whole cron
  // line. Nothing needs to parse the output above.
  //
  // Three codes, because the three verdict classes want three responses: 1 says the extraction
  // broke and a heal is the next step, 3 says the extraction ran and produced a number that cannot
  // be true, which a human looks at before anything is healed, and 4 says the capture repeats the
  // previous one and somebody should look at what the URL is serving.
  //
  // The precedence is by how specific the finding is, because a cron line only gets one code. A
  // break outranks everything. There is nothing to trust in the values of a broken run. An
  // implausible value outranks a repeat, and that ordering is worth stating: the two co-fire
  // routinely, because a defect nobody healed yesterday returns the same impossible numbers today
  // and "nothing moved" is exactly what that looks like from here. Of the two, the impossible
  // number names the defect and the repeat only says the board stood still, so the sharper call
  // wins. Both are printed in full above either way; only the exit code has to choose.
  process.exit(anyBreak ? 1 : anyImplausible ? 3 : anyStale ? 4 : 0);
}

void main();
