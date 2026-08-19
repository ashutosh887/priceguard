/**
 * The marker rule: which of Croma's two page templates a set of archived bytes belongs to.
 *
 * This file exists so that the ground-truth label on the held-out corpus is **not ours**. Every
 * number the mutation harness produces is measured against a break we wrote; the objection that
 * follows is obvious and fair. The answer is a corpus where the layout change and the label both
 * come from somebody else — here, from Croma migrating its product pages off a JSP/microdata
 * stack onto a JSON-LD one somewhere between 2017 and 2022.
 *
 * So the label is a **count over the archived HTML**, computed by the function below, and never
 * a judgement call. Anyone can re-derive it: the per-page counts are committed to
 * `fixtures/heldout/markers.json`, and `classifyPage` / `classifyBucket` here are the whole rule.
 */

import { createHash } from 'node:crypto';

/** Marker counts over one archived page. Raw counts, so the derivation stays inspectable. */
export interface PageMarkers {
  /** Wayback capture timestamp, 14 digits, as it appears in the CDX inventory. */
  timestamp: string;
  /** The original URL as archived. */
  url: string;
  /** Bytes of HTML after gunzip. Recorded so a truncated capture is visible, not silent. */
  bytes: number;
  /**
   * sha256 of exactly the bytes the counts below were taken over.
   *
   * The raw HTML is not committed — 270 archived pages is 80MB and a repository is the wrong
   * place for someone else's bytes. That leaves a hole in the provenance story: a reader can
   * re-derive every label from the counts, but nothing tied the counts to specific bytes. This
   * closes it. Refetch a page from the Internet Archive, run it through the same gunzip-then-UTF-8
   * decode this pipeline does, hash it, and a match says the counts came from that page and not
   * from an edit.
   */
  sha256: string;

  // ---- old template: schema.org microdata inline on a server-rendered page ----------------
  /** `id="priceIP"` — the hidden input the old template carried the selling price in. */
  priceIP: number;
  /** `itemprop="price"`. */
  itempropPrice: number;
  /** `itemprop="name"`. */
  itempropName: number;
  /** `itemprop="availability"`. */
  itempropAvailability: number;
  /** `itemtype="http://schema.org/Product"` — the microdata scope. */
  microdataProduct: number;

  // ---- new template: schema.org in a JSON-LD script block --------------------------------
  /** `<script type="application/ld+json">` blocks, of any @type. */
  ldJsonBlocks: number;
  /** Of those, blocks declaring `"@type": "Product"`. */
  ldJsonProduct: number;
}

/** Which template one page is on, or why it could not be told. */
export type PageTemplate = 'old-microdata' | 'new-jsonld' | 'both' | 'neither';

/**
 * Which template one page is on.
 *
 * The two marker families were checked for mutual exclusivity on every page in the corpus, and
 * `both` exists precisely so that a page which breaks that assumption is *counted*, not quietly
 * folded into whichever side we preferred. `neither` catches a third, earlier template Croma ran
 * before the microdata rollout (see the README) and any capture Wayback stored as an error page.
 */
export function classifyPage(markers: PageMarkers): PageTemplate {
  // The price anchor is what the extractor is built on, so it — not the presence of any
  // microdata at all — is what decides that a page is on the old template.
  const old = markers.priceIP > 0 && markers.itempropPrice > 0;
  const fresh = markers.ldJsonProduct > 0;
  if (old && fresh) return 'both';
  if (old) return 'old-microdata';
  if (fresh) return 'new-jsonld';
  return 'neither';
}

/** Which template a whole month-bucket is on, or `mixed` when its pages disagree. */
export type BucketTemplate = 'old-microdata' | 'new-jsonld' | 'mixed';

/**
 * Share of a bucket's pages that must agree before the bucket gets a template.
 *
 * 0.9 rather than 1.0 because the Internet Archive occasionally stores an error page or a
 * redirect under a product URL, and one such capture should not disqualify a month whose other
 * 17 pages are unanimous. A bucket that cannot reach 0.9 either way is `mixed` and is dropped
 * from the scored series with its counts printed — the migration took years, so a genuinely
 * half-and-half month is a real thing to find and the honest move is to exclude it rather than
 * round it to whichever side helps.
 */
export const BUCKET_AGREEMENT = 0.9;

export interface BucketClassification {
  template: BucketTemplate;
  pages: number;
  oldPages: number;
  newPages: number;
  bothPages: number;
  neitherPages: number;
}

export function classifyBucket(
  markers: readonly PageMarkers[],
  agreement: number = BUCKET_AGREEMENT,
): BucketClassification {
  const counts = { old: 0, fresh: 0, both: 0, neither: 0 };
  for (const page of markers) {
    const template = classifyPage(page);
    if (template === 'old-microdata') counts.old += 1;
    else if (template === 'new-jsonld') counts.fresh += 1;
    else if (template === 'both') counts.both += 1;
    else counts.neither += 1;
  }

  const pages = markers.length;
  const template: BucketTemplate =
    pages > 0 && counts.old / pages >= agreement
      ? 'old-microdata'
      : pages > 0 && counts.fresh / pages >= agreement
        ? 'new-jsonld'
        : 'mixed';

  return {
    template,
    pages,
    oldPages: counts.old,
    newPages: counts.fresh,
    bothPages: counts.both,
    neitherPages: counts.neither,
  };
}

/**
 * The ground truth, in one line: **should a collector built on the old template fail here?**
 *
 * `true` exactly when the bucket is on the template that came *after* the one the extractor was
 * written against. Nothing about our extractor, our thresholds or our watchers enters this
 * decision — only which markers Croma's own bytes carry.
 */
export function expectBreak(template: BucketTemplate): boolean {
  return template === 'new-jsonld';
}

/** Counts the markers on one page of archived HTML. */
export function countMarkers(
  html: string,
  meta: { timestamp: string; url: string },
): PageMarkers {
  const ldBlocks = [...html.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((match) => match[1] ?? '');

  return {
    timestamp: meta.timestamp,
    url: meta.url,
    bytes: Buffer.byteLength(html, 'utf8'),
    sha256: createHash('sha256').update(html, 'utf8').digest('hex'),
    priceIP: occurrences(html, /\bid="priceIP"/g),
    itempropPrice: occurrences(html, /\bitemprop="price"/g),
    itempropName: occurrences(html, /\bitemprop="name"/g),
    itempropAvailability: occurrences(html, /\bitemprop="availability"/g),
    microdataProduct: occurrences(html, /\bitemtype="https?:\/\/schema\.org\/Product"/g),
    ldJsonBlocks: ldBlocks.length,
    ldJsonProduct: ldBlocks.filter((block) => /"@type"\s*:\s*"Product"/.test(block)).length,
  };
}

function occurrences(haystack: string, pattern: RegExp): number {
  return [...haystack.matchAll(pattern)].length;
}
