/**
 * A seeded synthetic corpus, so the replay harness is runnable before a single credit is spent.
 *
 * ⚠️ Everything this file produces is INVENTED. No page was loaded, no retailer was contacted,
 * and no number here describes the real world. It exists for one reason: a judge cloning the
 * repo should be able to run `npm run replay` and watch the machinery work end to end, on data
 * that regenerates byte-identically. It is scaffolding for the harness, never evidence about the
 * detector, and `formatReport` prints a banner saying exactly that over any table built on it.
 *
 * It is deleted, or ignored, the moment real Bright Data captures land.
 *
 * What it does have to get right is *shape*. If the invented corpus had no ordinary variation,
 * no price movement, no stock churn, no occasional unreadable page, then every non-breaking
 * mutation would land on impossibly clean data and the false-alarm rate would be a flattering
 * artefact of the fixture rather than a property of the detector. So the ordinary noise below is
 * modelled deliberately, and slightly pessimistically.
 */

import type { ProductRow, Retailer, Snapshot } from '../core/types.js';
import type { JobBoard, JobRow } from '../core/domains.js';
import { SYNTHETIC_COLLECTOR_ID } from './corpus.js';
import { createRng, mixSeed, type Rng } from './rng.js';

export const SYNTHETIC_SEED = 20260818;
export const SYNTHETIC_NIGHTS = 10;
/** First capture. Nights run consecutively from here, one per day. */
const FIRST_CAPTURE = Date.UTC(2026, 7, 8, 2, 14);
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/** Ordinary-day rates. Each one is why a non-breaking mutation is not landing on perfect data. */
const RATES = {
  /** A listing missing for one night, a slow page, a timeout, a temporarily delisted SKU. */
  listingAbsent: 0.04,
  /** Night-to-night price movement, as a half-width fraction. ±3%. */
  priceJitter: 0.03,
  /** Sold out. Note this sets `inStock: false`, never null, absence is not a null. */
  outOfStock: 0.08,
  /** The odd product page we genuinely could not read a field from. */
  titleUnreadable: 0.02,
  priceUnreadable: 0.015,
  stockUnreadable: 0.02,
  currencyUnreadable: 0.008,
} as const;

/** Small standing price differences between the three retailers. */
const RETAILER_PREMIUM: Record<Retailer, number> = {
  croma: 1,
  reliance_digital: 0.985,
  vijay_sales: 1.012,
};

const RETAILER_HOST: Record<Retailer, string> = {
  croma: 'croma.example',
  reliance_digital: 'reliancedigital.example',
  vijay_sales: 'vijaysales.example',
};

interface CatalogueEntry {
  sku: string;
  title: string;
  /** Typical selling price in whole rupees, before per-retailer and nightly variation. */
  basePrice: number;
  /** Which retailers carry it. Not every SKU is on every board, that is normal. */
  listedBy: Retailer[];
}

const ALL: Retailer[] = ['croma', 'reliance_digital', 'vijay_sales'];
const NO_CROMA: Retailer[] = ['reliance_digital', 'vijay_sales'];
const NO_RELIANCE: Retailer[] = ['croma', 'vijay_sales'];
const NO_VIJAY: Retailer[] = ['croma', 'reliance_digital'];

/**
 * 20 laptop SKUs, 51 listings, croma 18, reliance_digital 17, vijay_sales 16.
 *
 * Sized against the real plan (40–60 rows, 13–20 per retailer) so the baseline statistics the
 * drift watcher computes here have the same order of magnitude as the ones it will see later.
 * The product names are invented; `.example` hosts make the URLs unresolvable on purpose.
 */
const CATALOGUE: CatalogueEntry[] = [
  { sku: 'LAP-001', title: 'Lenovo IdeaPad Slim 3 15.6" i5-1235U 16GB 512GB SSD', basePrice: 54_990, listedBy: ALL },
  { sku: 'LAP-002', title: 'HP Pavilion 14 i5-1340P 16GB 512GB SSD', basePrice: 67_990, listedBy: ALL },
  { sku: 'LAP-003', title: 'Dell Inspiron 15 3520 i3-1215U 8GB 512GB SSD', basePrice: 38_990, listedBy: ALL },
  { sku: 'LAP-004', title: 'ASUS Vivobook 16 Ryzen 5 7530U 16GB 512GB SSD', basePrice: 49_990, listedBy: NO_VIJAY },
  { sku: 'LAP-005', title: 'Acer Aspire Lite 14 i5-1235U 16GB 512GB SSD', basePrice: 42_990, listedBy: ALL },
  { sku: 'LAP-006', title: 'Apple MacBook Air 13 M3 8GB 256GB', basePrice: 99_990, listedBy: ALL },
  { sku: 'LAP-007', title: 'Apple MacBook Air 15 M3 16GB 512GB', basePrice: 149_990, listedBy: NO_VIJAY },
  { sku: 'LAP-008', title: 'HP Victus 15 i5-12450H RTX 3050 16GB 512GB', basePrice: 62_990, listedBy: ALL },
  { sku: 'LAP-009', title: 'Lenovo LOQ 15 i7-13650HX RTX 4060 16GB 512GB', basePrice: 109_990, listedBy: NO_RELIANCE },
  { sku: 'LAP-010', title: 'ASUS TUF Gaming A15 Ryzen 7 7435HS RTX 4050 16GB', basePrice: 89_990, listedBy: ALL },
  { sku: 'LAP-011', title: 'Dell XPS 13 9340 Ultra 7 155H 16GB 512GB', basePrice: 159_990, listedBy: NO_VIJAY },
  { sku: 'LAP-012', title: 'MSI Thin 15 i5-12450H RTX 4050 16GB 512GB', basePrice: 72_990, listedBy: NO_CROMA },
  { sku: 'LAP-013', title: 'Samsung Galaxy Book4 15 i5-120U 16GB 512GB', basePrice: 74_990, listedBy: NO_RELIANCE },
  { sku: 'LAP-014', title: 'Lenovo ThinkPad E14 Gen 5 Ryzen 5 7530U 16GB', basePrice: 66_990, listedBy: ALL },
  { sku: 'LAP-015', title: 'HP 15s Ryzen 3 7320U 8GB 512GB SSD', basePrice: 32_990, listedBy: ALL },
  { sku: 'LAP-016', title: 'Acer Nitro V 15 i5-13420H RTX 4050 16GB 512GB', basePrice: 79_990, listedBy: NO_RELIANCE },
  { sku: 'LAP-017', title: 'ASUS Zenbook 14 OLED Ultra 5 125H 16GB 1TB', basePrice: 104_990, listedBy: ALL },
  { sku: 'LAP-018', title: 'Dell Vostro 3535 Ryzen 5 7530U 16GB 512GB', basePrice: 47_990, listedBy: NO_VIJAY },
  { sku: 'LAP-019', title: 'Apple MacBook Pro 14 M3 Pro 18GB 512GB', basePrice: 189_990, listedBy: NO_CROMA },
  { sku: 'LAP-020', title: 'Infinix Zerobook Ultra i9-13900H 32GB 1TB', basePrice: 84_990, listedBy: ALL },
];

export interface SyntheticCorpusOptions {
  seed?: number;
  nights?: number;
  collectorId?: string;
}

/**
 * The corpus, oldest capture first.
 *
 * Deterministic in the strongest sense the fixtures need: every row's values come from a PRNG
 * seeded by `(seed, sku:retailer, night)`, so nothing depends on iteration order, wall-clock
 * time, or how many rows happened to survive earlier in the loop. Regenerating overwrites the
 * committed files with byte-identical bytes, which is what makes `git diff` a real check.
 */
export function generateSyntheticCorpus(options: SyntheticCorpusOptions = {}): Snapshot[] {
  const seed = options.seed ?? SYNTHETIC_SEED;
  const nights = options.nights ?? SYNTHETIC_NIGHTS;
  const collectorId = options.collectorId ?? SYNTHETIC_COLLECTOR_ID;

  return Array.from({ length: nights }, (_unused, night) =>
    generateNight(seed, night, collectorId),
  );
}

function generateNight(seed: number, night: number, collectorId: string): Snapshot {
  const nightRng = createRng(mixSeed(seed, collectorId, `night-${night}`));
  // Discount campaigns start and end across a whole catalogue at once, so the share of rows
  // showing a struck-through MRP is a property of the night, not of the product. It stays a
  // minority: that is what makes `no-discount-today` an ordinary day rather than a cliff.
  const campaignIntensity = 0.15 + nightRng() * 0.25;

  const rows: ProductRow[] = [];
  for (const entry of CATALOGUE) {
    for (const retailer of entry.listedBy) {
      const rng = createRng(mixSeed(seed, `${entry.sku}:${retailer}`, `night-${night}`));
      const row = generateRow(entry, retailer, rng, campaignIntensity);
      if (row !== null) rows.push(row);
    }
  }

  return {
    snapshotId: `synthetic_night_${String(night + 1).padStart(2, '0')}`,
    collectorId,
    capturedAt: new Date(FIRST_CAPTURE + night * ONE_DAY_MS).toISOString(),
    status: 'ready',
    rows,
    // One credit per page load, so a healthy run bills roughly one per row.
    job: { pageLoads: rows.length, errorCode: null, errorMessage: null },
  };
}

/** `null` when the listing simply was not on the board tonight. */
function generateRow(
  entry: CatalogueEntry,
  retailer: Retailer,
  rng: Rng,
  campaignIntensity: number,
): ProductRow | null {
  // Every draw happens up front and in a fixed order, so adding a branch below can never
  // shift the stream and silently rewrite every fixture after it.
  const absent = rng();
  const jitter = rng();
  const discounted = rng();
  const discountDepth = rng();
  const stock = rng();
  const nullTitle = rng();
  const nullPrice = rng();
  const nullStock = rng();
  const nullCurrency = rng();

  if (absent < RATES.listingAbsent) return null;

  const drift = (jitter - 0.5) * 2 * RATES.priceJitter;
  const price = roundToStorePrice(entry.basePrice * RETAILER_PREMIUM[retailer] * (1 + drift));
  const onSale = discounted < campaignIntensity;
  // The struck-through MRP sits 8–22% above the live price when there is one at all.
  const listPrice = onSale ? roundToStorePrice(price * (1.08 + discountDepth * 0.14)) : null;

  return {
    sku: entry.sku,
    retailer,
    url: `https://www.${RETAILER_HOST[retailer]}/p/${entry.sku.toLowerCase()}`,
    title: nullTitle < RATES.titleUnreadable ? null : entry.title,
    price: nullPrice < RATES.priceUnreadable ? null : price,
    listPrice,
    currency: nullCurrency < RATES.currencyUnreadable ? null : 'INR',
    inStock: nullStock < RATES.stockUnreadable ? null : stock >= RATES.outOfStock,
  };
}

/** Indian retail prices end in 990, so the fixtures do too. Keeps the JSON plausible at a glance. */
function roundToStorePrice(value: number): number {
  return Math.max(990, Math.round(value / 100) * 100 - 10);
}

// ===========================================================================================
// The job-board corpus, for the expiry block.
//
// Same scaffolding, same honesty rules as the price corpus above: seeded code, `.example`
// hosts, nothing captured from anywhere, worthless as evidence about real boards. What it has
// to get right is *shape*, and the shape that matters here is validity windows:
//
// - Wellfound never publishes `validThrough` (0 of 24 sampled pages), so its rows carry null
//   always. That is per-board structure, which is exactly why the field is excluded from the
//   schema's measured fields, and why the expiry rule counts dated rows rather than all rows.
// - Dice and Built In publish expiries weeks ahead, and boards lag: a posting whose window has
//   closed while it is still listed happens, at a low rate, on ordinary nights. The generator
//   models that lag deliberately, because an expiry rule tuned against a board with none would
//   fire on the first real week.
//
// Nightly movement comes from Built In re-stamping `postedAt` daily plus small salary jitter,
// so consecutive captures are never value-identical and the freshness rule has nothing to say
// about this domain either.
// ===========================================================================================

export const SYNTHETIC_JOB_NIGHTS = 10;
/** Marked synthetic by prefix, like the price corpus, so the banner machinery covers it too. */
export const SYNTHETIC_JOB_COLLECTOR_ID = 'SYNTHETIC-JOBS';

/** Ordinary-day rates for the job board. Each one is why a quiet verdict is the honest one. */
const JOB_RATES = {
  /** Remote roles publish no `jobLocation`, information rather than breakage. */
  localityAbsent: 0.2,
  /** Employers who decline to disclose pay. */
  salaryAbsent: 0.12,
  /** Night-to-night advertised-pay movement, as a half-width fraction. ±2%. */
  salaryJitter: 0.02,
  /** Postings that advertise no expiry even where the board supports the field. */
  expiryUnpublished: 0.1,
  /** Postings still listed after their window closed. Boards purge lazily; never to zero. */
  listingLapsed: 0.04,
} as const;

interface JobCatalogueEntry {
  jobKey: string;
  board: JobBoard;
  title: string;
  company: string;
  employmentType: string;
  /** Advertised floor pay in whole dollars/euros, before nightly jitter. */
  baseSalaryMin: number;
}

const JOB_CATALOGUE: JobCatalogueEntry[] = [
  { jobKey: 'JOB-001', board: 'dice', title: 'Senior Backend Engineer', company: 'Northwind Systems', employmentType: 'FULL_TIME', baseSalaryMin: 148_000 },
  { jobKey: 'JOB-002', board: 'dice', title: 'Platform Engineer', company: 'Helio Labs', employmentType: 'FULL_TIME', baseSalaryMin: 132_000 },
  { jobKey: 'JOB-003', board: 'dice', title: 'Data Engineer', company: 'Cobalt Retail Group', employmentType: 'FULL_TIME', baseSalaryMin: 118_000 },
  { jobKey: 'JOB-004', board: 'dice', title: 'Site Reliability Engineer', company: 'Vesta Cloud', employmentType: 'CONTRACTOR', baseSalaryMin: 155_000 },
  { jobKey: 'JOB-005', board: 'dice', title: 'Machine Learning Engineer', company: 'Arbor Intelligence', employmentType: 'FULL_TIME', baseSalaryMin: 167_000 },
  { jobKey: 'JOB-006', board: 'dice', title: 'Security Engineer', company: 'Meridian Bank', employmentType: 'FULL_TIME', baseSalaryMin: 141_000 },
  { jobKey: 'JOB-007', board: 'dice', title: 'Engineering Manager', company: 'Quill & Co', employmentType: 'FULL_TIME', baseSalaryMin: 178_000 },
  { jobKey: 'JOB-008', board: 'builtin', title: 'Frontend Engineer', company: 'Lantern Media', employmentType: 'FULL_TIME', baseSalaryMin: 112_000 },
  { jobKey: 'JOB-009', board: 'builtin', title: 'Full Stack Engineer', company: 'Peregrine Health', employmentType: 'FULL_TIME', baseSalaryMin: 124_000 },
  { jobKey: 'JOB-010', board: 'builtin', title: 'Backend Engineer', company: 'Solstice Energy', employmentType: 'FULL_TIME', baseSalaryMin: 129_000 },
  { jobKey: 'JOB-011', board: 'builtin', title: 'DevOps Engineer', company: 'Atlas Freight', employmentType: 'CONTRACTOR', baseSalaryMin: 121_000 },
  { jobKey: 'JOB-012', board: 'builtin', title: 'QA Engineer', company: 'Bluepeak Insurance', employmentType: 'PART_TIME', baseSalaryMin: 96_000 },
  { jobKey: 'JOB-013', board: 'builtin', title: 'Mobile Engineer', company: 'Tidewater Travel', employmentType: 'FULL_TIME', baseSalaryMin: 135_000 },
  { jobKey: 'JOB-014', board: 'wellfound', title: 'Founding Engineer', company: 'Ember Robotics', employmentType: 'FULL_TIME', baseSalaryMin: 140_000 },
  { jobKey: 'JOB-015', board: 'wellfound', title: 'Senior Product Engineer', company: 'Fern Analytics', employmentType: 'FULL_TIME', baseSalaryMin: 150_000 },
  { jobKey: 'JOB-016', board: 'wellfound', title: 'Infrastructure Engineer', company: 'Kite Payments', employmentType: 'FULL_TIME', baseSalaryMin: 145_000 },
  { jobKey: 'JOB-017', board: 'wellfound', title: 'Staff Engineer', company: 'Mosaic Learning', employmentType: 'FULL_TIME', baseSalaryMin: 172_000 },
  { jobKey: 'JOB-018', board: 'wellfound', title: 'Growth Engineer', company: 'Saffron Commerce', employmentType: 'FULL_TIME', baseSalaryMin: 128_000 },
];

const JOB_HOST: Record<JobBoard, string> = {
  dice: 'dice.example',
  builtin: 'builtin.example',
  wellfound: 'wellfound.example',
};

/**
 * The job-board corpus, oldest capture first, byte-identical on regeneration.
 *
 * Same discipline as the price corpus: every row's values come from a PRNG seeded by
 * `(seed, jobKey, night)` and every draw happens up front in a fixed order, so adding a branch
 * below can never silently rewrite the nights after it.
 */
export function generateSyntheticJobCorpus(
  options: { seed?: number; nights?: number; collectorId?: string } = {},
): Snapshot<JobRow>[] {
  const seed = options.seed ?? SYNTHETIC_SEED;
  const nights = options.nights ?? SYNTHETIC_JOB_NIGHTS;
  const collectorId = options.collectorId ?? SYNTHETIC_JOB_COLLECTOR_ID;

  return Array.from({ length: nights }, (_unused, night) => {
    const capturedAt = new Date(FIRST_CAPTURE + night * ONE_DAY_MS).toISOString();
    const rows = JOB_CATALOGUE.map((entry) =>
      generateJobRow(entry, seed, night, capturedAt),
    );
    return {
      snapshotId: `synthetic_jobs_night_${String(night + 1).padStart(2, '0')}`,
      collectorId,
      capturedAt,
      status: 'ready',
      rows,
      job: { pageLoads: rows.length, errorCode: null, errorMessage: null },
    };
  });
}

function generateJobRow(
  entry: JobCatalogueEntry,
  seed: number,
  night: number,
  capturedAt: string,
): JobRow {
  // Fixed draw order, same argument as the price corpus.
  const rng = createRng(mixSeed(seed, entry.jobKey, `night-${night}`));
  const locality = rng();
  const salaryAbsent = rng();
  const jitter = rng();
  const expiryUnpublished = rng();
  const lapsed = rng();
  const expiryOffset = rng();

  const salaryMin =
    salaryAbsent < JOB_RATES.salaryAbsent
      ? null
      : Math.round((entry.baseSalaryMin * (1 + (jitter - 0.5) * 2 * JOB_RATES.salaryJitter)) / 100) * 100;

  // Built In re-stamps `postedAt` daily, so its value carries nothing but its presence does;
  // modelled faithfully because that nightly restamp is also this corpus's movement surface.
  const postedAt =
    entry.board === 'builtin'
      ? capturedAt.slice(0, 10)
      : new Date(Date.parse(capturedAt) - 30 * ONE_DAY_MS).toISOString().slice(0, 10);

  let validThrough: string | null;
  if (entry.board === 'wellfound' || expiryUnpublished < JOB_RATES.expiryUnpublished) {
    validThrough = null;
  } else if (lapsed < JOB_RATES.listingLapsed) {
    const daysPast = 1 + Math.floor(expiryOffset * 12);
    validThrough = new Date(Date.parse(capturedAt) - daysPast * ONE_DAY_MS).toISOString().slice(0, 10);
  } else {
    const daysAhead = 14 + Math.floor(expiryOffset * 47);
    validThrough = new Date(Date.parse(capturedAt) + daysAhead * ONE_DAY_MS).toISOString().slice(0, 10);
  }

  return {
    jobKey: entry.jobKey,
    board: entry.board,
    url: `https://${JOB_HOST[entry.board]}/jobs/${entry.jobKey.toLowerCase()}`,
    title: entry.title,
    company: entry.company,
    locality: locality < JOB_RATES.localityAbsent ? null : 'Bengaluru',
    employmentType: entry.employmentType,
    postedAt,
    salaryMin,
    salaryMax: salaryMin === null ? null : Math.round((salaryMin * 1.18) / 100) * 100,
    salaryUnit: 'YEAR',
    validThrough,
  };
}
