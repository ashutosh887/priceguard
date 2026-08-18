/**
 * The natural-language descriptions the three Scraper Studio collectors are generated from.
 *
 * These live in code rather than in a notes file because they *are* the schema. Scraper
 * Studio's AI reads this text and writes the extraction from it, so the field names below
 * have to line up with `ProductRow` in `src/core/types.ts` — and when a field is renamed
 * there, this is the other half that has to move with it.
 *
 * Hard limit: **500 characters**, enforced by `descriptionProblems` and by a test. The CLI
 * rejects anything longer, and finding that out after a five-to-fifteen minute generation
 * has already been paid for is an avoidable way to lose an afternoon.
 */

import type { Retailer } from '../core/types.js';

/** `bdata scraper create` caps the description argument here. */
export const MAX_DESCRIPTION_CHARS = 500;

/**
 * The part every retailer shares.
 *
 * Two clauses are load-bearing and should survive any edit:
 *
 * - *"Use null for any field this page does not show"* — the detector reads null rates, so a
 *   scraper that invents a plausible zero instead of returning null blinds it completely.
 * - *"Ignore prices in related or recommended product carousels"* — a price lifted from a
 *   recommendation strip is wrong but plausible, which is precisely the break shape the
 *   detector already cannot see (`list-price-captured`, a declared blind spot). Not
 *   generating that failure in the first place is cheaper than detecting it.
 */
const SHARED = [
  'Extract one row for this single laptop product page.',
  'Fields: title (product name from the page heading);',
  'price (current selling price in rupees, digits only, no symbol or commas);',
  'list_price (struck-through MRP if shown, else null);',
  'currency (always INR);',
  'in_stock (true when buy/add-to-cart is active, false when out of stock).',
  'Use null for any field this page does not show.',
  'Ignore prices in related or recommended product carousels.',
].join(' ');

/**
 * Per-retailer additions, each earned by something observed on that site.
 *
 * Reliance Digital gates price display behind a delivery pincode. That matters more than it
 * looks: a pincode-gated page returns an empty price field on a perfectly healthy scraper,
 * which is a false alarm the detector would otherwise fire on every night. Telling the
 * generated scraper to return null explicitly at least makes the two cases identical rather
 * than letting it substitute a placeholder that reads as a real price.
 */
export const COLLECTOR_DESCRIPTIONS: Record<Retailer, string> = {
  croma: SHARED,
  reliance_digital: `${SHARED} Price may need a pincode; return null if none is shown.`,
  vijay_sales: `${SHARED} Take price from the main buy box, not an EMI or bank-offer line.`,
};

/** Names the collectors get, so a heal months later can be matched to a retailer by eye. */
export const COLLECTOR_NAMES: Record<Retailer, string> = {
  croma: 'mpl-croma-laptop-pdp',
  reliance_digital: 'mpl-reliance-digital-laptop-pdp',
  vijay_sales: 'mpl-vijay-sales-laptop-pdp',
};

/** Anything that would make `scraper create` reject the description, or quietly mis-generate. */
export function descriptionProblems(description: string): string[] {
  const problems: string[] = [];

  if (description.length > MAX_DESCRIPTION_CHARS) {
    problems.push(`${description.length} chars, over the ${MAX_DESCRIPTION_CHARS} cap by ${description.length - MAX_DESCRIPTION_CHARS}`);
  }
  if (!description.includes('null')) {
    problems.push('never says what to do with a missing field — the detector reads null rates and needs real nulls');
  }
  for (const field of ['title', 'price', 'list_price', 'currency', 'in_stock']) {
    if (!description.includes(field)) problems.push(`does not name the ${field} field`);
  }

  return problems;
}
