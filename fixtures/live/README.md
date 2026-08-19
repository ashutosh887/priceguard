# fixtures/live — REAL captures, committed on purpose

Every file under this directory is an unedited real capture from a Scraper Studio collector,
parsed into the snapshot-store shape (`<collectorId>/<capturedAt>-<snapshotId>.json`) and
nothing else. No price, title or stock flag has been touched; the raw rows they were built
from are in `examples/` and the parse that produced them is `npm run import`.

| Collector | Retailer | Captured (UTC) | Rows |
|---|---|---|---|
| `c_msz0s41t1e9x7iko4o` | croma | 2026-08-18T18:58:49Z | 20 |
| `c_msz0s665f574kacpo` | vijay_sales | 2026-08-18T19:00:42Z | 20 |
| `c_msz0s7tt1xi6d8igif` | reliance_digital | 2026-08-18T19:10:15Z | 19 |

The Reliance Digital capture is the one taken **after** the heal. Its pre-heal twin — the same
collector id, ten minutes earlier, every price 100× too large — is kept as raw rows in
`examples/reliance-digital-capture-BEFORE-HEAL.json` rather than here, so that nothing in this
store carries a price that was never true.

## Why they are committed

Bright Data deletes batch results after 16 days (real-time after 7). These were captured on
18 August 2026 and judging runs into September, so by the time anyone reads this the snapshots
are gone from the platform and cannot be fetched again without paying for a fresh run. Committing
them is what makes the headline artifact reproducible from a clone:

```bash
npx tsx src/cli/board.ts --root fixtures/live --json
```

That command reads only these files. It contacts nothing, spends no credit, and prints the same
real capture the README describes — 21 SKUs across 3 retailers, with `"synthetic": false`.

Contrast `fixtures/snapshots/`, which is generated data and says so in its own README. Nothing
here is generated.
