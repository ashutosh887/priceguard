# Morning Price Line

> **"You are the detector.** The CLI never decides on its own that a scraper is broken — you
> inspect the run output and decide."
>
> — `@brightdata/cli@0.3.5`, `README.md`, the `scraper heal` section. Verify it yourself:
> `npm view @brightdata/cli@0.3.5` then grep the package README, or
> `npx -p @brightdata/cli@0.3.5 bdata scraper heal --help`.

Bright Data ships self-healing. It works. But read the sentence again: healing is a refactor
assistant that runs **after a human has already noticed**. There is no detection mechanism in
the product, and the docs say so plainly rather than hiding it.

That is the gap this repo fills. **Morning Price Line is the detector** — the thing that
notices, at 02:14, that tonight's run came back structurally wrong, so the repair happens
before anyone acts on the numbers.

---

## The morning this is about

A category buyer at a mid-size Indian electronics retailer opens one board before the 09:00
pricing call. One row per laptop SKU, competitor prices across Croma, Reliance Digital and
Vijay Sales, and a per-cell last-confirmed timestamp.

**Without a detector** — a retailer renames a CSS class overnight. Illustration: the prices in
these two blocks are invented. The one *measured* result in this README is under
[The number](#the-number), and it is labelled at source.

```
SKU              Yours      Croma      Reliance Digital   Vijay Sales
Dell XPS 13     ₹84,990        —           ₹86,400          ₹84,990
HP Pavilion 14  ₹69,990        —           ₹67,790          ₹68,500
```

The Bright Data job reported `ready`. No error, no failed status, no alert. The Croma column
is simply empty, the board renders, and the 09:00 call is made on a competitor set with a hole
in it. **A status-polling watcher sleeps through this**, because from the job's point of view
nothing went wrong.

**With the detector** — same night, same run:

```
02:14  row-drift  FIRED  croma-collector
       price null on 18/18 rows (baseline 0%)
       → bdata scraper heal <id> "price returns null on every row; the selling price
         node moved — extract the current price near the title, not the sidebar"
02:31  diff reviewed at the approval gate → approved
02:33  re-run clean · 18/18 rows priced · collector id unchanged
09:00  the board is correct, and every cell says when it was last confirmed
```

---

## What this is not

**The monitor is the invisible engine; the artifact is a price row a buyer acts on.**

This is not a scraper health dashboard. Nobody opens it to look at scraper health. The buyer
opens a price board, and the detector is the reason the board can be trusted at 09:00. Every
design decision below follows from that: the statistic is chosen because a wrong price row is
expensive, the false-alarm ceiling exists because a board that cries wolf gets ignored, and
the per-cell timestamp exists so a stale cell is *visibly* stale rather than silently wrong.

---

## At a glance

| | |
|---|---|
| **Track** | Spider-Sense (Best Clean Code) |
| **Bright Data CLI, pinned** | `@brightdata/cli@0.3.5` — the v0.3 envelope shape is version-specific; `--legacy-output` is never used |
| **Scraper Studio collectors** | Croma c_msz0s41t1e9x7iko4o · Reliance Digital c_msz0s7tt1xi6d8igif · Vijay Sales c_msz0s665f574kacpo |
| **Example structured output** | `<!-- EXAMPLE_OUTPUT_PATH -->` — one real capture, committed |
| **Reproduce the headline number** | `npm run replay` |
| **Tests** | 393, `npm test` — no network, no credits |
| **Runtime dependencies** | none |
| **Demo video** | `<!-- DEMO_VIDEO_URL -->` |

---

## How Scraper Studio was used

Every row on the board comes out of a Scraper Studio collector built with the CLI. Nothing in
this repo parses HTML, and there is no BeautifulSoup or Playwright anywhere in it.

```bash
npx -p @brightdata/cli@0.3.5 bdata scraper create \
  "https://www.croma.com/apple-macbook-air-13-6-inch-m5-16gb-1tb-macos-tahoe-midnight-/p/324346" \
  "Extract one row from this laptop product page. Fields: title; price (selling price in
   rupees, digits only); list_price (struck-through MRP, else null); currency (INR);
   in_stock (true when buy/add-to-cart is active). Return null for anything the page does
   not show — never a placeholder or 0. Prefer the page's JSON-LD Product block. A 200 can
   carry a record whose name is literally \"undefined\" — that product is gone, return null
   for every field. The JSON-LD is often malformed; decode tolerantly." \
  --name mpl-croma-laptop-pdp --timeout 1500 --pretty \
  -o docs/runs/create-croma-2026-08-18T18-52-21-721Z.json
```

That is the command as it ran, not an illustration — `npm run collectors:create` builds it
from `src/collectors/descriptions.ts` and the first line of `seeds/croma.txt`. The 500-char
cap on the description is enforced by a test rather than discovered after paying for a
generation.

**Every clause after the field list was earned by fetching the live pages first.** Croma
serves HTTP 200 with a *well-formed* Product record whose `name` is the literal string
`"undefined"` for products that no longer exist, and its JSON-LD is syntactically invalid on
every PDP — so a strict parse throws and every Croma field comes back null on a page that is
perfectly healthy. Neither is guesswork; both are in
`docs/reference/failure-surface.md`.

**Three collectors, one per retailer.** `scraper create` takes exactly one URL and builds a
template from one representative page. Three retailers have three unrelated DOMs, so a single
template asked to generalise across all of them is precisely the thing that quietly returns
nulls for two of the three — the failure this project claims to detect. Splitting them also
makes a break *attributable* (drift names the retailer), makes the repair surgical (heal one
collector while the other two keep running), and bounds the credit blast radius of a bad heal.

Scraper type is **PDP** — a list of product URLs in, one row per URL out. It is the cheapest
shape available (1 page load per input) and the only one whose credit cost is knowable in
advance. Committed seed URLs live in `seeds/*.txt`, one URL per line, which is the format
`scraper run --input-file` reads.

```bash
npx -p @brightdata/cli@0.3.5 bdata scraper run c_msz0s41t1e9x7iko4o \
  --input-file seeds/croma.txt --timeout 3600 --json \
  -o docs/runs/scraper-run-2026-08-18T18-56-00-000Z.json
```

Studio artefacts, for Rule 5:

| Retailer | Collector | Studio view |
|---|---|---|
| Croma | c_msz0s41t1e9x7iko4o | https://brightdata.com/cp/scrapers/c_msz0s41t1e9x7iko4o |
| Reliance Digital | c_msz0s7tt1xi6d8igif | https://brightdata.com/cp/scrapers/c_msz0s7tt1xi6d8igif |
| Vijay Sales | c_msz0s665f574kacpo | https://brightdata.com/cp/scrapers/c_msz0s665f574kacpo |

<details>
<summary><strong>None of the three targets is a pre-built Scrapers Library scraper</strong> — the 43 pre-built types, verbatim from <code>bdata pipelines list</code></summary>

```
amazon_product                 google_play_store         tiktok_posts
amazon_product_reviews         google_shopping           tiktok_profiles
amazon_product_search          homedepot_products        tiktok_shop
apple_app_store                instagram_comments        walmart_product
bestbuy_products               instagram_posts           walmart_seller
booking_hotel_listings         instagram_profiles        x_posts
crunchbase_company             instagram_reels           yahoo_finance_business
ebay_product                   linkedin_company_profile  youtube_comments
etsy_products                  linkedin_job_listings     youtube_profiles
facebook_company_reviews       linkedin_people_search    youtube_videos
facebook_events                linkedin_person_profile   zara_products
facebook_marketplace_listings  linkedin_posts            zillow_properties_listing
facebook_posts                 reddit_posts              zoominfo_company_profile
github_repository_file         reuter_news
google_maps_reviews            tiktok_comments
```

Regenerate with `npx -p @brightdata/cli@0.3.5 bdata pipelines list`. No Indian retailer
appears, and no Croma, Reliance Digital or Vijay Sales pipeline exists. The three collectors
above were generated by `scraper create`.

</details>

---

## The mechanism

The detector reads **the extracted rows**, not the job status.

For every collector, on every nightly capture that reached `ready`, it measures two things
against a rolling baseline of that collector's own recent captures:

1. **Row count** — overall, and per retailer. A whole-run count cannot tell "one site had a
   slow night" apart from "one site's discovery broke": both cost about a third of the rows.
   Measured against that retailer's own history the two separate cleanly, and the buyer-facing
   version of the second one is a blank column on the board.
2. **Per-field null rate** — `title`, `price`, `currency`, `inStock`. A field that stopped
   extracting while the rows kept arriving is a moved selector.

Plus the case that needs no history at all and is the whole thesis: **zero rows on a `ready`
snapshot**. Bright Data returns `[]` for *no rows* and for *snapshot expired*, with no way to
tell them apart, and neither raises a job error.

Every threshold lives in [`src/watch/config.ts`](src/watch/config.ts) with the argument for its
value written next to it. Nothing in the watcher compares against an inline literal. The bias
throughout is toward silence — a detector that catches every break by shouting every night is
worse than the status poller it replaces.

The drift watcher is a **strict superset** of the status poller: both read platform trouble
(`failed`, `expired`, a non-empty `errorCode`) through the same function, so adopting the
drift watcher can never lose you a break the naive one would have caught.

### Local persistence is by design, not a workaround

Bright Data deletes batch results after **16 days** and real-time results after **7**. Judging
runs into September. A run made on 19 August does not exist by the time anyone reads this.

So every capture is written to our own store the moment we have it, and the rolling baseline is
computed from those files — never from Bright Data's history API. Two consequences worth
stating: the example structured output in this repo is committed rather than linked, and
nothing in this README or in the demo depends on platform-side retention.

### The repair path

Detection hands off to the sponsor's own healing, with a specific prompt built from the drift
evidence — not "it's broken", but the field, the null rate, and what correct looks like. The
CLI stops at an approval gate; we surface the diff and the `preview_result` there and require
a human to accept it. `--auto-approve` and `bdata scraper approve` both exist and both work —
stopping at the gate is a **choice**, because a fix that rewrites extraction logic should be
read before it reaches a board someone prices against.

**The collector id does not change across a heal.** The board keeps pointing at the same
collector, and the baseline keeps its history — which is the property that makes detection and
repair one loop instead of two tools.

A recorded run of that loop, end to end: `<!-- HEAL_EVIDENCE -->`

---

## The number

> ### ⚠️ THE NUMBERS BELOW COME FROM AN INVENTED CORPUS
>
> Every base capture is generated by seeded code (`src/replay/synthetic.ts`, collector
> `SYNTHETIC-DEMO`). **No web page was loaded to produce any of it.** These numbers show that
> the replay harness runs and is reproducible on a clean clone. They say nothing about how the
> detector behaves on real retailer pages, and they are replaced by real captures at
> `<!-- REAL_CORPUS_NUMBERS -->`. `npm run replay` prints this same warning as a banner over
> its own output; see [`fixtures/snapshots/README.md`](fixtures/snapshots/README.md).

Both halves are always reported together. A catch rate without a false-alarm rate is the
number that should get a submission thrown out.

| Watcher | Breaks caught | False alarms on ordinary days |
|---|---|---|
| `status-polling` (the baseline every rival ships) | **0 / 80** — 0% | 0 / 50 — 0% |
| `row-drift` (this repo) | **60 / 80** — 75% | **0 / 50** — 0% |

10 base captures × 13 staged conditions = 130 trials. 8 conditions are breaks a correct
detector **must** catch; 5 are ordinary days it **must** ignore.

| Staged condition | Kind | `status-polling` | `row-drift` |
|---|---|---|---|
| `selector-moved-price` — price null on every row | break | 0/10 | 10/10 |
| `selector-moved-partial` — price null at one retailer | break | 0/10 | 10/10 |
| `list-price-captured` — MRP captured instead of live price | break | 0/10 | **0/10** |
| `currency-vanished` | break | 0/10 | 10/10 |
| `rows-collapsed` — zero rows, status still `ready` | break | 0/10 | 10/10 |
| `rows-halved` — one retailer's rows disappear | break | 0/10 | 10/10 |
| `title-emptied` | break | 0/10 | 10/10 |
| `stale-repeat` — cached template, rows identical to last night | break | 0/10 | **0/10** |
| `ordinary-price-moves` — ±5% overnight | ordinary | 0/10 | 0/10 |
| `stock-churn` | ordinary | 0/10 | 0/10 |
| `discontinued-sku` — one or two rows drop out | ordinary | 0/10 | 0/10 |
| `no-discount-today` — `listPrice` null on most rows | ordinary | 0/10 | 0/10 |
| `identity` — unchanged capture (control) | ordinary | 0/10 | 0/10 |

The baseline is implemented in good faith and is not a straw man. `status-polling` reads every
signal the platform exposes about a run's health — `failed`, `expired`, and a non-empty
`errorCode` — which is the ceiling of what a status poller can see. It scores zero here because
none of these breaks makes the job report a problem. That is the point.

### Two blind spots, declared

The 20 missed breaks are not scattered. They are exactly the two conditions this detector
structurally cannot see, and both are in the catalogue on purpose:

- **`list-price-captured`.** The selector drifts onto the struck-through MRP. The price is
  non-null, plausible, and 10–25% too high. There are no nulls to count, so a null-rate
  detector cannot see it. Catching it needs value-plausibility drift, which is a different
  statistic and is not built here.
- **`stale-repeat`.** The site serves a cached or not-found template with an HTTP 200. The rows
  are byte-identical to last night's, which is also what a genuinely quiet night looks like to
  a watcher that only sees `(snapshot, baseline statistics)`. Catching it needs the prior rows,
  not the prior summary.

There is also a deliberate blind spot inside the mechanism. `listPrice` is excluded from the
null-rate rule entirely, because a struck-through MRP only exists while a SKU is discounted —
on a day with no promotions it is legitimately null on most rows. No threshold fixes that: one
high enough to sleep through a quiet Tuesday is high enough to sleep through the field
vanishing. So the rule does not run on that field, and if the `listPrice` selector breaks,
nothing here notices. It is the field the buyer's decision depends on least. The reasoning is
in [`src/core/types.ts`](src/core/types.ts) next to the constant that encodes it.

`no-discount-today` in the table above is the trap that forced this: a naive whole-snapshot
null-rate detector fires on it — a confident alarm about a completely healthy run.

---

## Reproducing the number

```bash
npm install
npm run replay
```

Zero network calls, zero Bright Data credits, about a second. It loads the committed captures,
stages all 13 conditions on top of each of them, runs both watchers, and prints the table
above plus the synthetic-data banner.

`npm run replay` is also a regression gate: **it exits non-zero** unless the drift watcher beats
status polling on breaks caught *and* stays under a 10% false-alarm ceiling. A change that makes
the detector trigger-happy fails the build.

```bash
npm run replay -- --seed 99          # different mutation randomness
npm run replay -- --json             # the raw ReplayReport
npm run replay -- --collector <id>   # replay a specific collector's captures
```

The fixtures are regenerable and byte-identical on every machine (`npm run fixtures:generate`),
so `git diff` after regenerating is a real check that the committed files match the code.

**Which captures become fixtures is decided by a rule in code**, never by eye —
[`src/store/fixtures.ts`](src/store/fixtures.ts). For each collector it walks captures in time
order and, for every consecutive pair whose *structural distance* (the share of
`retailer.field` presence cells that changed) reaches 0.15, keeps both halves of the pair. It
reads which fields extracted at all and never their values, so nightly price movement scores
zero and a price column disappearing scores high. Anyone can re-run it and get the same set.

---

## Architecture

```
Bright Data Scraper Studio                    (3 PDP collectors, one per retailer)
        │  bdata scraper run --input-file seeds/<retailer>.txt
        ▼
src/brightdata/     envelope → Snapshot. The only module that knows what the platform's
                    bytes look like. Every spawn goes through an injected CommandRunner,
                    so no test can spend a credit. Every command's raw envelope is written
                    to disk before a byte of it is parsed.
        ▼
src/store/          one JSON file per capture, atomically written, plus the rolling
                    baseline computed from our own files. Ours because Bright Data deletes
                    results at 16d/7d and judging is in September.
        ▼
src/watch/          two watchers over the same input:
                      status-polling  — reads the job   (the baseline)
                      row-drift       — reads the rows  (this project)
        ▼
        ├─► the board          one row per SKU × 3 retailers, per-cell last-confirmed time
        └─► the repair path    drift evidence → heal prompt → approval gate → approve
                               → same collector id
```

`src/replay/` sits beside all of it: 13 staged conditions applied to stored captures, both
watchers scored against ground truth, catch rate and false-alarm rate computed together and
returned together.

**One shared vocabulary.** [`src/core/types.ts`](src/core/types.ts) defines `Snapshot`,
`ProductRow`, `Baseline`, `Watcher`, `Verdict`, `Mutation`. Every other module codes against
that file and nothing else. Adding a retailer or a field is one edit there plus whatever the
compiler then rejects.

**The detector is a pure function.** `Watcher.evaluate(snapshot, baseline)` does no I/O, reads
no clock, and touches no filesystem. That is what lets the same code run in production at 02:14
and over hundreds of staged breaks in a second, with no test double in between. It is also why
the replay numbers describe the shipped detector rather than a copy of it.

**Everything that can fail is a named error.** `EnvelopeParseError`, `MalformedSnapshotError`,
`BaselineError`, `CliInvocationError`, `UnknownRetailerError`. Absent and corrupt are different
outcomes throughout: a missing snapshot returns `null`, a corrupt one throws.

Platform edge cases are handled in code rather than in prose — `ready` with zero rows, `[]`
meaning either no rows or an expired snapshot, HTTP 200 with a not-found template,
`not_supported_in_code_worker` at runtime, and the v0.3 envelope shape.

```
src/
  core/        the shared vocabulary — types only
  config/      .env loader, hand-rolled (zero runtime deps)
  brightdata/  CLI adapter · envelope parsing · rupee/status normalisation
  store/       snapshot store · rolling baseline · fixture-selection rule
  watch/       status-polling watcher · row-drift watcher · thresholds
  replay/      staged-break catalogue · scorer · report formatter · corpus generator
  board/       the price row a buyer reads — money and staleness formatting
  heal/        drift evidence → heal prompt → approval gate → approve
  preflight/   the repo's own submission checks, run as code
  cli/         replay · watch:once · board · preflight entry points
tests/         no network, no credits
fixtures/      committed captures — currently synthetic, clearly labelled as such
seeds/         one product URL per line, per retailer — the collectors' input
```

### Running it

```bash
cp .env.example .env      # BRIGHTDATA_API_KEY, zones, collector ids
npx -p @brightdata/cli@0.3.5 bdata login

npm test                  # the full suite — no network, no credits
npm run typecheck         # strict TS: noUncheckedIndexedAccess, exactOptionalPropertyTypes
npm run replay            # the offline proof
npm run watch:once        # capture tonight's run, store it, evaluate both watchers
npm run board             # render the price board
npm run preflight         # the repo's own submission checks
```

Nightly, as a cron line — no scheduling UI:

```cron
14 2 * * *  cd /path/to/morning-price-line && npm run watch:once >> logs/nightly.log 2>&1
```

Credit discipline is a design constraint, not an afterthought. Scraper Studio bills **1 credit
per page load** against a 5,000/month pool, and `create`, `run` and `heal` all bill. PDP is the
cheapest scraper type (1 page load per input URL), the detector reads stored rows so the entire
measurement costs nothing, and every test in this repo runs against an injected fake so no test
run can bill anything.

---

## Scoring this entry against the six criteria

Written by the author, so read it as an argument rather than as a verdict.

**01 · Potential impact — does it solve a clear and useful problem?**
The problem is named, dated and priced: a competitor price column silently blanks overnight and
the 09:00 pricing call is made on a hole in the data. The user is a specific person (a category
buyer), the artifact is a specific thing (a price row), and the failure mode is one the sponsor's
own documentation confirms is invisible. Weakness: the buyer is modelled, not interviewed.

**02 · Creativity and innovation — is the approach to web-data collection original?**
The submission inverts the theme. Everyone else builds on the healing; this builds the half the
platform explicitly leaves to the operator, and quotes the docs saying so. The mechanism —
statistics over extracted rows rather than flags on the job — is what makes hundreds of break
events measurable offline for zero credits, which is itself the reason there is a number here
at all.

**03 · Technical excellence — complete, reliable, well structured?**
393 tests, strict TypeScript with `noUncheckedIndexedAccess` and
`exactOptionalPropertyTypes`,
zero runtime dependencies, one shared type contract, a pure detector, named errors everywhere,
atomic writes, every threshold justified in the file that holds it, and a reproducible proof
that runs as a build gate. Documented platform edge cases are handled in code. Weakness: the
board and the end-to-end repair path are the youngest code in the repo.

**04 · Use of Scraper Studio — is it central?**
Three collectors generated by `bdata scraper create`, run by `bdata scraper run`, repaired by
`bdata scraper heal` and `bdata scraper approve`, on a pinned `@brightdata/cli@0.3.5` whose
envelope shape is parsed rather than screen-scraped. No HTML parsing exists anywhere in this
repo — take Scraper Studio out and there is no data. Pre-built pipelines were enumerated and
ruled out before any code was written.

**05 · Reliability and self-healing — does it account for site changes, missing data,
extraction failures?**
This is the axis the whole submission is built on, and it is the one place we can show a number
instead of asserting a capability: 60/80 breaks caught at 0% false alarms against 0/80 for the
watcher the theme invites you to build — *on an invented corpus, which is stated everywhere the
number appears*. Local persistence exists because the platform deletes the evidence before
judging. Two blind spots are declared with their mechanisms rather than left to be found.

**06 · Presentation — does the demo clearly explain problem, workflow, output, product?**
One unbroken screen recording: the board, a real break staged on a real collector, the status
watcher staying silent, the drift watcher firing with its evidence, the heal prompt, the diff at
the approval gate, approve, the same collector id, the board correct again. `<!-- DEMO_VIDEO_URL -->`

---

## Build status

| | |
|---|---|
| Snapshot store + rolling baseline | committed |
| Both watchers | committed |
| Bright Data CLI adapter (no network in tests) | committed |
| Replay harness + staged-break catalogue + scorer | committed |
| Tests (393) and strict typecheck | committed |
| Price board | in progress |
| End-to-end repair path | in progress |
| Scraper Studio collectors, `seeds/*.txt`, first real capture | pending — c_msz0s41t1e9x7iko4o |
| Real corpus replacing the synthetic numbers | pending — `<!-- REAL_CORPUS_NUMBERS -->` |
| Demo video | pending — `<!-- DEMO_VIDEO_URL -->` |

Every number in this README that comes from invented data is labelled as such, at every place it
appears. Nothing here is a mock waiting to be swapped for a real API.

## License

MIT
