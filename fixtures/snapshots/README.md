# fixtures/snapshots — SYNTHETIC captures

**Everything in this directory is invented.**

The files under `SYNTHETIC-DEMO/` were produced by seeded code
(`src/replay/synthetic.ts`). No web page was ever loaded to create them, no retailer was
contacted, and no Bright Data credit was spent. The product names, prices, and URLs are made up;
the hostnames end in `.example` so they cannot resolve.

## Why they exist

The replay harness reads *stored rows*, so it can be exercised end to end without a live
scraper. Committing a synthetic corpus means anyone who clones this repository can run:

    npm run replay

and watch both watchers score every staged break, before any real capture exists. Regenerate
them at any time with:

    npm run fixtures:generate

The output is byte-identical on every machine — the generator is fully seeded — so
`git diff` after regenerating is a real check that the committed files match the code.

## What they are NOT

They are **not evidence**. Any catch rate or false-alarm rate computed from this corpus
describes invented data and says nothing about how the detector behaves on real retailer pages.
`formatReport` prints a banner to that effect over every table built on them, and that banner
must never be removed to make a screenshot look cleaner.

They are also **not a benchmark to tune against**. The corpus models ordinary variation on
purpose — nightly price movement, stock churn, discount campaigns starting and ending, the odd
unreadable product page — precisely so the non-breaking mutations are not landing on
impossibly clean data. Tuning thresholds until this corpus scores well would be fitting the
detector to a fixture.

## What replaces them

Real captures from Bright Data, stored under their own collector id. Once those exist, the
reported numbers come from them, and this directory is either deleted or kept only as a
runnable smoke test for a clean clone.
