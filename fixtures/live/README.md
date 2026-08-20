# fixtures/live: real captures, committed on purpose

Six capture files in three directories, one per collector id in `collectors.json`, holding
118 rows from two nights. Every one is a real capture from a Scraper Studio collector, parsed
into the store shape `<collectorId>/<capturedAt>-<snapshotId>.json` by `npm run import` and
otherwise untouched. No price, title or stock flag was edited. The raw rows behind the
18 August three are in `examples/`.

| Collector | Retailer | Captured (UTC) | Rows | Nulls |
|---|---|---|---|---|
| `c_msz0s41t1e9x7iko4o` | croma | 2026-08-18T18:58:49Z | 20 | none |
| `c_msz0s41t1e9x7iko4o` | croma | 2026-08-20T12:59:54Z | 20 | none |
| `c_msz0s665f574kacpo` | vijay_sales | 2026-08-18T19:00:42Z | 20 | `title` on 13 |
| `c_msz0s665f574kacpo` | vijay_sales | 2026-08-20T13:04:05Z | 20 | `title` on 13 |
| `c_msz0s7tt1xi6d8igif` | reliance_digital | 2026-08-18T19:10:15Z | 19 | none |
| `c_msz0s7tt1xi6d8igif` | reliance_digital | 2026-08-20T13:03:04Z | 19 | `title`, `price`, `listPrice` on 3 |

Both Reliance captures are after the heal. Its pre-heal twin, the same collector id with
every price 100 times too large, stays in `examples/` as raw rows, so nothing in this store
carries a price that was never true.

## What reads it

```bash
npm run board -- --root fixtures/live --json
```

That reads these files and nothing else. It contacts no network and spends no credit, and it
prints 21 SKUs across 3 retailers, `"synthetic": false`, `latestCapturedAt` of
`2026-08-20T13:04:05.562Z`, status `ready`, and `vijay_sales` under
`stockUnreliableRetailers` because that collector never returned a `true` stock flag. Drop
`--json` and the same command serves the page on 127.0.0.1:4173.

## Why they are committed

Bright Data deletes batch results after 16 days and judging runs into September, so the
platform drops these snapshots while judging is still running, and they cannot be fetched
again without paying for a fresh run. Committing them is what makes the board reproducible
from a clone.

## What it does not prove

Two nights is not a baseline. `BASELINE_WINDOW` is 7 nights, so no watcher is scored here and
no catch rate or false-alarm rate comes from this directory. The measured scores are in
`fixtures/heldout/`, over real archived pages, and the staged ones in `fixtures/snapshots/`,
labelled SYNTHETIC. The three Reliance rows that came back with no title and no price on
20 August are a real partial extraction failure nobody has healed, on a snapshot the platform
reported as `ready`.
