# fixtures/heldout — a break nobody on this team authored

Every other number in this repository is measured against a break **we wrote**. The mutation
catalogue in `src/replay/mutations.ts` is honest about that — the corpus is labelled synthetic in
three places — but it leaves one objection standing, and it is the right objection:

> the team produced both the fixtures and the measurement.

This directory is the answer. It holds a chronological series of Croma's own product pages, taken
from the Internet Archive, spanning a **real platform migration that Croma performed** and that
nobody here had any hand in. The ground-truth label is *counted out of the archived HTML*, not
assigned by a person.

It costs **zero Bright Data credits**. The detector reads extracted rows, never live pages, so a
break event only needs stored JSON — and these rows were extracted once, offline, from bytes the
Internet Archive already had.

## What is in here, and what it measured

**22 pseudo-runs, 18 rows each, 396 rows** — 12 pre-migration months (2016-11 → 2017-12) and 10
post-migration months (2022-01 → 2025-05). Every month in `plan.ts` retrieved; nothing was dropped.
Regenerate the score with `npm run heldout`:

| Watcher | Breaks caught · rolling | Breaks caught · quarantine | False alarms | First detection |
|---|---|---|---|---|
| `status-polling` | 0/10 | 0/10 | 0/9 | never |
| `row-drift` | **6/10** | **10/10** | **0/9** | `wayback-2022-01` |

Status polling catches nothing here because every one of these captures is a page that loaded: the
platform never reported trouble. That is the whole comparison.

The gap between the policies is the finding the corpus grew into. Under `rolling` — the shipped
baseline, nobody healing anything — the six broken months walk into the 7-capture window behind the
detector, the baseline null rate climbs 0.8% → 72%, and the rule goes quiet from `wayback-2025-01`
onward. Under `quarantine`, where a capture the watcher fired on never enters a later baseline, it
stays on all ten. **A detector nobody acts on stops being a detector, and here is the number.**

Nine of the twelve pre-migration months are scored: the first three are cold start, because the
rolling window needs three priors before the null-rate rules run at all. Read the numbers with the
caveats at the bottom of this file — `npm run heldout` prints them in the same paragraph as the
numbers so the quotable sentence is the honest one.

**`selectFixtureSet` found the boundary unprompted.** The fixture-selection rule committed for the
live board — structural distance over the presence grid, threshold 0.15, written before this corpus
existed and never shown it — scored `wayback-2017-12 → wayback-2022-01` at **1.000** and selected
exactly those 2 captures out of 22. The other 20 consecutive real months, with real price movement
and real stock churn, scored below the threshold. A rule that finds a real break it was never told
about, and stays silent on real ordinary trading, is a better answer to "you picked your own
fixtures" than any sentence.

All 22 months in the plan are present. Retrieval is a network fact rather than a property of the
plan, so a rebuild can shift which 18 pages a month contributes — a candidate that 503'd on one run
retrieves on the next, and the first 18 that retrieve are the bucket. `npm run heldout:build` prints
every month it drops and why; this build dropped none.

---

## What the migration was

Croma's product pages carried schema.org data inline as **microdata** on a server-rendered page:

```html
<div itemscope itemtype="http://schema.org/Product" class="productDetailsPanel">
  <div class="newchanges" itemprop="offers" itemscope itemtype="http://schema.org/Offer">
    <meta itemprop="priceCurrency" content="INR">
    <input type="hidden" itemprop="price" id="priceIP" content="25994.0"/>
    <meta itemprop="availability" content="http://schema.org/InStock"/>
```

Modern Croma pages carry the same information as a **JSON-LD block** and no microdata at all:

```html
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product", ...}</script>
```

The two are mutually exclusive on every page in this corpus — `bothPages` sums to 0 across every
bucket, which `tests/heldout.test.ts` asserts rather than claims.

## The extractor, and the direction it runs

`src/replay/heldout/extract.ts` is a collector frozen to the **old** template. Its five selectors
were read off archived pages from late 2016 and February 2017 and nothing else:

| Field | Selector |
|---|---|
| `title` | `div.productDescription meta[itemprop=name]` → `content` |
| `price` | `input#priceIP[itemprop=price]` → `content` |
| `listPrice` | `h4.strike span[style*=line-through]` → text |
| `currency` | `meta[itemprop=priceCurrency]` → `content` |
| `inStock` | `meta[itemprop=availability]` → `content` |

It is run **forward in time** — the old extractor over the new pages. That is the only direction
that models the honest failure: *a collector built in 2016 that Croma's migration broke.* Running
a modern extractor backwards over 2016 pages would produce the same nulls and none of the meaning,
because nobody's collector was ever built against a page that did not exist yet.

The extraction is regex over the raw bytes rather than a DOM parse, deliberately: a parser would
repair the malformed markup on both sides of the boundary and could hand the old selectors a
second chance they never had in production.

## How the label is derived — mechanically, and re-derived on every read

`src/replay/heldout/markers.ts` counts markers over each page's archived HTML:

* **old template** — `id="priceIP"` **and** `itemprop="price"` both present
* **new template** — a `<script type="application/ld+json">` block declaring `"@type": "Product"`

A page is `old-microdata`, `new-jsonld`, `both`, or `neither`. A bucket takes a template when
**≥ 90%** of its pages agree (`BUCKET_AGREEMENT`); a bucket that cannot reach that either way is
`mixed` and is **dropped from the scored series**, because a capture with no unambiguous label must
not be scored. Then:

```ts
expectBreak(template) === (template === 'new-jsonld')
```

That is the whole rule. `markers.json` in this directory commits the **raw per-page counts** and each page's **sha256**, so
anyone can re-derive every label — and, by refetching a single page, check that the counts were
taken over those exact bytes rather than edited. The hash is over the HTML as this pipeline decodes
it: gunzip if the gzip magic number is there, then UTF-8. `loadHeldOutCorpus` recomputes each label from those counts and
**asserts** the stored `expectBreak` against the derivation — hand-editing a label in the JSON
fails loudly instead of quietly moving a number.

`markers.json` also commits a `census` block: the pre-microdata months, sampled and counted but
never scored. Croma ran a *third*, earlier template — same visual layout, no `itemprop` anywhere —
and the census is why "the old era starts in 2016-11" is a number a reader can check rather than a
sentence they have to accept.

## How the pages were chosen

Nothing was chosen by looking at an extraction result. The rule is in `src/replay/heldout/plan.ts`:

1. Two CDX inventories are committed under `inventory/` — 4,000 distinct Croma PDP URLs per era,
   from `http://web.archive.org/cdx/search/cdx` with
   `filter=statuscode:200`, `filter=urlkey:.*/p/[0-9]+$`, `collapse=urlkey`,
   `from`/`to` of `2015`/`2018` and `2022`/`2026`. They are committed so that reproducing this
   never touches the CDX API, which is brutally rate-limited.
2. **Pre-migration months:** every month from 2016-11 through 2017-12 with ≥ 25 captures in the
   inventory. **Post-migration months:** every month from 2022 on with ≥ 100 captures (the 2022+
   inventory is far denser, and 100 still leaves ten months across four years).
3. Within a month, captures are sorted by `(timestamp, url)` and the first 30 are the candidates.
4. The first **18** that retrieve and carry a distinct product id become the bucket. A month that
   cannot reach 18 is dropped and printed — the criterion is *retrieval*, never content, and the
   build has not looked at a single extracted field by the time it decides.

Pages are fetched as `http://web.archive.org/web/<timestamp>id_/<url>`. The `id_` form returns the
**original** bytes and Croma served them gzipped while Wayback drops the `Content-Encoding` header,
so the gzip magic number decides — trusting the header is how an earlier attempt at this concluded,
wrongly, that the archived pages were empty.

```bash
npm run heldout:build -- --cache .wayback-cache   # re-derive; re-fetches only what is missing
npm run heldout                                   # score it, offline, zero credits
```

## Why every bucket has exactly 18 rows

This is a measurement decision, not a convenience, and it is the second caveat below made
structural.

Wayback's capture dates are irregular. A month the Internet Archive crawled Croma hard would
produce a fat bucket and a quiet month a thin one — so a row count bucketed this way measures the
*archive's crawl schedule*, not the retailer's site. The drift watcher has two rules that read row
counts (whole-run collapse, and per-group collapse) and both would be reading that noise as signal.
Fixing every bucket at 18 rows takes them off the table entirely: they **cannot** fire, so they
cannot be credited. What is left is the null-rate / field-presence signal, which is the only thing
this corpus can honestly measure.

## Every caveat the number has to carry

Stated here and printed by `npm run heldout` in the same paragraph as the numbers themselves, so
the quotable sentence is the honest one:

**(a) One retailer, one event.** Croma only, and one migration. Nothing here says anything about
Reliance Digital or Vijay Sales, or about retailers in general — and with 10 breaks against 9
ordinary months, one bucket either way moves every rate visibly.

**(b) Null-rate signal only.** Row-count drift is not honestly measurable here, for the reason
above: bucketing irregular Wayback captures by month makes row count a function of the Internet
Archive's crawl schedule rather than the site. Both row-count rules are structurally unable to
fire on this corpus.

**(c) A migration, not an overnight redesign.** Croma took years to cross this boundary. The
buckets straddling it are months apart, not one night apart, and the post-migration months are not
contiguous. A 2018–2021 gap sits in the middle that neither CDX inventory covers, so the exact
migration night is unidentifiable from the archive and this corpus does not pretend otherwise. A
nightly collector would have met the break once, on that night.

**(c2) The easiest break shape there is.** The migration nulls all five extracted fields on 18 of 18
rows: maximal magnitude, not a graded one. A selector that half-broke, or broke on a third of the
catalogue, would be a harder test and this corpus does not contain one. Nor is the
value-plausibility watcher scored here at all — it needs several retailers pricing one SKU, and this
is one retailer.

**(d) We still wrote the extractor.** The *pages* and the *layout change* are what nobody here
authored, and that is the part that matters — but the selectors are ours, chosen from archived
2016/2017 markup. A different 2016 author might have anchored on different nodes.

Two more, smaller, for completeness:

* Each bucket is a **different sample of PDPs**, not a fixed SKU panel followed through time. The
  CDX inventory is collapsed by `urlkey`, so each URL appears once; no URL is archived in every
  month. Field *presence* is unaffected — a null is a null whichever SKU it came from — but this is
  not the same shape as a nightly run over a fixed seed list.
* `capturedAt` on each pseudo-run is the **first of its month at 00:00Z**, a synthetic timestamp
  that makes the series sort chronologically. The real Wayback timestamps the bucket spans are in
  `markers.json` as `firstCapture` / `lastCapture`.

## What is NOT here

No Bright Data collector ran, so `job.pageLoads` is `null` on every capture rather than a number
we invented. `provenance` is **absent** on every capture, and that is load-bearing rather than
incidental: `provenance` present is the marker for a snapshot the mutation harness manufactured,
and it is what bars a capture from every baseline. These pages are not ours, so they do not carry
it.

The collector id is `WAYBACK-CROMA`. It deliberately does **not** begin with `SYNTHETIC`, because
`isSyntheticCollectorId` would then stamp the honesty banner across a report about real pages.
