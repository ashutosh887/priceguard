/**
 * `npm run collectors:create` — generate the three Scraper Studio collectors.
 *
 * This is the first command in the project that spends money, so it does nothing by default:
 * without `--go` it prints exactly what it would run and what that costs, and exits. The
 * shape is deliberate. Generation takes five to fifteen minutes per collector and a mistake
 * in the description is only visible once it has already been paid for.
 *
 * The collector id is appended to `docs/notes/collectors.md` the moment each envelope lands,
 * before the process does anything else. Losing an id is not recoverable by re-running —
 * a re-run generates a *new* collector and bills for it, and the old one goes on existing
 * with no way to delete it programmatically.
 */

import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

import { hasApiKey, MissingConfigError } from '../config/index.js';
import { RETAILER_SEEDS, collectorIdFrom, ledgerRow, planCreations } from '../collectors/create.js';
import type { CreationPlan } from '../collectors/create.js';
import { repoRoot } from './paths.js';

const run = promisify(execFile);
const LEDGER = 'docs/notes/collectors.md';

const USAGE = `
Usage: npm run collectors:create -- [options]

  --go      generate the collectors for real. Without it this prints the exact commands
            and what they would cost, and spends nothing.
  --help

Exit codes: 0 ok · 1 nothing to create, or problems outstanding · 2 no API key configured.
`.trim();

/** Reads the committed seed files. Absent files are reported, not silently skipped. */
function readSeeds(root: string): Array<{ retailer: (typeof RETAILER_SEEDS)[number]['retailer']; urls: string[] }> {
  return RETAILER_SEEDS.map(({ retailer, path }) => {
    const absolute = join(root, path);
    if (!existsSync(absolute)) return { retailer, urls: [] };

    const urls = readFileSync(absolute, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));

    return { retailer, urls };
  });
}

function describe(plan: CreationPlan): string {
  const quoted = plan.argv.map((a) => (/[\s"']/.test(a) ? JSON.stringify(a) : a)).join(' ');
  return `  npx ${quoted}`;
}

async function generate(root: string, plan: CreationPlan): Promise<void> {
  mkdirSync(join(root, dirname(plan.envelopePath)), { recursive: true });
  console.log(`  [${plan.retailer}] generating — 5 to 15 minutes, do not interrupt`);

  try {
    await run('npx', plan.argv, { cwd: root, maxBuffer: 32 * 1024 * 1024 });
  } catch (error) {
    // v0.3 writes the envelope on every termination path, so a non-zero exit can still have
    // left a usable collector id on disk. Read it before deciding this failed.
    console.error(`  [${plan.retailer}] the CLI exited non-zero: ${(error as Error).message.split('\n')[0]}`);
  }

  recordFromEnvelope(root, plan);
}

/** Reads the envelope and writes the id into the ledger, or says loudly that there isn't one. */
function recordFromEnvelope(root: string, plan: CreationPlan): void {
  const absolute = join(root, plan.envelopePath);
  if (!existsSync(absolute)) {
    console.error(`  [${plan.retailer}] NO ENVELOPE at ${plan.envelopePath} — check the dashboard by hand before re-running, a re-run bills again`);
    return;
  }

  const envelope = JSON.parse(readFileSync(absolute, 'utf8')) as Record<string, unknown>;
  const found = collectorIdFrom(envelope);

  if ('error' in found) {
    console.error(`  [${plan.retailer}] ${found.error} — envelope kept at ${plan.envelopePath}`);
    return;
  }

  const status = typeof envelope['status'] === 'string' ? envelope['status'] : 'unknown';
  const viewUrl = typeof envelope['view_url'] === 'string' ? envelope['view_url'] : null;
  const row = ledgerRow(plan, found.id, new Date().toISOString().slice(0, 10), status, viewUrl);
  appendFileSync(join(root, LEDGER), `${row}\n`);
  console.log(`  [${plan.retailer}] ${found.id}  (${status}) — written to ${LEDGER}`);
}

async function main(): Promise<void> {
  if (process.argv.includes('--help')) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }

  const root = repoRoot();
  const go = process.argv.includes('--go');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const { plans, minimumPageLoads, problems } = planCreations(readSeeds(root), stamp);

  for (const problem of problems) console.error(`  problem  ${problem}`);
  if (plans.length === 0) {
    console.error('\nnothing to create. Run `npm run seeds` first.\n');
    process.exit(1);
  }

  console.log(`\n${plans.length} collectors to generate:\n`);
  for (const plan of plans) console.log(describe(plan) + '\n');
  console.log(`  cost: at least ${minimumPageLoads} page loads, one per generation (the AI may load a page more than once).`);
  console.log(`  each collector id lands in ${LEDGER} as soon as its envelope does.\n`);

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

void main();
