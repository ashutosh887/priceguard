/**
 * The domains this repo knows how to measure drift in.
 *
 * One entry per vertical. Adding a second one is the test of whether `DriftSchema` actually
 * generalises: if a new domain needs a line changed inside `src/watch/`, the seam is in the
 * wrong place and the abstraction is decoration.
 */

import type { DriftSchema, MeasuredRow } from './schema.js';
import type { ProductRow } from './types.js';
import { EXTRACTED_FIELDS, SEMANTICALLY_OPTIONAL_FIELDS } from './types.js';

/**
 * The price board: laptop SKUs across three Indian retailers.
 *
 * Every value here was previously a constant the watcher imported directly. Nothing about the
 * rules changed when they moved, which is the point, and is what the second-schema test in
 * `tests/watch.test.ts` asserts rather than assumes.
 */
export const PRICE_BOARD_SCHEMA: DriftSchema<ProductRow> = {
  name: 'price-board',
  groupLabel: 'retailer',
  groups: ['croma', 'reliance_digital', 'vijay_sales'],
  fields: EXTRACTED_FIELDS,
  optionalFields: SEMANTICALLY_OPTIONAL_FIELDS,
  blankGroupConsequence: 'its column on the board is blank',
  project: (row: ProductRow): MeasuredRow => ({
    group: row.retailer,
    fields: {
      title: row.title,
      price: row.price,
      listPrice: row.listPrice,
      currency: row.currency,
      inStock: row.inStock,
    },
  }),
};

/** The three global tech boards on the second board. All three verified server-rendered, 19 Aug 2026. */
export type JobBoard = 'dice' | 'builtin' | 'wellfound';

/**
 * One PDP extraction: a single posting on a single board.
 *
 * The vocabulary shares no field with the price board: no price, no currency, no stock. What it
 * shares is the *shape* of the problem, a grouping dimension whose column can go blank and
 * fields whose absence is information rather than breakage, which is what makes it the test of
 * whether the seam above is real.
 *
 * Salary is stored **verbatim from the source, never normalised**, because normalisation is
 * where the price board's own 100x bug lived. Dice publishes `baseSalary.value` with no
 * `unitText` at all and puts `30` (hour) and `181000` (year) in the same path, an 8080x spread
 * measured across 24 pages in `docs/notes/vertical-two-recognisable.md`; a field called
 * `salaryMonthlyMin` would have to guess, and the guess is exactly the bug this repo exists to
 * catch. Hence `salaryMin`/`salaryMax`/`salaryUnit`, kept apart.
 */
export interface JobRow {
  /** Key we assign, shared across boards so the same role can be compared. */
  jobKey: string;
  board: JobBoard;
  url: string;
  title: string | null;
  /** `hiringOrganization.name`. Present on 72 / 72 pages sampled. */
  company: string | null;
  /**
   * `jobLocation.address.addressLocality`.
   * `null` on 20.8% of postings because the role is remote, not because extraction failed.
   */
  locality: string | null;
  /** FULL_TIME / PART_TIME / CONTRACTOR / INTERN. Present on 72 / 72 pages sampled. */
  employmentType: string | null;
  /** `datePosted`, ISO 8601. Built In re-stamps it daily, so its value carries nothing; its presence still does. */
  postedAt: string | null;
  /**
   * Advertised floor pay, verbatim. `null` means the employer declined to disclose, an ordinary
   * Tuesday on every one of these boards (10 / 72 sampled), never evidence of a broken selector.
   */
  salaryMin: number | null;
  /** Advertised ceiling pay, verbatim, where the board publishes a range. */
  salaryMax: number | null;
  /**
   * `baseSalary.value.unitText` where the board publishes one. `null` on every Dice row, which
   * is structural, not breakage, and beside a non-null `salaryMin` is the whole 8080x story in
   * two columns. Built In has published `$140000/HOUR` on a live page; copied verbatim here,
   * disputed by the plausibility layer, never silently converted.
   */
  salaryUnit: string | null;
  /**
   * `validThrough`, ISO 8601, when the posting stops being valid. Structurally absent on
   * Wellfound (0 / 24), so it is deliberately **not** in the measured fields below: a field
   * that is 100% null on one group and 0% on the others is per-board structure, and measuring
   * it would fire permanently on one column.
   */
  validThrough: string | null;
}

// The TODO that stood here, `validThrough < capturedAt` closes stale-repeat outright for the
// two boards that carry it, is closed by `createExpiryWatcher` (src/watch/expiry-watcher.ts).
// What the domain had to contribute was the declaration below: which field carries the expiry,
// and the fact that it must stay OUT of `fields`, because a field Wellfound never publishes is
// per-board structure, and a null rate over it would fire permanently on one column.

/**
 * `salaryMin` plays exactly the role `listPrice` plays on the price board, and `locality` earns
 * its optional slot by corroboration: 12 of the 15 locality-null postings sampled carry
 * `jobLocationType: TELECOMMUTE`, so a null there means "remote", not "broken". A null rate
 * over either measures employer disclosure habits, never extraction health. The cost is stated
 * rather than hidden: if a salary selector genuinely breaks, nothing here notices.
 */
export const JOB_BOARD_SCHEMA: DriftSchema<JobRow> = {
  name: 'job-board',
  groupLabel: 'board',
  groups: ['dice', 'builtin', 'wellfound'],
  fields: ['title', 'company', 'locality', 'employmentType', 'postedAt', 'salaryMin'],
  optionalFields: ['locality', 'salaryMin'],
  expiryField: { path: 'validThrough' },
  blankGroupConsequence: 'that board contributes nothing to the shortlist',
  project: (row: JobRow): MeasuredRow => ({
    group: row.board,
    fields: {
      title: row.title,
      company: row.company,
      locality: row.locality,
      employmentType: row.employmentType,
      postedAt: row.postedAt,
      salaryMin: row.salaryMin,
      validThrough: row.validThrough,
    },
  }),
};
