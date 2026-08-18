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
  'Extract one row from this laptop product page.',
  'Fields: title; price (selling price in rupees, digits only);',
  'list_price (struck-through MRP, else null); currency (INR);',
  'in_stock (true when buy/add-to-cart is active).',
  'Return null for anything the page does not show — never a placeholder or 0.',
  "Prefer the page's JSON-LD Product block.",
].join(' ');

/**
 * Per-retailer additions, each earned by something observed on the live site during the URL
 * harvest on 19 Aug. The evidence is in `docs/data/sku-harvest-notes.md`.
 *
 * Every one of these is the same failure shape — **a green job with empty or wrong cells** —
 * which is the exact thing this project exists to catch. Three of them are cheaper to
 * prevent at generation time than to detect afterwards, and the fourth is the one we already
 * admit we cannot detect at all:
 *
 * - **Croma** serves HTTP 200 with a *well-formed* Product record whose `name` is the literal
 *   string `"undefined"` for products that no longer exist. Not an error page — a valid
 *   record full of nothing. Its JSON-LD is also syntactically invalid on every PDP
 *   (unescaped control characters, a trailing brace), so a strict parse throws and every
 *   Croma field comes back null on a perfectly healthy page.
 * - **Reliance Digital** server-renders conditionally on request headers. The same URL in the
 *   same second returns a real Product block to a full browser header set and a shell with
 *   `product.loading: true` to a bare request. A Code worker that cannot set those headers
 *   returns null for all 19 rows, on a `ready` snapshot. The price itself is *not* pincode
 *   gated, contrary to what we assumed: it sits in the server-rendered `offers.price`, and
 *   it is the on-screen element that goes blank.
 * - **Vijay Sales** ships a hard-coded `86,990` beside "Lorem ipsum" in a best-sellers widget
 *   on every page including 404s, and it precedes the real price in the DOM. A positional
 *   selector returns it for all 20 SKUs: stable, plausible, wrong, and carrying no nulls for
 *   a null-rate check to see. This is `list-price-captured`, our declared blind spot, sitting
 *   on a live site — which is why the instruction to avoid it is here rather than in a note.
 */
export const COLLECTOR_DESCRIPTIONS: Record<Retailer, string> = {
  croma: `${SHARED} A 200 can carry a record whose name is literally "undefined" — that product is gone, return null for every field. The JSON-LD is often malformed; decode tolerantly.`,
  reliance_digital: `${SHARED} Price is in the server-rendered JSON-LD offers.price, not the on-screen element. Send full browser headers; a bare request returns a shell with no product data.`,
  vijay_sales: `${SHARED} Ignore the best-sellers widget: it hard-codes 86,990 beside "Lorem ipsum" on every page and precedes the real price in the DOM. Take price only from the main buy box.`,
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
