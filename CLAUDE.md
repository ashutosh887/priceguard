# scrapeverse

Submission for **Into the Scrape-Verse** (WeMakeDevs × Bright Data, 17–23 Aug 2026).
Theme: self-healing web scrapers. Ships as PriceGuard, live at <https://trypriceguard.vercel.app>.

## What is actually in here

- **Three Scraper Studio PDP collectors**, one per retailer, ids committed in `collectors.json`.
  Descriptions live in `src/collectors/descriptions.ts` under a 500-character cap a test enforces.
- **Five watchers** in `src/watch/`, all reading extracted rows rather than job status: null-rate
  drift, the status poller it must beat, value plausibility, row freshness, and row expiry.
- **Two corpora.** `fixtures/heldout/` holds 22 pseudo-runs over Croma's own archived product
  pages, 396 pages, spanning a real platform migration nobody here staged. That is the number the
  README leads with. `fixtures/snapshots/` holds seeded synthetic captures for the 21-condition
  replay harness, and every report over them prints a synthetic banner.
- **A MongoDB archive** in `src/archive/`, plus the ledger of nights watched and heals run.
- **A six-page static site** built by `src/cli/site.ts` from React, Tailwind and shadcn/ui, all of
  them devDependencies that run at build time and ship nothing.

## Working agreements

- **`docs/` is internal and gitignored.** Brief, references, decisions, run envelopes, progress log
  all live there. Read `docs/README.md` first, it's the index. Never commit anything from `docs/`.
- Bright Data CLI runs via `npx -p @brightdata/cli@0.3.5 bdata ...`, nothing installed globally.
  A preflight check fails if any reference drifts off that version, and `--legacy-output` is never
  used.
- The scraper **must** come out of Scraper Studio (`bdata scraper create`). Hand-rolled scraping
  doesn't satisfy the brief.
- Every `scraper create` / `run` / `heal` / `approve` writes its envelope with
  `-o docs/runs/<command>-<timestamp>.json`.
- Collector IDs go in the committed `collectors.json` immediately, and in `docs/notes/collectors.md`
  as working notes. They survive heals.
- Secrets in `.env` only (see `.env.example`, 7 keys, all of them checked by preflight).

## README is the source of truth

A judge may read the README and nothing else. Treat it as the product, not as documentation of
the product.

- **Every change that alters a fact in the README updates the README in the same commit.** Test
  counts, command names, row counts, credit figures, collector ids, page counts, check counts.
- **Every command printed in the README must work on a fresh clone** with no API key, no network
  and no `docs/`. `docs/` is gitignored, anything a reader is told to run cannot depend on it. The
  one exception is `npm run seeds`, which reads `docs/data/skus.json`, and the README says so on the
  same line.
- **Unfilled placeholders are single grep-able tokens.** `grep -o '<!-- [A-Z_]* -->' README.md`
  must return nothing before submission. `<!-- DEMO_VIDEO_URL -->` is the last one open.
- Numbers from the staged harness are labelled as such wherever they appear, and the real measured
  number leads. If a number cannot be reproduced by a command in the README, say so beside it.
- Report both halves of every score. A catch rate with no false-alarm rate beside it is the number
  that gets a submission thrown out.
- No em dashes. The exemptions are the verbatim Bright Data quote, captured terminal output in
  fenced blocks, and a no-value glyph in a table cell.

## Deployment

`npm run build` runs `src/cli/site.ts` and writes seven HTML pages, one stylesheet and one
~22 kB `app.js` into `public/`. **The rendered pages are a pure function of committed files**: the captures
under `fixtures/live/`, the synthetic corpus under `fixtures/snapshots/`, the two heal captures under
`examples/`, the terminal transcripts under `src/site/transcripts/`, and the ledger export at
`fixtures/ledger/events.json`. A page cannot show a night the repository does not hold, which is what
keeps the URL and the committed evidence from disagreeing.

Two things are not static any more, and both sit off the render path.

- **`api/status.ts` and `api/refresh.ts`** are Vercel functions. `GET /api/status` says what the
  store holds and always answers 200, with `source` naming which store answered and `archive`
  reporting `ready`, `unavailable` or `unconfigured`. `POST /api/refresh` recomputes the board,
  taking an hour-long MongoDB lock on the archive path and no lock on the fallback path, which reads
  the captures `vercel.json` bundles in through `includeFiles`. Neither scrapes, so neither spends a
  credit. A Bright Data run over three collectors takes about two minutes and the function is capped
  at sixty seconds, so capturing stays in `npm run capture` and the nightly script.
- **`public/app.js`** drives that one control, on the pages that carry it and no others. It reveals its
  button as soon as the script runs, independent of any request succeeding, and a store that is not
  answering becomes a sentence in the panel. A test in `tests/site.test.tsx` asserts one same-origin
  deferred script on the pages with the control and none on the rest.

`dependencies` in package.json is still empty, `mongodb` sits in `optionalDependencies`, and
preflight holds both lines: `dependenciesStayEmpty`, `theDriverIsNotImportedOutsideTheArchive`, and
`theBuildNeverReachesTheArchive`, which walks the import graph from `src/cli/site.ts` and fails if it
reaches `src/archive/`.

**A push is not a deploy. Run `./scripts/deploy.sh`.** Vercel's Git integration does build every
push to `main`, but it publishes that build under a generated hostname and leaves
`trypriceguard.vercel.app` pointing at the previous deployment. The canonical alias only moves when
the script moves it. The script also runs typecheck, the suite and preflight before publishing,
removes the aliases Vercel regenerates, re-asserts the GitHub homepage Vercel overwrites, and then
fetches the live URL to check a visitor actually gets the board. It is idempotent.

`gh` must be on the right account first: `gh auth switch --user ashutosh887`. The homepage step had
been failing silently for days because `gh` was authenticated as `ashutosh-ie` and 404ing.

## Why there is a database at all

Bright Data deletes batch results after 16 days and judging runs into September. The baseline window
is 7 nights, so by the time anyone reads this the nights that define "normal" are ones the platform
has already deleted. `npm run archive` keeps captures and verdicts somewhere that outlives both that
deletion and one laptop, and `--record-night` / `--record-heal` make each night and each heal a
queryable row instead of a log line. The build never touches it. The ledger reaches the site as a
committed JSON export.

## Credit discipline

Scraper Studio bills **1 credit per page load** against a 5,000/mo free pool (+ $50 credits), though
the dashboard's free-tier panel says `1 credit = 1 record` and `bdata budget` reports only a USD
balance, so the unit is unsettled. Iterate on a handful of URLs; don't point a Discovery+PDP scraper
at a huge category until the schema is stable. `bdata budget` before and after big runs. Both
credit-spending commands are dry by default and refuse without `BRIGHTDATA_API_KEY`, because an
audit run once spent 39 credits proving that guard was needed.

## The loop this project is about

```
run → inspect → heal (with a specific prompt) → review preview_result → approve → verify
```

The Collector ID never changes across a heal. That's the thesis of the whole hackathon,
build it into the product. The demo is not where it counts.
