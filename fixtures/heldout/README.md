# fixtures/heldout: a break nobody on this team authored

25 data files. 22 pseudo-runs under `WAYBACK-CROMA/`, 18 rows each, 396 rows, one per month:
12 months of Croma's old product template from 2016-11 to 2017-12, then 10 months of its new
one from 2022-01 to 2025-05. `markers.json` carries per-page marker counts and a sha256 per
page, for the 22 scored buckets and 7 census buckets. `inventory/` holds two CDX listings of
4,000 archived Croma product URLs each, so `npm run heldout:build`, the one step that needs a
network, never touches the rate-limited CDX API.

These are real captures of Croma's own pages, made by the Internet Archive, spanning a
platform migration from inline microdata to a JSON-LD block that Croma performed and nobody
here touched. Each bucket's label is counted out of the archived HTML, not assigned by
a person, and `loadHeldOutCorpus` re-derives it on every read, so hand-editing one fails
loudly. The extractor in `src/replay/heldout/extract.ts` is frozen to the 2016 template and run
forward in time. Bright Data ran nothing here, so `job.pageLoads` is `null` on every
capture and the corpus cost zero credits. The HTML itself is not committed.

## What reads it

```bash
npm run heldout
```

It scores the series offline and prints the bucket table, the boundary and both halves of
every score. Null-rate drift caught 6 of 10 post-migration captures under the shipped
rolling baseline and 10 of 10 when a capture it fired on is kept out of later baselines, with
0 false alarms out of 9 scored pre-migration captures. Status polling caught 0 of 10, with
0 of 9 false alarms, because every page here loaded. First detection is `wayback-2022-01`. The
committed fixture-selection rule, threshold 0.15 and never shown this corpus, picked that same
boundary pair out of the 22 at distance 1.000.

## What it does not prove

One retailer, one event, 10 breaks against 9 scored ordinary months, so one bucket moves every
rate visibly. Three pre-migration buckets go unscored for want of history. Row counts are fixed
at 18 by construction, so both row-count rules are structurally unable to fire and only the
null-rate signal is measured. The break is the easiest shape there is, all five fields null on
18 of 18 rows. Three of the five watchers are not scored here. We wrote the extractor, and
`npm run heldout` prints every caveat beside the numbers.
