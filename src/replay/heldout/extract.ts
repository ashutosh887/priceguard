/**
 * A collector frozen to Croma's 2016–2017 product page, run forward in time.
 *
 * Every selector here was read off archived Croma HTML from late 2016 and February 2017 and
 * nothing else. It is deliberately the *old* template, and it is deliberately run **forward**
 * over later captures, because that is the only direction that models the honest failure: a
 * collector built when the page looked one way, still running after the retailer changed it.
 *
 * Running a modern extractor backwards over 2016 pages would produce the same nulls and none of
 * the meaning — nobody's collector was ever built against a page that did not exist yet.
 *
 * The selectors, in the words a 2016 author would have used them in:
 *
 * | Field       | Selector                                                     |
 * |-------------|--------------------------------------------------------------|
 * | `title`     | `div.productDescription meta[itemprop=name]` → `content`      |
 * | `price`     | `input#priceIP[itemprop=price]` → `content`                   |
 * | `listPrice` | `h4.strike span[style*=line-through]` → text                  |
 * | `currency`  | `meta[itemprop=priceCurrency]` → `content`                     |
 * | `inStock`   | `meta[itemprop=availability]` → `content`                      |
 *
 * Implemented as regexes over the raw bytes rather than through a DOM parser, for one reason
 * that matters to the result: a DOM parser would repair the malformed markup on both sides of
 * the migration and could give the old selectors a second chance they never had in production.
 * Regexes fail the way a template match fails.
 *
 * Zero dependencies, no network, no credits: the input is bytes the Internet Archive already
 * stored.
 */

import type { ProductRow, Retailer } from '../../core/types.js';

/** The only retailer in this corpus. Kept explicit so the row type is not fudged. */
const RETAILER: Retailer = 'croma';

/**
 * Croma's PDP URLs end `/p/<numeric product id>`, in both eras.
 *
 * The sku is therefore an *input* to the extraction, exactly as it is on the live board where
 * the seed list supplies it — which is why `sku` is excluded from the null-rate statistic. It
 * cannot go null and would only dilute the measurement.
 */
export function skuFromUrl(url: string): string | null {
  const id = /\/p\/(\d+)/.exec(url)?.[1];
  return id === undefined ? null : `croma-${id}`;
}

/**
 * Applies the frozen 2016 template to one page.
 *
 * A field the template cannot find comes back `null`. That is the whole measurement: the
 * detector never sees this HTML, only the nulls it produced.
 */
export function extractWithOldTemplate(html: string, url: string, sku: string): ProductRow {
  return {
    sku,
    retailer: RETAILER,
    url,
    title: extractTitle(html),
    price: extractPrice(html),
    listPrice: extractListPrice(html),
    currency: extractCurrency(html),
    inStock: extractInStock(html),
  };
}

/** `div.productDescription meta[itemprop=name]` → `content`. */
function extractTitle(html: string): string | null {
  // Iterate the candidate divs rather than taking the first, because the page also carries
  // `productDescriptionText` nodes; the first one that actually contains the meta wins, which is
  // what a CSS descendant selector would have done.
  for (const match of html.matchAll(/<div\b[^>]*class="[^"]*productDescription[^"]*"[^>]*>/gi)) {
    const start = (match.index ?? 0) + match[0].length;
    const window = html.slice(start, start + 2000);
    const meta = /<meta\b[^>]*\bitemprop="name"[^>]*>/i.exec(window);
    if (meta === null) continue;
    const content = attribute(meta[0], 'content');
    if (content === null) continue;
    const title = decodeEntities(content).replace(/\s+/g, ' ').trim();
    if (title.length > 0) return title;
  }
  return null;
}

/** `input#priceIP[itemprop=price]` → `content`, rounded to whole rupees. */
function extractPrice(html: string): number | null {
  const input = /<input\b[^>]*\bid="priceIP"[^>]*>/i.exec(html);
  if (input === null) return null;
  return parseRupees(attribute(input[0], 'content'));
}

/** `h4.strike span[style*=line-through]` → text. */
function extractListPrice(html: string): number | null {
  const struck =
    /<h4\b[^>]*class="[^"]*strike[^"]*"[^>]*>[\s\S]{0,600}?<span\b[^>]*text-decoration:\s*line-through[^>]*>([\s\S]{0,40}?)<\/span>/i.exec(
      html,
    );
  return struck === null ? null : parseRupees(struck[1]);
}

/** `meta[itemprop=priceCurrency]` → `content`. */
function extractCurrency(html: string): string | null {
  const meta = /<meta\b[^>]*\bitemprop="priceCurrency"[^>]*>/i.exec(html);
  if (meta === null) return null;
  const content = attribute(meta[0], 'content')?.trim();
  return content === undefined || content.length === 0 ? null : content;
}

/**
 * `meta[itemprop=availability]` → `content`.
 *
 * Anything that is not one of the two values the old template actually emitted comes back
 * `null` rather than being guessed at. Note that ordinary out-of-stock churn produces `false`,
 * not `null`, so it cannot move the null rate — the same property the live board relies on.
 */
function extractInStock(html: string): boolean | null {
  const meta = /<meta\b[^>]*\bitemprop="availability"[^>]*>/i.exec(html);
  if (meta === null) return null;
  const value = attribute(meta[0], 'content') ?? '';
  if (/InStock\b/i.test(value)) return true;
  if (/OutOfStock\b/i.test(value)) return false;
  return null;
}

function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\b${name}="([^"]*)"`, 'i').exec(tag);
  return match?.[1] ?? null;
}

/** `"25,994"` / `"25994.0"` → `25994`. Whole rupees, matching `ProductRow.price`. */
function parseRupees(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const digits = raw.replace(/[^\d.]/g, '');
  if (digits.length === 0) return null;
  const value = Number.parseFloat(digits);
  return Number.isFinite(value) ? Math.round(value) : null;
}

/** The four entities Croma's titles actually contain. Not a general HTML decoder. */
function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&aacute;/gi, 'á')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}
