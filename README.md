# PriceGuard

A category buyer sets tomorrow's laptop prices at 09:00, off three competitor sites that were
scraped overnight.

Last night one of those retailers redesigned a page. The scraper reported success and returned
nothing. Nothing in the pipeline objected, because a broken scraper and a healthy one look identical
from the outside. Job status `ready`. Row count on its usual number. Not one error. The prices go
live wrong.

**PriceGuard is the part that notices.** It reads the extracted rows instead of the job status. When
the rows say the collector is broken, it repairs the collector in place, and the collector id is the
same before and after.

On 396 real archived pages spanning a retailer's platform migration that nobody here staged, it
caught 10 of the 10 breaks when someone acted on the first alert, and 6 of 10 when nobody did and
the broken pages became the new normal. It raised no false alarms across 9 ordinary months. The job
status caught none of the 10. `npm run heldout` reproduces that table from a fresh clone, offline,
with no API key and zero credits, and prints every caveat it is quoted with.

[**Live board →**](https://trypriceguard.vercel.app) · [What it does](#what-it-does) · [Quickstart](#quickstart) · [How it works](#the-mechanism) · [The real number](#the-number) · [What it misses](#what-this-does-not-catch-and-how-we-know)

---

## The problem

Silence is the whole difficulty. A selector moves. A page starts serving a placeholder. A field
description says *"digits only"* and eats a decimal point. The run still comes back with a full row
count, no nulls, and every value wrong by two orders of magnitude. There is nothing for a pipeline
to object to.

Bright Data ships self-healing for scrapers, and it works. What it does not ship is the part that
notices. Their CLI says so in as many words:

> **"You are the detector.** The CLI never decides on its own that a scraper is broken — you
> inspect the run output and decide."
>
> Source: `@brightdata/cli@0.3.5`, `README.md`, the `scraper heal` section. Check it yourself with
> `npx -p @brightdata/cli@0.3.5 bdata scraper heal --help`.

Healing is a refactor assistant that runs *after* a human has already noticed. **PriceGuard is the
half that notices.**

## What it does

- **Detects** breaks by measuring the extracted rows rather than trusting the job status. It counts
  rows overall and per source, and the per-field null rate against that collector's own recent
  history. The case with no history at all counts too: zero rows on a run the platform called
  `ready`.
- **Corroborates across sources** to catch values that are complete, plausible and wrong. Three
  retailers price the same laptop, so one of them disagreeing by two orders of magnitude is an
  extraction fault, not a price move. Rows byte-identical to last night's are a cached template,
  which only comparing the prior *rows* can see.
- **Repairs in place.** It builds a heal prompt out of the drift evidence, shows the proposed
  template at an approval gate, and verifies the re-run. The collector id never changes.
- **Works on any collector**, not just this board. The rules count rows and nulls; they have no
  opinion about rupees. A second domain is proven through the same unmodified watcher in
  [`tests/pluggable.test.ts`](tests/pluggable.test.ts).

The product it protects is a morning price board: one row per laptop SKU, competitor prices across
three Indian retailers, and a per-cell last-confirmed timestamp so a stale price is *visibly* stale
rather than silently wrong. **The monitor is the invisible engine; the artifact is a price row a
buyer acts on.**

## Quickstart

No API key, no network, no credits. Everything below runs from a fresh clone.

```bash
git clone https://github.com/ashutosh887/priceguard && cd priceguard
npm install

npm run heldout                               # the real number: archived Croma pages, a real migration
npm run replay                                # the staged harness: 17 conditions, three watchers
npm run board -- --root fixtures/live         # the real board, from committed captures
npm run watch:once -- --break rows-halved     # stage a break, watch one watcher sleep through it
npm run watch:once -- --help                  # all 17 failure shapes you can stage
npm test                                      # 967 tests
```

Run them one at a time. `watch:once --break` exits 1 by design, because a staged break *should*
fire the watcher, so chaining these with `&&` stops there. Most commands take `--help`. The two that
spend Bright Data credits are dry by default and print the cost first.

## The break that started this

The first real run of a freshly generated collector, against a page listing ₹1,39,399:

```
capture 2026-08-18T19:00:14Z · collector c_msz0s7tt1xi6d8igif · status: ready

  MacBook Air M5 13" 16GB/512GB     page shows ₹1,39,399     row says   13939900
  HP Victus 15-fa2316TX             page shows    ₹90,990    row says    9099000

  19 of 19 rows · zero nulls · no error code · every price 100x too large
```

`offers.price` is the string `"139399.00"`, and the collector description we wrote said *"digits
only"*, which ate the decimal point along with the currency symbol.

**Three signals were available. All three were correct and all three were useless.** Status
`ready`; row count 19 of 19, exactly on baseline; null rate 0%. Nineteen confident, complete rows,
every one wrong by two orders of magnitude, heading for a board someone prices against at 09:00.

## The board

21 laptop SKUs × 3 Indian retailers, 59 real prices from three Scraper Studio collectors, every
cell carrying the time it was last *confirmed*, so a stale price is visibly stale rather than
silently wrong. Four cells are blank because the SKU genuinely is not in that catalogue, and the
board says that differently from "we tried and got nothing".

```
SKU                                   Croma        Reliance Digital   Vijay Sales
HP HyperX OMEN 15-ga0005TX          ₹1,89,990         ₹1,73,990        ₹1,75,990
MacBook Air M5 13" 16GB/1TB         ₹1,72,990         ₹1,72,879        ₹1,85,900
Lenovo LOQ 15IAX9 i5 16GB/512GB       ₹89,990           ₹74,990          ₹91,999
```

₹16,000 between the cheapest and dearest listing of the HP HyperX OMEN, one evening, and ₹17,009
across the Lenovo LOQ on the row below it. Measured, not illustrated: `npm run board -- --root fixtures/live`, which reads the three unedited captures
committed at [`fixtures/live/`](fixtures/live/) and needs no key, no network and no import step.

## The repair, as it really ran

```
19:07  scraper heal c_msz0s7tt1xi6d8igif "<597 chars: observed value, expected value, cause —
       and 'do not hard-code a divide by 100, some pages carry no decimal part'>"
       → awaiting_approval. The CLI stops and hands back what it proposes:
         preview_result {"price":172879,"list_price":185900,"currency":"INR", …}
         diff_summary   "proposed template has 1 step(s) — review at view_url"
19:10  scraper approve c_msz0s7tt1xi6d8igif --auto-save
       → done · completed_steps ends … user_approval, save_new_template
19:10  verify re-run: 19/19 rows, none above ₹10,00,000, low ₹74,990, high ₹2,36,999, and
       ₹1,39,399 matching to the rupee what we independently recorded off that page.
       Collector id unchanged through heal, approve and verify.
```

Both sides are committed unedited as `examples/reliance-digital-capture-BEFORE-HEAL.json` and
`examples/reliance-digital-capture.json`: same collector, ten minutes apart, one heal between.
Stopping at the gate is a choice. `--auto-approve` works, but the shipped CLI attaches
`preview_result` and `diff_summary` *only* while the status is `awaiting_approval`. There is no
auto-approve-but-show-me; the gate is the only place the platform tells you what it did. And
`--auto-save` persists the template, so approving without it leaves the verify run measuring code
you did not heal.

## The mechanism

The detector reads **the extracted rows**, not the job status: row count (overall and per retailer)
and per-field null rate on `title`, `price`, `currency`, `inStock`, against a rolling baseline of
that collector's own recent captures. It also covers the case that needs no history at all, which is
the whole point: **zero rows on a `ready` snapshot**. Bright Data returns `[]` for *no rows* and for
*expired snapshot*, indistinguishably, and neither raises a job error.

Every threshold lives in [`src/watch/config.ts`](src/watch/config.ts) with its argument beside it.
The drift watcher is a strict superset of the status poller. Both read `failed`, `expired` and
`errorCode` through the same function, so adopting it cannot lose you a break the naive one would
catch. Baselines live in our own store, never Bright Data's history API: the platform deletes batch
results after 16 days and judging runs into September. Every raw envelope hits disk **before a byte
is parsed**, which is why a parser bug on the first live capture cost zero credits. And
`evaluate(snapshot, baseline)` is pure. No I/O, no clock, no filesystem. So the same code runs at
02:14 and over hundreds of staged breaks in a second.

## Any collector, not just this board

The rules were never about prices. `rowCountFloor` counts rows, the null-rate rule counts nulls, and
neither has an opinion about rupees. What tied the watcher to this board was vocabulary: a closed
retailer union, a frozen field list, a literal `row.retailer` read. That vocabulary now lives in a
[`DriftSchema`](src/core/schema.ts), which holds the grouping key, the fields, which fields are
*absent-as-information* rather than *absent-as-failure*, and the sentence naming what a reader loses
when a group goes blank. A domain projects its rows into a neutral shape; the watcher measures that
and never learns the domain.

The proof is not this paragraph. [`tests/pluggable.test.ts`](tests/pluggable.test.ts) runs **job
postings**, a row shape with no price, no currency and no stock field, through the *same
unmodified* `createDriftWatcher` and `computeBaseline` the price board uses. All four rules fire,
and the optional-field rule generalises: `salaryMonthlyMin` going null across the catalogue stays
correctly quiet, exactly as `listPrice` does here, because most Indian employers decline to publish
one. If a change ever makes that test need a line altered inside `src/watch/`,
the separation has stopped being real. That is why it is a test and not a claim.

And it is reachable without a fork, because a `DriftSchema` is also a JSON file (abridged):

```json
{ "name": "job-board", "groupLabel": "board", "groups": ["cutshort", "shine", "apna"],
  "fields": ["title", "company", "salaryMonthlyMin"], "optionalFields": ["salaryMonthlyMin"],
  "blankGroupConsequence": "that board contributes nothing to the shortlist",
  "project": { "group": "board",
    "fields": { "title": "title", "company": "company", "salaryMonthlyMin": "offers.salary" } } }
```

```bash
npm run watch:once -- --schema schemas/job-board.json
```

Names and dotted paths, nothing else. Paths, because real Bright Data rows nest (`input.url`).
Nothing else, because an expression language in a config file is a program nobody reviews. Both
built-in domains ship as files in [`schemas/`](schemas/), and a test scores
`schemas/price-board.json` against the hard-coded `PRICE_BOARD_SCHEMA` across the whole break
catalogue, so the format cannot drift from the code. [`schemas/README.md`](schemas/README.md) goes
field by field, and says why `optionalFields` is required even when the answer is `[]`.

## The number

### The real one: a break nobody on this team authored

Croma moved its product pages off inline schema.org microdata onto a JSON-LD block. A collector
frozen to the **old** template, five selectors read off archived 2016/2017 markup, is run forward
in time across 22 months of Croma's own product pages held by the Internet Archive. That is 396 real
archived pages, 18 rows to a month. Nobody here wrote the layout change and nobody here assigned the
labels. A month counts as post-migration when ≥90% of its pages carry a JSON-LD `Product` block,
counted mechanically out of the archived bytes. **[`load.ts`](src/replay/heldout/load.ts)
re-derives every label on every read and throws if the stored one disagrees with the derivation**,
so editing a label in `markers.json` fails loudly instead of quietly moving a number. Each page's
sha256 is committed beside its counts.

| Watcher | Breaks caught · rolling baseline | Breaks caught · quarantine | False alarms |
|---|---|---|---|
| `status-polling` | 0 / 10 · 0% | 0 / 10 · 0% | 0 / 9 · 0% |
| `row-drift` (this repo) | **6 / 10** · 60% | **10 / 10** · 100% | **0 / 9** · 0% |

10 post-migration months are the breaks and 12 pre-migration months the ordinary days it must
ignore, 9 of them scored. The first three are cold start, because the rolling window needs three
priors. Status polling catches nothing because every one of these captures is a page that loaded.
The two policies differ because of a property of the shipped code, not an artefact. Under `rolling`
the broken months walk into the baseline behind the detector and redefine normal, so it goes quiet
after six of them. Under `quarantine` a capture the watcher fired on never becomes evidence of a
healthy day, which is the operator loop, and it stays on all ten. **That gap is what nobody healing
anything costs you, measured.** `npm run heldout` reproduces the table offline, with no key and zero
Bright Data credits, and prints every caveat in the same block as the numbers.

**What this number is not.** The denominators are small, 10 breaks and 9 ordinary days, so one
bucket either way moves it. One retailer, one migration event. Row count is fixed at 18 by construction, because
bucketing irregular Wayback captures by month would measure the archive's crawl schedule rather than
the site, so both row-count rules **structurally cannot fire** and only the null-rate signal is
measured. The break is maximal-magnitude, all five fields null on 18/18 rows: the easiest case, not
a graded one. Buckets are months apart rather than consecutive nights, and a 2018 to 2021 gap neither
CDX inventory covers means the migration night itself is unidentifiable. The raw HTML is not
committed, so re-deriving the marker counts from bytes means refetching those pages. The
plausibility and freshness watchers are not scored here at all. Every one is printed by `npm run heldout`
and detailed in [`fixtures/heldout/README.md`](fixtures/heldout/README.md).

### The staged catalogue, for the breadth one real migration cannot give

> ⚠️ **SYNTHETIC CORPUS.** Every base capture is generated by seeded code
> (`src/replay/synthetic.ts`, collector `SYNTHETIC-DEMO`). **No web page was loaded to produce any
> of it.** `npm run replay` prints this same banner.

| Watcher | Breaks caught | False alarms on ordinary days |
|---|---|---|
| `status-polling` (the obvious baseline) | **0 / 79** · 0% | 0 / 50 · 0% |
| `row-drift` (this repo) | **60 / 79** · 76% | **0 / 50** · 0% |

10 captures × 13 staged conditions = 129 trials; 8 conditions are breaks a correct detector must
catch, 5 are ordinary days it must ignore. It is 129 and not 130 because `stale-repeat` needs a
capture before it to repeat, so it stages on 9 of the 10 bases.

What this buys that one real migration cannot is breadth: 17 named failure conditions, and a build
gate. `npm run replay` exits non-zero unless drift beats status polling *and* stays under a 10%
false-alarm ceiling. What it does not buy is evidence about real pages, which is what the block above
is for. Both halves of every score are always reported together, and which captures become fixtures
is decided by a rule in code ([`src/store/fixtures.ts`](src/store/fixtures.ts)), never by eye.

## What this does not catch, and how we know

The 19 breaks the null-rate detector misses are not scattered. They are the two conditions it
structurally cannot see, both in the catalogue on purpose, and both now have a watcher of their own:

- **`list-price-captured`.** Wrong but plausible values, no nulls to count, nothing for a null-rate
  detector to measure. Catching it needs a value-plausibility statistic. On the same subject,
  `listPrice` is excluded from the null-rate rule by design, because a struck-through MRP exists only
  while a SKU is discounted. On a quiet day it is legitimately null on most rows and no threshold
  fixes that. If that selector breaks, nothing here notices.
- **`stale-repeat`.** A cached or not-found template served with HTTP 200, rows byte-identical to
  last night's, which is also what a quiet night looks like to a watcher that only sees
  `(snapshot, baseline statistics)`. Catching it needs the prior *rows*, not the prior summary.

**We named the first one before we found it, then found it twice the same evening.**
`list-price-captured` was declared in writing on synthetic data before any collector existed. Then
the 100× prices at the top of this README. Nineteen complete rows, zero nulls, no watcher we had
that night fired, and a human caught it by comparison. And Vijay Sales carries ₹86,990 beside the string
"Lorem ipsum" on every page including its 404, *ahead* of the real price in the DOM, so a positional
selector **would** return it for all 20 SKUs. Stable, plausible, wrong, null-free. One clause in the
collector description is all that keeps it out of our data. The committed
[`examples/vijay-sales-capture.json`](examples/vijay-sales-capture.json) has 18 distinct prices and
no ₹86,990. A declared blind spot means you recognise it in minutes rather than ship it to a pricing
call; it does not mean the detector catches it.

**Closing both.** Three retailers price the same SKU, so a value disagreeing with the other two by
orders of magnitude is an extraction fault, not a price move. It needs no history, so it works on
night one, where the rolling baseline cannot. And a capture whose rows are byte-identical to the
one before it is a cached template, unless nothing anywhere changed overnight; comparing against the
prior *rows* rather than the prior summary is what tells those apart. Same `Watcher` interface, same
harness, same 10 staged bases, separate denominators:

| Blind spot, and the watcher that closes it | breaks caught | false alarms |
|---|---|---|
| `price-scaled-100x` + `placeholder-price-repeated` → `value-plausibility` | `row-drift` **0/20** · `value-plausibility` **20/20** | **0/70** over 70 ordinary days, incl. a 50–65% clearance and a mis-joined higher-spec variant |
| `stale-repeat` → `row-freshness` | the other three **0/9** · `row-freshness` **9/9** | **0/50** over 50 ordinary days |

Separate denominators on purpose. These are breaks the null-rate detector is structurally blind to,
not extra credit for it, and each was declared in writing before the watcher that closes it existed.

## How Scraper Studio was used

Nothing here parses HTML. No BeautifulSoup, no Playwright. Take Scraper Studio out and there is no
data. Three collectors generated by `bdata scraper create` in about **fifteen seconds each** (the
docs warn of 5–15 minutes), one per retailer, because `create` takes exactly one URL and one
template asked to generalise across three unrelated DOMs is precisely the thing that quietly
returns nulls for two of them. Splitting makes a break attributable, the repair surgical, and
keeps the damage local. The Reliance Digital heal never touched the other two, whose captures stayed
valid on the board throughout.

| Retailer | Collector | Studio view |
|---|---|---|
| Croma | c_msz0s41t1e9x7iko4o | https://brightdata.com/cp/scrapers/c_msz0s41t1e9x7iko4o |
| Reliance Digital | c_msz0s7tt1xi6d8igif | https://brightdata.com/cp/scrapers/c_msz0s7tt1xi6d8igif |
| Vijay Sales | c_msz0s665f574kacpo | https://brightdata.com/cp/scrapers/c_msz0s665f574kacpo |

Committed in `collectors.json`, written by the tool that created them. Type is **PDP**: URLs in, one
row per URL out. Seeds are in `seeds/*.txt` (20 / 19 / 20). Descriptions are 497, 493 and 499 characters
against a 500 cap enforced by a test rather than discovered after paying for a generation, and every
clause was earned by fetching the live pages first: Croma serves HTTP 200 with a *well-formed*
Product record whose `name` is the literal `"undefined"` for dead products, and its JSON-LD is
invalid on every PDP, so a strict parse throws and every Croma field comes back null on a healthy
page. None of the three is a pre-built Scrapers Library scraper. No Indian retailer appears among
the 43 types `bdata pipelines list` returns.

**Why not `google_shopping`?** Bright Data ships that pre-built type and all three retailers list
there. The rules require a custom Scraper Studio scraper, so it cannot be the submission. The better
reason is that **an aggregator is the wrong instrument for this measurement.** A merchant-level feed
is already normalised, so when Croma's own PDP starts returning nulls the feed either serves a cached
price or drops the row. Either way the extraction failure is absorbed before you see it. Per-field null rate only exists at PDP level. Reading the aggregator means monitoring
someone else's scraper instead of ours, which is the thing that breaks.

Real data found two bugs in our own code, both fixed. The row URL arrives nested under `input`, which
failed the first capture on all 59 rows and cost nothing because the envelope was on disk before
parsing began. And the SKU key came from each retailer's URL slug, no two of which agree, so the
first board was 59 rows of one cell instead of 21 of three; the join that fixes it is **committed**
at `seeds/skus.json`, and an unmatched URL is reported rather than dropped, because dropping it
would shrink the row count and look like a break.

## Scored against the six criteria

One row per published criterion, each naming the file that answers it and the weakness we would
attack if we were judging.

| Criterion | Where it is answered | The weakness we would attack |
|---|---|---|
| 01 · Product | `src/board/`, 21 SKUs × 3 retailers, per-cell last-confirmed stamps, deployed live | One category, one country. The buyer is real, the catalogue is small. |
| 02 · Use of Bright Data | 3 Scraper Studio collectors, ids in `collectors.json`, envelopes parsed not scraped | We use one scraper type (PDP). Discovery is untouched. |
| 03 · Technical depth | `src/watch/config.ts`, where every threshold carries its argument, and `src/store/baseline.ts` | The rolling baseline is 7 nights of ours, not a year of anyone's. |
| 04 · Originality | Detection, which the sponsor's own CLI says it does not ship | This is a gap in a product, not a new algorithm. |
| 05 · Reliability / self-healing | `src/heal/` + `npm run heal`; documented edge cases handled in code | The heal shown is one real defect, not a population of them. |
| 06 · Presentation | This README, `examples/`, the demo video | The headline number is real but small: one retailer, one migration. |

## Use of AI

Disclosed under the event's rules. **This project was built with heavy AI assistance.** Claude
(Anthropic) via Claude Code wrote most of the code, the tests, this README, and much of the research
behind the design decisions. The Bright Data collectors themselves were generated by Scraper
Studio's own AI, which is the point of the event.

Four things it did *not* decide: the idea, the scope cap, the choice to report a false-alarm rate
beside every catch rate, and the decision to go and find a break nobody here authored rather than
headline a corpus we wrote. Those are the calls the submission stands on.

Where AI-produced work was wrong, it is recorded rather than smoothed over. The sponsor's own quote
was mis-transcribed twice in internal notes before being diffed against the shipped package,
the first parser assumed a row shape the API does not use, and a capture command with no key
precondition spent 39 credits during an audit. `npm run preflight` exists because of that class of
error, and the credit guard in `src/cli/run.ts` exists because of that specific one.

## Every command

[Quickstart](#quickstart) covers the four worth running first. Every command `package.json`
defines is below.

| Command | What it does | Spends credits |
|---|---|---|
| `npm run board` | Serves the price board on `127.0.0.1:4173`, rebuilt per request. `--root`, `--json`, `--html` | no |
| `npm run watch:once` | Runs all four watchers over the latest capture and prints their verdicts side by side, with the baseline's source and night count on every run. `--break <id>` stages one of 17 conditions; `--archive` takes the baseline from MongoDB instead of this disk | no |
| `npm run heldout` | The real number. Walks the archived Croma corpus, scores both watchers, prints every caveat beside them. **Exits non-zero if drift stops beating status polling** | no |
| `npm run heldout:build` | Re-derives that corpus from the committed CDX inventories and the Internet Archive. Costs zero Bright Data credits | no |
| `npm run replay` | The staged harness. 278 trials in three blocks, every watcher scored on each, catch rate and false-alarm rate beside it. **Exits non-zero unless each block's watcher still beats the ones blind to it** | no |
| `npm run heal` | Detect → build a specific prompt → surface the diff → approve → verify, recording the heal to the ledger with the collector id before and after. Dry by default; `--archive` baselines from MongoDB | **yes**, with `--go` |
| `npm run capture` | Runs the three collectors and stores what comes back. Dry by default | **yes**, with `--go` |
| `npm run import` | Rebuilds a local store from `examples/` or run envelopes | no |
| `npm run archive` | Captures and verdicts somewhere that outlives Bright Data's 16-day deletion and one laptop. `--push`/`--pull`, `--baseline` over archived history, `--record-night`/`--record-heal` to the ledger, `--events` to read it back. Optional | no |
| `npm run preflight` | Sixteen checks this repo enforces on itself before submission | no |
| `npm run build` | Renders the board to `public/index.html` for deployment | no |
| `npm run seeds` | Rebuilds the per-retailer seed URL lists and the cross-retailer SKU join | no |
| `npm run collectors:create` | Generates the three Scraper Studio collectors. Dry by default | **yes**, with `--go` |
| `npm run budget` | `bdata budget`, the account's USD balance straight from the CLI | no |
| `npm run fixtures:generate` | Regenerates the committed synthetic fixtures from their seed | no |
| `npm test` · `npm run test:watch` · `npm run typecheck` | 967 tests in 23 files, no network. Strict TypeScript | no |

Most take `--help`. `fixtures:generate` does not. Both credit-spending commands refuse outright
without `BRIGHTDATA_API_KEY`. That guard exists because an audit run spent 39 credits proving it was
needed.

The board, the watchers, the heal path, the replay and the held-out score have **no runtime
dependencies**. `package.json` has no `dependencies` key at all. One optional command, `npm run
archive`, uses the MongoDB driver to keep captures somewhere that outlives both Bright Data's
16-day deletion and a single laptop; it sits in `optionalDependencies`, so a default `npm install`
does fetch it, but nothing else imports it and every command above works with it absent or
uninstallable. `watch:once` and `board` fall back to committed synthetic fixtures under an
unmissable banner when no real captures are on disk, so both run on a fresh clone with no API key.
Nightly is [`scripts/nightly-capture.sh`](scripts/nightly-capture.sh): capture, then the watchers,
then `--push` and `--record-night`, so a night that fired leaves a queryable row and not just a log
line. `watch:once` exits non-zero when drift fires. `npm run preflight` enforces the submission's own
precautions as code, sixteen checks, one of which diffs our quotation of Bright Data against the
shipped package's own README, because two transcriptions in our internal notes were both subtly
wrong.

### Seeing it live

**<https://trypriceguard.vercel.app>**. Five pages, rebuilt on every push to `main`.

| Page | What is on it |
|---|---|
| `/` | The thesis, and the same collector ten minutes apart with all three health signals reading identically while every price differs 100× |
| `/board` | The full 21 × 3 grid, per-cell last-confirmed stamps |
| `/try` | **Stage any of the 17 failure shapes and read what all four watchers said**, with the reasons and evidence each one used. Every panel is a real `Verdict` computed during the build, and each shape has its own URL. Still no JavaScript: it runs on `:target` |
| `/proof` | The measurement, **rendered by calling `heldOutReport()` and `replay()` during the build**, so the page cannot disagree with `npm run heldout` or `npm run replay` |
| `/heal` | All 19 rows before and after the repair, joined on product URL rather than position, and **the ledger: every night watched and every heal run**, exported from MongoDB into `fixtures/ledger/events.json` because the build is not allowed a database |
| `/cli` | Every command with its real captured terminal output, ANSI colour intact |

```bash
npm run build       # → public/{index,board,proof,heal,cli}.html
./scripts/deploy.sh # checks, deploys, and verifies a visitor gets a 200 with the board in it
```

Every number on every page is read out of committed files at build time. No database, no API key and
no Bright Data call at request time, so the live URL and the committed evidence cannot disagree.
That is the property that matters when the numbers *are* the argument.

The pages are React and shadcn/ui rendered to static HTML **at build time**, so they ship **no
JavaScript at all**. Nothing on the page can render differently from what the repository holds, and a
test asserts it rather than trusting it. Two places are interactive, the provenance behind any price
and the before/after flip on `/heal`, and CSS does both.

Live prices per visitor are deliberately not offered. Each page view would spend credits, and a
handful of refreshes would drain the budget the demo depends on. Fresh data arrives the honest way: a
nightly capture is committed and pushed, and the site rebuilds.

**Credits.** The work above consumed **293 of 5,000** free credits, read from the Bright Data
dashboard. The unit is unsettled. The documentation says 1 credit per page load, the dashboard's
free-tier panel says `Scrapers · 1 credit = 1 record`, and `bdata budget` cannot arbitrate because it
reports a USD balance and no credit ledger. Of the 293, **81 are records we can account for** from
the run envelopes: 3 creates, a 59-record capture, a 19-record verify. The remaining **212 sit across
3 generations, 1 heal and 1 approve, about 42 each, derived by subtraction rather than measured per
call.** The consequence stands either way. **A generation costs roughly what a 40-URL capture
costs**, so planning that counts only records underestimates an AI-heavy day by about 4×, and nothing
in the documentation says so.

---

Pinned to `@brightdata/cli@0.3.5` throughout; the v0.3 envelope shape is version-specific and
`--legacy-output` is never used. Example structured output: [`examples/`](examples/), four unedited
captures. Demo video: `<!-- DEMO_VIDEO_URL -->` · MIT
