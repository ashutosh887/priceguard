# fixtures/snapshots: SYNTHETIC captures

**Everything in this directory is invented.** The measured numbers in this repository come
from `fixtures/heldout/`, which holds real archived retailer pages. Nothing below is evidence.

Ten capture files under `SYNTHETIC-DEMO/`, one per night from 2026-08-08 to 2026-08-17, 47 to
51 rows each and 489 rows in total, over 20 invented SKUs and three retailer labels. Seeded
code in `src/replay/synthetic.ts` produced them. No page was ever loaded, no retailer was
contacted and no Bright Data credit was spent. The product names and prices are made up and
the hostnames end in `.example`, so they cannot resolve.

## What reads it

```bash
npm run replay
npm run fixtures:generate
```

`npm run replay` scores the whole staged catalogue over these captures and prints a SYNTHETIC
banner above every table. Block 1, the catalogue registered before any of it was measured,
runs 13 mutations in 129 trials. Null-rate drift caught 60 of 79 staged breaks against 0 of 79
for status polling, both at 0 false alarms out of 50 ordinary days. Block 2 adds the two
defects the first live captures actually produced, and value plausibility caught 20 of 20
where drift caught 0 of 20, at 0 false alarms out of 70. Block 3 stages the repeated capture,
where row freshness caught 9 of 9 and the other three watchers 0 of 9, at 0 false alarms out
of 50. Every one of those numbers describes invented data.

`npm run fixtures:generate` rewrites this directory. The generator is fully seeded, so a
`git diff` afterwards is a real check that the committed files still match the code.

This is also the corpus `npm run watch:once` and `npm run board` fall back to when no real
store is on disk, which is why both print a synthetic banner on a fresh clone.

## What it does not prove

Anything about real pages. A rate computed here measures the mutation catalogue we wrote, so
it is not a benchmark to tune against either. The corpus deliberately carries ordinary
variation, nightly price movement, stock churn, campaigns starting and ending, so the
non-breaking cases are not landing on impossibly clean data. Tuning a threshold until this
corpus scores well would be fitting the detector to a fixture.
