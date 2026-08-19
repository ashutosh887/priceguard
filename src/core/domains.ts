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
 * rules changed when they moved — which is the point, and is what the second-schema test in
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

/**
 * Job postings across three Indian boards — the second vertical, and the test of whether the
 * seam above is real.
 *
 * Nothing in `src/watch/` mentions this schema, and nothing in it had to change for this schema
 * to exist. That is the claim `tests/watch.test.ts` checks rather than asserts in prose.
 *
 * The vocabulary shares no field with the price board: no price, no currency, no stock. What it
 * does share is the *shape* of the problem — a grouping dimension whose column can go blank, and
 * a field whose absence is information rather than breakage.
 */
export interface JobRow {
  /** Key we assign, shared across boards so the same role can be compared. */
  jobKey: string;
  board: string;
  url: string;
  title: string | null;
  company: string | null;
  locality: string | null;
  employmentType: string | null;
  /**
   * Monthly minimum salary, normalised. `null` where the employer declined to publish one —
   * which is most postings, and is the reason this field is semantically optional.
   */
  salaryMonthlyMin: number | null;
  /** When the posting stops being valid. Lets a stale repeat be caught with no history at all. */
  validThrough: string | null;
}

/**
 * `salaryMonthlyMin` plays exactly the role `listPrice` plays on the price board: absent as
 * information, not as failure. Indian job boards encode "employer declined to say" three
 * different ways — omitted entirely, a literal "Not Disclosed" string, or a zero — so a null
 * rate over it measures employer disclosure habits, never extraction health. Measuring it would
 * produce a confident nightly alert about nothing, which is the single failure mode that makes
 * a detector worse than the status polling it replaces.
 */
export const JOB_BOARD_SCHEMA: DriftSchema<JobRow> = {
  name: 'job-board',
  groupLabel: 'board',
  groups: ['cutshort', 'shine', 'apna'],
  fields: ['title', 'company', 'locality', 'employmentType', 'salaryMonthlyMin', 'validThrough'],
  optionalFields: ['salaryMonthlyMin'],
  blankGroupConsequence: 'that board contributes nothing to the shortlist',
  project: (row: JobRow): MeasuredRow => ({
    group: row.board,
    fields: {
      title: row.title,
      company: row.company,
      locality: row.locality,
      employmentType: row.employmentType,
      salaryMonthlyMin: row.salaryMonthlyMin,
      validThrough: row.validThrough,
    },
  }),
};
