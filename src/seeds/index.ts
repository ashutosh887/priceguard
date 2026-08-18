/**
 * Turning the harvested SKU set into collector input.
 *
 * `bdata scraper create` takes exactly one URL and builds a template from that one page, so
 * there is one collector per retailer rather than one across all three — the reasoning is in
 * `docs/notes/decisions.md`, "three collectors, not one". That means the committed input is
 * three files of URLs, and something has to split the SKU set into them.
 *
 * It would be quicker to sort them by hand. It is done by a rule here for the same reason
 * fixture selection is: anything hand-picked invites the question of what was left out, and
 * a rule anyone can re-run answers it without an argument.
 */

import type { Retailer } from '../core/types.js';

/** One retailer's listing of a SKU, as harvested. */
export interface SkuListing {
  url: string;
  /** How the URL was confirmed live. `search-only` means it was never fetched directly. */
  verified: 'fetched' | 'search-only';
  /** Price seen at harvest time, as a sanity check against the collector's first real run. */
  observedPriceInr: number | null;
}

/** One laptop, and wherever it is sold. */
export interface Sku {
  skuId: string;
  displayName: string;
  retailers: Partial<Record<Retailer, SkuListing>>;
}

/**
 * Which SKUs earn a place in the run, and in what order.
 *
 * Sorted by **coverage first, then SKU id**. Coverage first because a SKU sold at all three
 * retailers is a complete row on the board and a two-retailer SKU is a row with a gap; the
 * complete rows should be the ones a judge's eye lands on. SKU id second purely so the
 * output is deterministic — the same input must always produce byte-identical seed files, or
 * the diff on every harvest becomes unreadable.
 */
export function orderedForRun(skus: readonly Sku[]): Sku[] {
  return [...skus].sort((a, b) => {
    const coverage = coverageOf(b) - coverageOf(a);
    return coverage !== 0 ? coverage : a.skuId.localeCompare(b.skuId);
  });
}

function coverageOf(sku: Sku): number {
  return Object.keys(sku.retailers).length;
}

export interface SeedFile {
  retailer: Retailer;
  /** Path relative to the repo root. */
  path: string;
  urls: string[];
}

/** `seeds/<retailer>.txt`, with the underscore in the retailer key spelled as a hyphen. */
export function seedPathFor(retailer: Retailer): string {
  return `seeds/${retailer.replace(/_/g, '-')}.txt`;
}

/**
 * Splits the SKU set into one URL list per retailer.
 *
 * Duplicate URLs are dropped rather than deduplicated silently into the count: two SKU
 * entries pointing at the same PDP is a harvest mistake, and paying twice for the same page
 * load is the visible symptom of it.
 */
export function splitIntoSeedFiles(skus: readonly Sku[]): SeedFile[] {
  const byRetailer = new Map<Retailer, string[]>();
  const seen = new Set<string>();

  for (const sku of orderedForRun(skus)) {
    for (const [retailer, listing] of Object.entries(sku.retailers) as [Retailer, SkuListing][]) {
      if (seen.has(listing.url)) continue;
      seen.add(listing.url);

      const bucket = byRetailer.get(retailer) ?? [];
      bucket.push(listing.url);
      byRetailer.set(retailer, bucket);
    }
  }

  return [...byRetailer.entries()]
    .map(([retailer, urls]) => ({ retailer, path: seedPathFor(retailer), urls }))
    .sort((a, b) => a.retailer.localeCompare(b.retailer));
}

/** The file body: one URL per line, trailing newline, nothing else. */
export function renderSeedFile(seed: SeedFile): string {
  return seed.urls.join('\n') + '\n';
}

export interface RunCost {
  /**
   * Page loads one full run of every collector costs.
   *
   * One credit per page load, and that is the only unit that matters — `bdata budget`
   * reports USD and the shipped CLI has no credit ledger at all, so this number is ours to
   * keep or not have.
   */
  pageLoads: number;
  perRetailer: Array<{ retailer: Retailer; pageLoads: number }>;
}

/**
 * What one run costs, computed before it is spent.
 *
 * Deliberately not an estimate with a fudge factor: a PDP collector loads exactly the pages
 * it is given. Lazy-loading or pagination would each count as further billable results, and
 * a PDP scraper is chosen partly because it has neither.
 */
export function costOfOneRun(seeds: readonly SeedFile[]): RunCost {
  const perRetailer = seeds.map((s) => ({ retailer: s.retailer, pageLoads: s.urls.length }));
  return { pageLoads: perRetailer.reduce((sum, r) => sum + r.pageLoads, 0), perRetailer };
}

/** Problems worth refusing to write seed files over. */
export function validateHarvest(skus: readonly Sku[]): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();

  for (const sku of skus) {
    if (ids.has(sku.skuId)) problems.push(`duplicate sku id: ${sku.skuId}`);
    ids.add(sku.skuId);

    if (coverageOf(sku) === 0) problems.push(`${sku.skuId} lists no retailer at all`);
    if (coverageOf(sku) === 1) {
      // Not fatal, but a single-retailer SKU is a board row with nothing to compare against,
      // which is the one thing the product exists to do.
      problems.push(`${sku.skuId} is sold at one retailer only — it makes a row with nothing to compare`);
    }

    for (const [retailer, listing] of Object.entries(sku.retailers) as [Retailer, SkuListing][]) {
      if (!/^https:\/\//.test(listing.url)) problems.push(`${sku.skuId}/${retailer}: not an https URL`);
    }
  }

  return problems;
}

/**
 * Reads the harvest file into `Sku`s.
 *
 * The harvest is written as JSON in the shape the harvesting pass produced — snake_case
 * keys, retailer objects keyed by our `Retailer` ids. Parsing is strict and throws on the
 * first thing it does not recognise: a silently dropped SKU here is a missing board row
 * later, and a missing row looks exactly like the failure this product exists to catch.
 */
export function parseHarvest(raw: unknown): Sku[] {
  if (!Array.isArray(raw)) throw new TypeError('harvest must be a JSON array of SKUs');

  return raw.map((entry, index) => {
    const record = asRecord(entry, `sku[${index}]`);
    const skuId = asString(record['sku_id'], `sku[${index}].sku_id`);
    const retailersRaw = asRecord(record['retailers'], `${skuId}.retailers`);
    const retailers: Sku['retailers'] = {};

    for (const [key, value] of Object.entries(retailersRaw)) {
      if (!isRetailer(key)) throw new TypeError(`${skuId}: unknown retailer "${key}"`);
      const listing = asRecord(value, `${skuId}.${key}`);
      const verified = asString(listing['verified'], `${skuId}.${key}.verified`);
      if (verified !== 'fetched' && verified !== 'search-only') {
        throw new TypeError(`${skuId}.${key}.verified must be "fetched" or "search-only", got "${verified}"`);
      }

      const price = listing['observed_price_inr'];
      retailers[key] = {
        url: asString(listing['url'], `${skuId}.${key}.url`),
        verified,
        observedPriceInr: typeof price === 'number' ? price : null,
      };
    }

    return { skuId, displayName: asString(record['display_name'], `${skuId}.display_name`), retailers };
  });
}

const RETAILERS: readonly string[] = ['croma', 'reliance_digital', 'vijay_sales'];

function isRetailer(key: string): key is Retailer {
  return RETAILERS.includes(key);
}

function asRecord(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${where} must be an object`);
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${where} must be a non-empty string`);
  return value;
}

export {
  applySkuJoin,
  joinTableFromHarvest,
  normaliseUrl,
  parseJoinTable,
} from './join.js';
export type { JoinOutcome, SkuJoinEntry, SkuJoinTable } from './join.js';
