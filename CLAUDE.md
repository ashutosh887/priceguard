# scrapeverse

Submission for **Into the Scrape-Verse** (WeMakeDevs × Bright Data, 17–23 Aug 2026).
Theme: self-healing web scrapers.

## Working agreements

- **`docs/` is internal and gitignored.** Brief, references, decisions, run envelopes,
  collector IDs, progress log all live there. Read `docs/README.md` first, it's the index.
  Never commit anything from `docs/`.
- Bright Data CLI runs via `npx -p @brightdata/cli bdata ...`, nothing installed globally.
- The scraper **must** come out of Scraper Studio (`bdata scraper create`). Hand-rolled
  scraping doesn't satisfy the brief.
- Every `scraper create` / `run` / `heal` / `approve` writes its envelope with
  `-o docs/runs/<command>-<timestamp>.json`.
- Collector IDs go in `docs/notes/collectors.md` immediately. They survive heals.
- Secrets in `.env` only (see `.env.example`). Never inline an API key.

## README is the source of truth

A judge may read the README and nothing else. Treat it as the product, not as documentation of
the product.

- **Every change that alters a fact in the README updates the README in the same commit.** Test
  counts, command names, row counts, credit figures, collector ids.
- **Every command printed in the README must work on a fresh clone** with no API key, no network
  and no `docs/`. `docs/` is gitignored, anything a reader is told to run cannot depend on it.
- **Unfilled placeholders are single grep-able tokens.** `grep -o '<!-- [A-Z_]* -->' README.md`
  must return nothing before submission.
- Numbers from the staged harness are labelled as such wherever they appear. If a number cannot
  be reproduced by a command in the README, say so beside it.

## Deployment

`npm run build` renders the board to `public/index.html`, a pure function of the captures
committed under `fixtures/live/`, so there is nothing to serve dynamically and the runtime
dependency count stays at zero. The live page can only ever show captures that are in the
repository, which is the property that keeps the URL and the committed evidence from disagreeing.

**A push is not a deploy. Run `./scripts/deploy.sh`.** Vercel's Git integration does build every
push to `main`, but it publishes that build under a generated hostname and leaves
`trypriceguard.vercel.app` pointing at the previous deployment. The canonical alias only moves when
the script moves it. The script also runs typecheck, the suite and preflight before publishing,
removes the aliases Vercel regenerates, re-asserts the GitHub homepage Vercel overwrites, and then
fetches the live URL to check a visitor actually gets the board. It is idempotent.

`gh` must be on the right account first: `gh auth switch --user ashutosh887`. The homepage step had
been failing silently for days because `gh` was authenticated as `ashutosh-ie` and 404ing.

## Credit discipline

Scraper Studio bills **1 credit per page load** against a 5,000/mo free pool (+ $50 credits).
Iterate on a handful of URLs; don't point a Discovery+PDP scraper at a huge category until
the schema is stable. `bdata budget` before and after big runs.

## The loop this project is about

```
run → inspect → heal (with a specific prompt) → review preview_result → approve → verify
```

The Collector ID never changes across a heal. That's the thesis of the whole hackathon,
build it into the product, not just the demo.
