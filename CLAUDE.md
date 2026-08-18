# scrapeverse

Submission for **Into the Scrape-Verse** (WeMakeDevs × Bright Data, 17–23 Aug 2026).
Theme: self-healing web scrapers.

## Working agreements

- **`docs/` is internal and gitignored.** Brief, references, decisions, run envelopes,
  collector IDs, progress log all live there. Read `docs/README.md` first — it's the index.
  Never commit anything from `docs/`.
- Bright Data CLI runs via `npx -p @brightdata/cli bdata ...` — nothing installed globally.
- The scraper **must** come out of Scraper Studio (`bdata scraper create`). Hand-rolled
  scraping doesn't satisfy the brief.
- Every `scraper create` / `run` / `heal` / `approve` writes its envelope with
  `-o docs/runs/<command>-<timestamp>.json`.
- Collector IDs go in `docs/notes/collectors.md` immediately. They survive heals.
- Secrets in `.env` only (see `.env.example`). Never inline an API key.

## Credit discipline

Scraper Studio bills **1 credit per page load** against a 5,000/mo free pool (+ $50 credits).
Iterate on a handful of URLs; don't point a Discovery+PDP scraper at a huge category until
the schema is stable. `bdata budget` before and after big runs.

## The loop this project is about

```
run → inspect → heal (with a specific prompt) → review preview_result → approve → verify
```

The Collector ID never changes across a heal. That's the thesis of the whole hackathon —
build it into the product, not just the demo.
