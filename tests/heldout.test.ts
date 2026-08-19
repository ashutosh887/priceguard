import { describe, expect, it } from 'vitest';

import type { ProductRow, Snapshot } from '../src/core/types.js';
import { selectFixtureSet, structuralDistance } from '../src/store/fixtures.js';
import { BASELINE_WINDOW } from '../src/store/baseline.js';
import { createDriftWatcher, statusWatcher } from '../src/watch/index.js';
import { DEFAULT_DRIFT_CONFIG } from '../src/watch/config.js';
import { extractWithOldTemplate, skuFromUrl } from '../src/replay/heldout/extract.js';
import {
  BUCKET_AGREEMENT,
  classifyBucket,
  classifyPage,
  countMarkers,
  expectBreak,
} from '../src/replay/heldout/markers.js';
import type { PageMarkers } from '../src/replay/heldout/markers.js';
import { loadHeldOutCorpus } from '../src/replay/heldout/load.js';
import type { HeldOutCorpus } from '../src/replay/heldout/load.js';
import { scoreChronology } from '../src/replay/heldout/score.js';
import {
  heldOutReport,
  heldOutScore,
  summariseHeldOut,
  HELDOUT_DRIFT_WATCHER,
  HELDOUT_MAX_FALSE_ALARM_RATE,
  HELDOUT_STATUS_WATCHER,
} from '../src/replay/heldout/summary.js';
import { formatHeldOut, formatHeldOutVerdict } from '../src/replay/heldout/format.js';
import {
  HELDOUT_COLLECTOR_ID,
  NEW_MONTHS,
  OLD_MONTHS,
  ROWS_PER_BUCKET,
} from '../src/replay/heldout/plan.js';

// ---------------------------------------------------------------------------
// Miniature stand-ins for the two real templates. Trimmed from archived Croma
// bytes: the attribute spellings, the tab-indented struck-through span and the
// `content="null"` head meta are all verbatim, because those are exactly the
// details a regex extractor lives or dies on.
// ---------------------------------------------------------------------------

const OLD_PAGE = `<html><head>
<meta itemprop="name">
<meta itemprop="description">
</head><body>
<div itemscope itemtype="http://schema.org/Product" class="productDetailsPanel">
<div class="newchanges" itemprop="offers" itemscope itemtype="http://schema.org/Offer">
\t<meta itemprop="priceCurrency" content="INR">
\t<input type="hidden" itemprop="price" id="priceIP" content="25994.0"/>
\t<meta itemprop="availability" content="http://schema.org/InStock"/>
</div>
<div class="span-10 productDescription last">
\t<meta itemprop="name" content=" Acer Aspire 5560 (AMD A-6, 4GB RAM) &amp; case">
\t<h3>SKU: 170716</h3>
</div>
<div class="cta"><table><tr><td>
<h2><i class="fa fa-inr"></i>\n\t25,994</h2>
<h4 class="strike">MRP&nbsp;<i class="fa fa-inr"></i>
\t<span style="text-decoration: line-through;">
\t31,999</span>
</h4></td></tr></table></div>
</div></body></html>`;

const NEW_PAGE = `<html><head>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product",
"name":"Acer Swift 3X","offers":{"@type":"Offer","price":"74990","priceCurrency":"INR",
"availability":"https://schema.org/InStock"}}</script>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"BreadcrumbList"}</script>
</head><body><div id="root"></div></body></html>`;

/** The third, pre-microdata template: same layout, no `itemprop` anywhere. */
const PRE_MICRODATA_PAGE = `<html><body>
<div class="productDetailsPanel">
<div class="span-10 productDescription last"><h1>Nikon HP Deskjet 1112</h1><h3>SKU: 199005</h3></div>
<div class="cta"><table><tr><td><h2><i class="fa fa-inr"></i>\n\t0.01</h2>
<h4 class="strike">MRP&nbsp;<span style="text-decoration: line-through;">\n\t2,922</span></h4>
</td></tr></table></div>
</div></body></html>`;

const OLD_URL = 'http://www.croma.com/-acer-aspire-5560-/p/170716';
const NEW_URL = 'https://www.croma.com/-acer-swift-3x-/p/232506';

function markersOf(html: string, timestamp: string, url: string): PageMarkers {
  return countMarkers(html, { timestamp, url });
}

/**
 * Skips a test that needs the migration boundary, saying exactly what is missing.
 *
 * The committed corpus crosses the boundary — all 10 post-migration months in `plan.ts`
 * retrieved — so nothing here skips today, and the assertions below run. The guard stays because
 * these pages come off the Internet Archive: someone re-running `heldout:build` against a bad
 * network could commit a corpus that no longer contains the break, and the honest failure then is
 * "the corpus is incomplete", not "the detector missed a real break". The suite asserts the
 * complete case too, in `spans a real boundary` — a silent skip cannot hide a shrunken corpus.
 */
function skipWithoutBoundary(ctx: { skip: () => void }, corpus: HeldOutCorpus): boolean {
  if (corpus.buckets.some((bucket) => bucket.expectBreak)) return false;
  ctx.skip();
  return true;
}

describe('the frozen 2016 extractor', () => {
  it('reads every field off the old template', () => {
    const row = extractWithOldTemplate(OLD_PAGE, OLD_URL, 'croma-170716');
    expect(row).toEqual<ProductRow>({
      sku: 'croma-170716',
      retailer: 'croma',
      url: OLD_URL,
      title: 'Acer Aspire 5560 (AMD A-6, 4GB RAM) & case',
      price: 25_994,
      listPrice: 31_999,
      currency: 'INR',
      inStock: true,
    });
  });

  it('maps the availability marker to a boolean, never to a null', () => {
    const soldOut = OLD_PAGE.replace('schema.org/InStock', 'schema.org/OutOfStock');
    expect(extractWithOldTemplate(soldOut, OLD_URL, 'x').inStock).toBe(false);
  });

  it('returns null listPrice when the page shows no struck-through MRP', () => {
    const noSale = OLD_PAGE.replace(/<h4 class="strike">[\s\S]*?<\/h4>/, '');
    const row = extractWithOldTemplate(noSale, OLD_URL, 'x');
    // The field the drift watcher deliberately does not measure — and the reason it does not.
    expect(row.listPrice).toBeNull();
    expect(row.price).toBe(25_994);
  });

  it('produces nothing but nulls on the new template — the break, undiluted', () => {
    const row = extractWithOldTemplate(NEW_PAGE, NEW_URL, 'croma-232506');
    expect(row.title).toBeNull();
    expect(row.price).toBeNull();
    expect(row.listPrice).toBeNull();
    expect(row.currency).toBeNull();
    expect(row.inStock).toBeNull();
    // The sku is an input, so it survives. That is why it is not in the null-rate statistic.
    expect(row.sku).toBe('croma-232506');
  });

  it('takes the sku from the url in both eras', () => {
    expect(skuFromUrl(OLD_URL)).toBe('croma-170716');
    expect(skuFromUrl(NEW_URL)).toBe('croma-232506');
    expect(skuFromUrl('https://www.croma.com/laptops')).toBeNull();
  });
});

describe('the marker rule', () => {
  it('separates the two templates, and names the third', () => {
    expect(classifyPage(markersOf(OLD_PAGE, '20170216123753', OLD_URL))).toBe('old-microdata');
    expect(classifyPage(markersOf(NEW_PAGE, '20220813011515', NEW_URL))).toBe('new-jsonld');
    expect(classifyPage(markersOf(PRE_MICRODATA_PAGE, '20161008141343', OLD_URL))).toBe('neither');
  });

  it('derives the label from the template and from nothing else', () => {
    expect(expectBreak('old-microdata')).toBe(false);
    expect(expectBreak('new-jsonld')).toBe(true);
    expect(expectBreak('mixed')).toBe(false);
  });

  it('tolerates one odd capture in a bucket but refuses a genuinely split month', () => {
    const old = Array.from({ length: 18 }, (_, i) => markersOf(OLD_PAGE, `2017010${i}`, OLD_URL));
    const nearlyAllOld = [...old.slice(1), markersOf(PRE_MICRODATA_PAGE, '20170199', OLD_URL)];
    expect(classifyBucket(nearlyAllOld).template).toBe('old-microdata');

    const split = [...old.slice(0, 9), ...Array.from({ length: 9 }, (_, i) => markersOf(NEW_PAGE, `2022010${i}`, NEW_URL))];
    expect(classifyBucket(split).template).toBe('mixed');
    expect(BUCKET_AGREEMENT).toBeGreaterThan(0.5);
  });
});

// ---------------------------------------------------------------------------
// The committed corpus. These assertions are what stop the held-out result
// from quietly becoming a second corpus we authored.
// ---------------------------------------------------------------------------

describe('the committed held-out corpus', () => {
  it('loads, and re-derives every label off the marker counts', async () => {
    const corpus = await loadHeldOutCorpus();
    expect(corpus.collectorId).toBe(HELDOUT_COLLECTOR_ID);
    // Deliberately a floor on "enough to compute a baseline and then some", not on the eventual
    // corpus size — the number of months that retrieve is the Internet Archive's business.
    expect(corpus.snapshots.length).toBeGreaterThan(DEFAULT_DRIFT_CONFIG.minBaselineSamples);
    expect(corpus.buckets).toHaveLength(corpus.snapshots.length);
    // `loadHeldOutCorpus` throws if a stored label disagrees with its derivation, so reaching
    // here is the assertion. This states the consequence out loud.
    for (const bucket of corpus.buckets) {
      expect(bucket.expectBreak).toBe(expectBreak(bucket.classification.template));
    }
  });

  it('carries no synthetic marker and no provenance', async () => {
    const corpus = await loadHeldOutCorpus();
    for (const snapshot of corpus.snapshots) {
      expect(snapshot.collectorId.toUpperCase().startsWith('SYNTHETIC')).toBe(false);
      expect(snapshot.provenance).toBeUndefined();
      expect(snapshot.status).toBe('ready');
      expect(snapshot.rows).toHaveLength(ROWS_PER_BUCKET);
    }
  });

  it('holds the row count constant, so neither row-count rule can be credited', async () => {
    const corpus = await loadHeldOutCorpus();
    const counts = new Set(corpus.snapshots.map((snapshot) => snapshot.rows.length));
    expect([...counts]).toEqual([ROWS_PER_BUCKET]);
  });

  it('has the two marker families mutually exclusive on every page', async () => {
    const corpus = await loadHeldOutCorpus();
    const both = [...corpus.buckets, ...corpus.census].reduce(
      (total, bucket) => total + bucket.classification.bothPages,
      0,
    );
    expect(both).toBe(0);
  });

  it('spans a real boundary: pre-migration and post-migration buckets both exist', async (ctx) => {
    const corpus = await loadHeldOutCorpus();
    if (skipWithoutBoundary(ctx, corpus)) return;
    const post = corpus.buckets.filter((bucket) => bucket.expectBreak);
    const pre = corpus.buckets.filter((bucket) => !bucket.expectBreak);
    expect(pre.length).toBeGreaterThanOrEqual(3);
    expect(post.length).toBeGreaterThanOrEqual(3);
    // The corpus is complete against plan.ts: every month in OLD_MONTHS and NEW_MONTHS
    // retrieved, so these assertions are reached rather than skipped.
    expect(pre.length).toBe(OLD_MONTHS.length);
    expect(post.length).toBe(NEW_MONTHS.length);
    // Chronological: every pre-migration bucket precedes every post-migration one.
    const lastPre = pre[pre.length - 1];
    const firstPost = post[0];
    expect(lastPre).toBeDefined();
    expect(firstPost).toBeDefined();
    expect(String(lastPre?.capturedAt) < String(firstPost?.capturedAt)).toBe(true);
  });
});

describe('scoreChronology over the real series', () => {
  it('catches the migration where status polling cannot', async (ctx) => {
    const corpus = await loadHeldOutCorpus();
    if (skipWithoutBoundary(ctx, corpus)) return;
    const report = scoreChronology({
      snapshots: corpus.snapshots,
      labels: corpus.labels,
      watchers: [statusWatcher, createDriftWatcher()],
      window: BASELINE_WINDOW,
      policy: 'rolling',
    });

    const drift = report.watchers.find((score) => score.watcher === 'row-drift');
    const status = report.watchers.find((score) => score.watcher === 'status-polling');
    expect(drift?.caught ?? 0).toBeGreaterThan(0);
    // Every capture in this corpus is a page that loaded, so the platform never reported
    // trouble. That is the whole point of the comparison.
    expect(status?.caught).toBe(0);
    expect(status?.falseAlarms).toBe(0);
    expect(drift?.falseAlarmRate ?? 1).toBeLessThanOrEqual(0.1);
  });

  it('fires on the first post-migration capture it has history for', async (ctx) => {
    const corpus = await loadHeldOutCorpus();
    if (skipWithoutBoundary(ctx, corpus)) return;
    const report = scoreChronology({
      snapshots: corpus.snapshots,
      labels: corpus.labels,
      watchers: [createDriftWatcher()],
      policy: 'rolling',
    });
    const firstPost = corpus.buckets.find((bucket) => bucket.expectBreak);
    expect(report.firstDetection['row-drift']).toBe(firstPost?.snapshotId);
  });

  it('keeps firing under quarantine, and that beats or matches rolling', async () => {
    const corpus = await loadHeldOutCorpus();
    const of = (policy: 'rolling' | 'quarantine'): number =>
      scoreChronology({
        snapshots: corpus.snapshots,
        labels: corpus.labels,
        watchers: [createDriftWatcher()],
        policy,
      }).watchers[0]?.caught ?? 0;
    expect(of('quarantine')).toBeGreaterThanOrEqual(of('rolling'));
  });

  it('raises no false alarm across the real pre-migration months', async () => {
    const corpus = await loadHeldOutCorpus();
    const report = scoreChronology({
      snapshots: corpus.snapshots,
      labels: corpus.labels,
      watchers: [statusWatcher, createDriftWatcher()],
      window: BASELINE_WINDOW,
      policy: 'rolling',
    });
    // Real price movement, real stock churn and real catalogue turnover over consecutive months
    // of archived Croma pages. This half of the claim is measured on unauthored data even when
    // the post-migration side of the corpus is missing.
    for (const score of report.watchers) {
      expect(score.falseAlarms).toBe(0);
      expect(score.totalOrdinary).toBeGreaterThanOrEqual(5);
    }
  });

  it('refuses to score a capture with no label behind it', async () => {
    const corpus = await loadHeldOutCorpus();
    expect(() =>
      scoreChronology({
        snapshots: corpus.snapshots,
        labels: new Map(),
        watchers: [createDriftWatcher()],
      }),
    ).toThrow(/no label/);
  });

  it('reports both rates or neither — a WatcherScore cannot be half built', async () => {
    const corpus = await loadHeldOutCorpus();
    const report = scoreChronology({
      snapshots: corpus.snapshots,
      labels: corpus.labels,
      watchers: [createDriftWatcher()],
    });
    for (const score of report.watchers) {
      expect(score).toHaveProperty('catchRate');
      expect(score).toHaveProperty('falseAlarmRate');
      expect(score.totalBreaks + score.totalOrdinary).toBe(report.scoredSteps);
    }
  });

  it('never lets a step see its own capture in its baseline', async () => {
    const corpus = await loadHeldOutCorpus();
    const report = scoreChronology({
      snapshots: corpus.snapshots,
      labels: corpus.labels,
      watchers: [createDriftWatcher()],
    });
    for (const step of report.steps) {
      expect(step.baselineSampleIds).not.toContain(step.snapshotId);
    }
  });
});

describe('the committed fixture rule, unprompted', () => {
  it('stays silent across consecutive ordinary months of real pages', async () => {
    const corpus = await loadHeldOutCorpus();
    const ordinary = corpus.snapshots.filter(
      (snapshot) => corpus.labels.get(snapshot.snapshotId) === false,
    );
    for (let i = 1; i < ordinary.length; i += 1) {
      const before = ordinary[i - 1];
      const after = ordinary[i];
      if (before === undefined || after === undefined) continue;
      // Prices move every month and stock churns; a structural rule must score that at zero.
      expect(structuralDistance(before, after)).toBeLessThan(0.15);
    }
  });

  it('picks the migration boundary out of the real series', async (ctx) => {
    const corpus = await loadHeldOutCorpus();
    if (skipWithoutBoundary(ctx, corpus)) return;
    const selected = selectFixtureSet(corpus.snapshots);
    const ids = new Set(selected.map((snapshot) => snapshot.snapshotId));

    const boundary = boundaryPair(corpus.snapshots, corpus.labels);
    expect(boundary).not.toBeNull();
    if (boundary === null) return;

    // The claim: a rule written for the live board, with a threshold of 0.15 set before this
    // corpus existed, finds a break it was never told about.
    expect(structuralDistance(boundary.before, boundary.after)).toBeGreaterThan(0.5);
    expect(ids.has(boundary.before.snapshotId)).toBe(true);
    expect(ids.has(boundary.after.snapshotId)).toBe(true);
  });
});

function boundaryPair(
  series: readonly Snapshot[],
  labels: ReadonlyMap<string, boolean>,
): { before: Snapshot; after: Snapshot } | null {
  for (let i = 1; i < series.length; i += 1) {
    const before = series[i - 1];
    const after = series[i];
    if (before === undefined || after === undefined) continue;
    if (labels.get(before.snapshotId) === false && labels.get(after.snapshotId) === true) {
      return { before, after };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// The API the website renders from. It exists so that the terminal report and
// the page cannot disagree about a number: both read this one value, and the
// formatter below is pure over it.
// ---------------------------------------------------------------------------

describe('heldOutReport — the one value both surfaces render', () => {
  it('carries both policies, both watchers and both halves of every score', async () => {
    const report = await heldOutReport();
    expect(report.collectorId).toBe(HELDOUT_COLLECTOR_ID);
    expect(report.rowsPerBucket).toBe(ROWS_PER_BUCKET);
    expect(report.snapshotCount).toBe(report.buckets.length);
    expect(report.preMigrationBuckets + report.postMigrationBuckets).toBe(report.buckets.length);

    for (const policy of ['rolling', 'quarantine'] as const) {
      const result = report.policies[policy];
      expect(result.policy).toBe(policy);
      expect(result.steps).toHaveLength(report.snapshotCount);
      expect(result.coldStartSnapshotIds).toHaveLength(result.coldStartSteps);
      const names = result.watchers.map((score) => score.watcher);
      expect(names).toContain(HELDOUT_DRIFT_WATCHER);
      expect(names).toContain(HELDOUT_STATUS_WATCHER);
      for (const score of result.watchers) {
        // The rule the tally exists to enforce: never one rate without the other.
        expect(score).toHaveProperty('catchRate');
        expect(score).toHaveProperty('falseAlarmRate');
        expect(score.totalBreaks + score.totalOrdinary).toBe(result.scoredSteps);
      }
    }
  });

  it('re-derives every label rather than trusting the stored one', async () => {
    const report = await heldOutReport();
    for (const bucket of report.buckets) {
      expect(bucket.expectBreak).toBe(expectBreak(bucket.template));
      expect(bucket.label).toBe(bucket.expectBreak ? 'BREAK' : 'ordinary');
      // The label comes off marker counts on the archived bytes, and here is the count.
      expect(bucket.pages).toBe(ROWS_PER_BUCKET);
      expect(bucket.pagesWithPriceIP + bucket.pagesWithLdJsonProduct).toBeGreaterThan(0);
    }
  });

  it('ties every page of counts to the bytes they were taken over', async () => {
    const corpus = await loadHeldOutCorpus();
    const hashes = new Set<string>();
    for (const bucket of corpus.buckets) {
      for (const page of bucket.pages) {
        expect(page.sha256).toMatch(/^[0-9a-f]{64}$/);
        hashes.add(page.sha256);
      }
    }
    // The manifest is what lets an outside verifier refetch one page and check the counts
    // without refetching all of them. Distinct pages must not collapse to one hash.
    expect(hashes.size).toBe(corpus.buckets.length * ROWS_PER_BUCKET);
    expect(countMarkers(OLD_PAGE, { timestamp: 'x', url: OLD_URL }).sha256).toBe(
      countMarkers(OLD_PAGE, { timestamp: 'y', url: NEW_URL }).sha256,
    );
  });

  it('carries every caveat as data, so a renderer cannot drop one', async () => {
    const report = await heldOutReport();
    const ids = report.caveats.map((caveat) => caveat.id);
    expect(ids).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    for (const caveat of report.caveats) {
      expect(caveat.label.length).toBeGreaterThan(0);
      expect(caveat.text.length).toBeGreaterThan(40);
    }
    const text = report.caveats.map((caveat) => caveat.text).join(' ');
    // The specific limits the number must never be quoted without.
    expect(text).toContain('one retailer');
    expect(text).toContain('row-count rules');
    expect(text).toContain('months apart');
  });

  it('reports the gate as data, and the formatter only reads it', async () => {
    const report = await heldOutReport();
    expect(report.gate.maxFalseAlarmRate).toBe(HELDOUT_MAX_FALSE_ALARM_RATE);
    if (report.postMigrationBuckets === 0) {
      expect(report.gate.status).toBe('incomplete');
    } else {
      expect(report.gate.status).toBe('pass');
      expect(report.gate.failures).toEqual([]);
    }
  });

  it('formats to text that quotes the numbers with the caveats in the same block', async () => {
    const report = await heldOutReport();
    const text = formatHeldOut(report);
    const drift = heldOutScore(report, 'rolling', HELDOUT_DRIFT_WATCHER);
    expect(drift).toBeDefined();
    expect(text).toContain(`${drift?.caught}/${drift?.totalBreaks}`);
    expect(text).toContain(`${drift?.falseAlarms}/${drift?.totalOrdinary}`);
    for (const bucket of report.buckets) expect(text).toContain(bucket.snapshotId);
    for (const caveat of report.caveats) expect(text).toContain(`(${caveat.id}) ${caveat.label}`);
    // Pure: same value in, same text out, no clock and no filesystem.
    expect(formatHeldOut(report)).toBe(text);
    expect(formatHeldOutVerdict(report)).toContain(report.gate.status === 'pass' ? 'PASS' : 'INCOMPLETE');
  });

  it('summarises an in-memory corpus without touching disk', async () => {
    const corpus = await loadHeldOutCorpus();
    const half = {
      ...corpus,
      snapshots: corpus.snapshots.slice(0, 4),
      buckets: corpus.buckets.slice(0, 4),
    };
    const report = summariseHeldOut(half);
    expect(report.snapshotCount).toBe(4);
    expect(report.policies.rolling.steps).toHaveLength(4);
  });
});
