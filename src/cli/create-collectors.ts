/**
 * `npm run collectors:create`, generate Scraper Studio collectors.
 *
 * This is the first command in the project that spends money, so it does nothing by default:
 * without `--go` it prints exactly what it would run and what that costs, and exits. The
 * shape is deliberate. Generation takes five to fifteen minutes per collector and a mistake
 * in the description is only visible once it has already been paid for.
 *
 * `--domain job-board` switches from the three laptop retailers to the three global job
 * boards (`seeds/dice.txt`, `seeds/builtin.txt`, `seeds/wellfound.txt`). The default domain
 * behaves exactly as it always did. Job collector ids land in a dedicated `jobCollectors`
 * key in `collectors.json`, never inside `collectors`: every retail CLI (`run.ts`,
 * `import.ts`, `heal.ts`) iterates that map and treats its keys as retailers, so a job id
 * there would silently add 54 page loads to the next nightly capture.
 *
 * The collector id is appended to `docs/notes/collectors.md` the moment each envelope lands,
 * before the process does anything else. Losing an id is not recoverable by re-running,
 * a re-run generates a *new* collector and bills for it, and the old one goes on existing
 * with no way to delete it programmatically.
 */

import { execFile } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { hasApiKey, MissingConfigError } from '../config/index.js';
import { RETAILER_SEEDS, CLI_PACKAGE, CREATE_TIMEOUT_SECONDS, MAX_CONCURRENT_GENERATIONS, collectorIdFrom, ledgerRow, planCreations } from '../collectors/create.js';
import type { CreationPlan } from '../collectors/create.js';
import { repoRoot } from './paths.js';

const run = promisify(execFile);
const LEDGER = 'docs/notes/collectors.md';
const COLLECTORS_FILE = 'collectors.json';

export type Domain = 'price-board' | 'job-board';

const DOMAINS: readonly Domain[] = ['price-board', 'job-board'];

const USAGE = `
Usage: npm run collectors:create -- [options]

  --domain <name>   price-board (default, the three Indian laptop retailers) or
                    job-board (Dice, Built In, Wellfound).
  --go      generate the collectors for real. Without it this prints the exact commands
            and what they would cost, and spends nothing.
  --help

Exit codes: 0 ok · 1 nothing to create, or problems outstanding · 2 no API key configured.
`.trim();

/** Reads the committed seed files. Absent files are reported, not silently skipped. */
function readSeeds(root: string): Array<{ retailer: (typeof RETAILER_SEEDS)[number]['retailer']; urls: string[] }> {
  return RETAILER_SEEDS.map(({ retailer, path }) => ({
    retailer,
    urls: readSeedUrls(root, path),
  }));
}

/** One URL per line; blank lines and `#` comments are ignored, same rule as `run.ts` counts by. */
function readSeedUrls(root: string, seedFile: string): string[] {
  const absolute = join(root, seedFile);
  if (!existsSync(absolute)) return [];

  return readFileSync(absolute, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
}

// ===========================================================================================
// The job-board domain
//
// Self-contained here rather than folded into src/collectors/create.ts, whose plans, names
// and descriptions are the retail board's contract. The two domains share the invocation
// shape (one PDP collector per source, template generated from the first seed URL) and
// nothing else.
// ===========================================================================================

/** The three boards of the second vertical, and the committed seed file each one runs against. */
export const JOB_BOARD_SEEDS = (
  [
    ['dice', 'seeds/dice.txt'],
    ['builtin', 'seeds/builtin.txt'],
    ['wellfound', 'seeds/wellfound.txt'],
  ] as const
).map(([board, path]) => ({ board, path }));

/** Names the job collectors get, so a heal months later can be matched to a board by eye. */
export const JOB_COLLECTOR_NAMES: Record<JobBoardKey, string> = {
  dice: 'jobs-dice-pdp',
  builtin: 'jobs-builtin-pdp',
  wellfound: 'jobs-wellfound-pdp',
};

type JobBoardKey = (typeof JOB_BOARD_SEEDS)[number]['board'];

/**
 * The part every board shares.
 *
 * Load-bearing clauses, same argument as their retail counterparts: "Return null" because the
 * detector reads null rates and a plausible zero blinds it, and "never normalised" on the
 * salary fields because normalisation is exactly where the retail collector's 100x bug lived.
 */
const JOBS_SHARED =
  'Extract one row from this job posting page. ' +
  'Fields: title; company; location; employment_type; posted_at; valid_through; ' +
  'salary_min; salary_max; salary_unit (verbatim, never normalised). ' +
  'Prefer the JSON-LD JobPosting block. ' +
  'Return null, never a placeholder or 0.';

/**
 * Per-board additions, each earned by something measured on the live site in
 * `docs/notes/vertical-two-recognisable.md`. Every one is a green job with wrong or empty
 * cells, which is the thing this project exists to catch, so the clause lives beside the
 * generation command rather than in a note nobody re-reads at generation time:
 *
 * - **Dice** publishes `baseSalary.value` with **no `unitText`**, and the same JSON path
 *   carries annual figures (181000) and hourly ones (30), an 8080x spread across 24 sampled
 *   pages. It also puts prose ("Depends on Experience") in the numeric slot, and serves dead
 *   postings at HTTP 200 with a `<title>Job Not Found` and no JobPosting block at all.
 * - **Built In** HTML-escapes its LD+JSON script tag (`application/ld&#x2B;json`), so an
 *   exact-string match finds nothing on a healthy page. Its own unit bug is live: one real
 *   posting publishes $140000 **HOUR**.
 * - **Wellfound** sits behind Cloudflare and answers a bare client with 403 before any
 *   extraction happens. `validThrough` is structurally absent (0 / 24 sampled); closed and
 *   expired postings return 404 and 410, both clean.
 */
export const JOB_COLLECTOR_DESCRIPTIONS: Record<JobBoardKey, string> = {
  dice:
    `${JOBS_SHARED} Dice has no unitText: 181000 annual and 30 hourly share one salary path; ` +
    'copy verbatim. A prose salary such as "Depends on Experience" is null, not 0. ' +
    'Removed postings serve HTTP 200 titled Job Not Found, no JobPosting block: nulls.',
  builtin:
    `${JOBS_SHARED} The JSON-LD tag is HTML-escaped here (application/ld&#x2B;json); match ` +
    'tolerantly. unitText is sometimes the sites own bug ($140000 HOUR exists): copy verbatim. ' +
    'A removed posting returns HTTP 404.',
  wellfound:
    `${JOBS_SHARED} Send a browser User-Agent or Cloudflare answers 403. valid_through is ` +
    'absent on every posting, always null. A closed posting returns 404, an expired one 410; ' +
    'both mean no row.',
};

/** Fields a job collector must extract, snake_cased as the descriptions name them. */
const JOB_DESCRIPTION_FIELDS = [
  'title',
  'company',
  'location',
  'employment_type',
  'posted_at',
  'valid_through',
  'salary_min',
  'salary_max',
  'salary_unit',
] as const;

/** Same refusal rules as the retail validator, over the job field vocabulary. */
export function jobDescriptionProblems(description: string): string[] {
  const problems: string[] = [];
  if (description.length > 500) {
    problems.push(`${description.length} chars, over the 500 cap by ${description.length - 500}`);
  }
  if (!description.includes('null')) {
    problems.push('never says what to do with a missing field. The detector reads null rates and needs real nulls');
  }
  for (const field of JOB_DESCRIPTION_FIELDS) {
    if (!description.includes(field)) problems.push(`does not name the ${field} field`);
  }
  return problems;
}

export interface JobCreationPlan extends Omit<CreationPlan, 'retailer'> {
  board: JobBoardKey;
}

/**
 * Builds the three job invocations, mirroring `planCreations`.
 *
 * The representative URL is the first URL in the seed file. Each curated head leads with a
 * posting that carries every field (salary range included), because a template generated from
 * a remote, salary-less oddity generalises badly across the other seventeen.
 */
export function planJobCreations(
  seeds: ReadonlyArray<{ board: JobBoardKey; urls: readonly string[] }>,
  timestamp: string,
): { plans: JobCreationPlan[]; minimumPageLoads: number; problems: string[] } {
  const problems: string[] = [];
  const plans: JobCreationPlan[] = [];

  for (const seed of seeds) {
    const representativeUrl = seed.urls[0];
    if (representativeUrl === undefined) {
      problems.push(`${seed.board}: seed file is empty, nothing to generate a template from`);
      continue;
    }

    const description = JOB_COLLECTOR_DESCRIPTIONS[seed.board];
    for (const problem of jobDescriptionProblems(description)) {
      problems.push(`${seed.board} description: ${problem}`);
    }

    const name = JOB_COLLECTOR_NAMES[seed.board];
    const envelopePath = `docs/runs/create-job-${seed.board}-${timestamp}.json`;

    plans.push({
      board: seed.board,
      representativeUrl,
      name,
      description,
      envelopePath,
      argv: [
        '-p', CLI_PACKAGE, 'bdata', 'scraper', 'create',
        representativeUrl,
        description,
        '--name', name,
        '--timeout', String(CREATE_TIMEOUT_SECONDS),
        '--pretty',
        '-o', envelopePath,
      ],
    });
  }

  if (plans.length > MAX_CONCURRENT_GENERATIONS) {
    problems.push(
      `${plans.length} generations at once exceeds the AI-Flow cap of ${MAX_CONCURRENT_GENERATIONS}; the extras will 429 and back off`,
    );
  }

  return { plans, minimumPageLoads: plans.length, problems };
}

/** The committed identity file, extended with one job board. Pure: the input is not mutated. */
export function withJobCollector(
  doc: Record<string, unknown>,
  board: JobBoardKey,
  record: {
    collectorId: string;
    name: string;
    viewUrl: string | null;
    createdAt: string;
    scraperType: string;
    seedFile: string;
  },
): Record<string, unknown> {
  const existing =
    typeof doc['jobCollectors'] === 'object' && doc['jobCollectors'] !== null
      ? (doc['jobCollectors'] as Record<string, unknown>)
      : {};
  return {
    ...doc,
    jobCollectors: {
      ...existing,
      [board]: {
        collectorId: record.collectorId,
        name: record.name,
        ...(record.viewUrl === null ? {} : { viewUrl: record.viewUrl }),
        createdAt: record.createdAt,
        scraperType: record.scraperType,
        seedFile: record.seedFile,
      },
    },
  };
}

function describe(plan: CreationPlan | JobCreationPlan): string {
  const quoted = plan.argv.map((a) => (/[\s"']/.test(a) ? JSON.stringify(a) : a)).join(' ');
  return `  npx ${quoted}`;
}

async function generate(root: string, plan: CreationPlan | JobCreationPlan): Promise<void> {
  mkdirSync(join(root, dirname(plan.envelopePath)), { recursive: true });
  console.log(`  [${labelOf(plan)}] generating, 5 to 15 minutes, do not interrupt`);

  try {
    await run('npx', plan.argv, { cwd: root, maxBuffer: 32 * 1024 * 1024 });
  } catch (error) {
    // v0.3 writes the envelope on every termination path, so a non-zero exit can still have
    // left a usable collector id on disk. Read it before deciding this failed.
    console.error(`  [${labelOf(plan)}] the CLI exited non-zero: ${(error as Error).message.split('\n')[0]}`);
  }

  recordFromEnvelope(root, plan);
}

function labelOf(plan: CreationPlan | JobCreationPlan): string {
  return 'board' in plan ? plan.board : plan.retailer;
}

/** Reads the envelope and writes the id into the ledger, or says loudly that there isn't one. */
function recordFromEnvelope(root: string, plan: CreationPlan | JobCreationPlan): void {
  const absolute = join(root, plan.envelopePath);
  if (!existsSync(absolute)) {
    console.error(`  [${labelOf(plan)}] NO ENVELOPE at ${plan.envelopePath}. Check the dashboard by hand before re-running, a re-run bills again`);
    return;
  }

  const envelope = JSON.parse(readFileSync(absolute, 'utf8')) as Record<string, unknown>;
  const found = collectorIdFrom(envelope);

  if ('error' in found) {
    console.error(`  [${labelOf(plan)}] ${found.error}, envelope kept at ${plan.envelopePath}`);
    return;
  }

  const status = typeof envelope['status'] === 'string' ? envelope['status'] : 'unknown';
  const viewUrl = typeof envelope['view_url'] === 'string' ? envelope['view_url'] : null;

  if ('board' in plan) {
    recordJobFromEnvelope(root, plan, found.id, status, viewUrl);
    return;
  }

  const row = ledgerRow(plan, found.id, new Date().toISOString().slice(0, 10), status, viewUrl);
  appendFileSync(join(root, LEDGER), `${row}\n`);
  console.log(`  [${plan.retailer}] ${found.id}  (${status}), written to ${LEDGER}`);
}

/**
 * Records a successfully created job collector in both places the working agreement names.
 *
 * `collectors.json` gains the id under `jobCollectors`, never `collectors` (see the module
 * comment for why), and only ever as a whole-file rewrite that leaves the existing entries
 * byte-equivalent in data. A failed or envelope-less creation touches nothing.
 */
function recordJobFromEnvelope(
  root: string,
  plan: JobCreationPlan,
  collectorId: string,
  status: string,
  viewUrl: string | null,
): void {
  // `ledgerRow` types its first argument as the retail plan; the job plan carries the same
  // columns with the board key standing in the retailer column of the ledger table.
  const row = ledgerRow({ ...plan, retailer: plan.board } as unknown as CreationPlan, collectorId, new Date().toISOString().slice(0, 10), status, viewUrl);
  appendFileSync(join(root, LEDGER), `${row}\n`);

  const filePath = join(root, COLLECTORS_FILE);
  let updated: Record<string, unknown> | null = null;
  if (existsSync(filePath)) {
    const doc = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>;
    updated = withJobCollector(doc, plan.board, {
      collectorId,
      name: plan.name,
      viewUrl,
      createdAt: new Date().toISOString(),
      scraperType: 'PDP',
      seedFile: JOB_BOARD_SEEDS.find((s) => s.board === plan.board)?.path ?? `seeds/${plan.board}.txt`,
    });
    writeFileSync(filePath, `${JSON.stringify(updated, null, 2)}\n`);
  }
  console.log(
    `  [${plan.board}] ${collectorId}  (${status}), written to ${LEDGER}` +
      (updated === null ? '' : ` and ${COLLECTORS_FILE}`),
  );
}

/** Reads `--domain` from argv. Default and unknown-value handling are the whole policy. */
export function parseDomain(argv: readonly string[]): Domain {
  const index = argv.indexOf('--domain');
  const value = index === -1 ? undefined : argv[index + 1];
  if (value === undefined) return 'price-board';
  if (!(DOMAINS as readonly string[]).includes(value)) {
    throw new Error(`unknown --domain "${value}". Known: ${DOMAINS.join(', ')}`);
  }
  return value as Domain;
}

async function main(): Promise<void> {
  if (process.argv.includes('--help')) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }

  let domain: Domain;
  try {
    domain = parseDomain(process.argv.slice(2));
  } catch (error) {
    console.error(`\n  ${(error as Error).message}\n`);
    process.exit(2);
  }

  const root = repoRoot();
  const go = process.argv.includes('--go');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');

  const planned =
    domain === 'job-board'
      ? planJobCreations(
          JOB_BOARD_SEEDS.map(({ board, path }) => ({ board, urls: readSeedUrls(root, path) })),
          stamp,
        )
      : planCreations(readSeeds(root), stamp);

  const { plans, minimumPageLoads, problems } = planned;
  const noun = domain === 'job-board' ? 'job collectors' : 'collectors';

  for (const problem of problems) console.error(`  problem  ${problem}`);
  if (plans.length === 0) {
    console.error(`\nnothing to create${domain === 'job-board' ? '. Commit the seeds/ files first' : '. Run `npm run seeds` first'}.\n`);
    process.exit(1);
  }

  console.log(`\n${plans.length} ${noun} to generate:\n`);
  for (const plan of plans) console.log(describe(plan) + '\n');
  console.log(`  cost: at least ${minimumPageLoads} page loads, one per generation (the AI may load a page more than once).`);
  if (domain === 'job-board') {
    console.log('  each collector id lands in the ledger and collectors.json (jobCollectors key) as soon as its envelope does.');
  } else {
    console.log(`  each collector id lands in ${LEDGER} as soon as its envelope does.`);
  }

  if (!go) {
    console.log('  dry run. Re-run with --go to spend it.\n');
    return;
  }
  // Same precondition as `npm run capture`: `bdata` authenticates from an ambient CLI login,
  // so an unset key does not mean an unbilled run. Generation is the most expensive call here.
  if (!hasApiKey(root)) {
    console.error(`\n  refusing to spend: ${new MissingConfigError('BRIGHTDATA_API_KEY').message}\n`);
    process.exit(2);
  }
  if (problems.length > 0) {
    console.error('  refusing to spend with problems outstanding. Fix them or pass nothing at all.\n');
    process.exit(1);
  }

  // All three at once: the AI-Flow cap is exactly three concurrent generations, and they take
  // 5-15 minutes each. Serially this is three quarters of an hour of waiting.
  await Promise.all(plans.map((plan) => generate(root, plan)));
  console.log('\n  done. Check the ledger, then run `npm run budget` to see what it cost.\n');
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  void main();
}
