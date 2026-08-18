/**
 * Creating the three collectors, and refusing to lose their ids.
 *
 * The Collector ID is the one artifact that cannot be regenerated: it survives a heal, which
 * is the whole thesis of the event, and it is what a judge matches the README against. The
 * working agreement says to write it down the moment `create` returns. This module does that
 * instead of trusting anyone to — the id is appended to the ledger before the process is
 * allowed to move on to the next retailer.
 *
 * Nothing here runs a command by itself. `planCreations` produces the invocations and the
 * cost; the caller decides whether to spend it.
 */

import type { Retailer } from '../core/types.js';
import { seedPathFor } from '../seeds/index.js';
import { COLLECTOR_DESCRIPTIONS, COLLECTOR_NAMES, descriptionProblems } from './descriptions.js';

/** The three retailers and the committed seed file each collector runs against. */
export const RETAILER_SEEDS = (['croma', 'reliance_digital', 'vijay_sales'] as const).map((retailer) => ({
  retailer,
  path: seedPathFor(retailer),
}));

/** The pinned CLI. v0.3 changed the create envelope, so the version is part of the contract. */
export const CLI_PACKAGE = '@brightdata/cli@0.3.5';

/**
 * Generation runs 5–15 minutes and the default polling timeout is 600s.
 *
 * 1500s is deliberately past the worst documented case. A timeout here does not refund the
 * generation — it just means we stop watching one we already paid for.
 */
export const CREATE_TIMEOUT_SECONDS = 1500;

export interface CreationPlan {
  retailer: Retailer;
  /** The page the template is generated from — the first URL in that retailer's seed file. */
  representativeUrl: string;
  name: string;
  description: string;
  /** Where the envelope lands, per the working agreements. */
  envelopePath: string;
  /** Full argv for `npx`, ready to execute or to paste. */
  argv: string[];
}

export interface CreationPlanSet {
  plans: CreationPlan[];
  /**
   * Page loads the three generations will bill.
   *
   * One per generation is the floor, not a guarantee: the AI agent may load the page more
   * than once while it works out the extraction. Treated as a floor and reported as such,
   * because a cost estimate that reads as exact is worse than one that admits its shape.
   */
  minimumPageLoads: number;
  problems: string[];
}

export interface SeedInput {
  retailer: Retailer;
  urls: readonly string[];
}

/**
 * Builds the three invocations.
 *
 * The representative URL is the **first** URL in the seed file, and seed files are ordered
 * by SKU coverage, so the page the template is generated from is one of the laptops sold at
 * all three retailers. That is not incidental: a template generated from an oddity — a
 * bundle, a pre-order, an out-of-stock listing — generalises badly across the other fifty.
 */
export function planCreations(
  seeds: readonly SeedInput[],
  timestamp: string,
): CreationPlanSet {
  const problems: string[] = [];
  const plans: CreationPlan[] = [];

  for (const seed of seeds) {
    const representativeUrl = seed.urls[0];
    if (representativeUrl === undefined) {
      problems.push(`${seed.retailer}: seed file is empty, nothing to generate a template from`);
      continue;
    }

    const description = COLLECTOR_DESCRIPTIONS[seed.retailer];
    for (const problem of descriptionProblems(description)) {
      problems.push(`${seed.retailer} description: ${problem}`);
    }

    const name = COLLECTOR_NAMES[seed.retailer];
    const envelopePath = `docs/runs/create-${seed.retailer}-${timestamp}.json`;

    plans.push({
      retailer: seed.retailer,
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

/** Scraper Studio allows this many concurrent AI generations per account. */
export const MAX_CONCURRENT_GENERATIONS = 3;

/**
 * The `{collector_id, name, status, ...}` envelope `create` writes with `-o`.
 *
 * Only the fields we depend on are typed. The envelope is written on every termination path
 * in v0.3, success and failure alike, which is why the id is recoverable even from a build
 * that half-failed — and why reading it is worth doing rather than scraping stdout.
 */
export interface CreateEnvelope {
  collector_id?: string;
  name?: string;
  status?: string;
  /** Scraper Studio deep link. The README's Rule 5 evidence — proof this is a custom build. */
  view_url?: string;
  [key: string]: unknown;
}

/** Pulls the collector id out of an envelope, or explains why there isn't one. */
export function collectorIdFrom(envelope: CreateEnvelope): { id: string } | { error: string } {
  const id = envelope.collector_id;
  if (typeof id !== 'string' || id.trim() === '') {
    return { error: `envelope has no collector_id (status: ${envelope.status ?? 'absent'})` };
  }
  return { id: id.trim() };
}

/**
 * One row for the collector ledger in `docs/notes/collectors.md`.
 *
 * Markdown rather than JSON because the ledger is read by a person under time pressure,
 * usually while trying to work out which collector a heal belongs to.
 */
export function ledgerRow(
  plan: CreationPlan,
  collectorId: string,
  createdAt: string,
  status: string,
  viewUrl: string | null,
): string {
  const cells = [
    `\`${collectorId}\``,
    plan.name,
    plan.retailer,
    'PDP',
    createdAt,
    status,
    viewUrl === null ? '—' : `[Studio](${viewUrl})`,
    plan.representativeUrl,
  ];
  return `| ${cells.join(' | ')} |`;
}
