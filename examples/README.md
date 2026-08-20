# examples: verbatim collector output

Four JSON files, one row array each, written by `bdata scraper run` against the three
Scraper Studio collectors in `collectors.json` on 18 August 2026. Nothing is edited or
reformatted. 78 rows in total, 59 of them in the three after-heal captures.

| File | Collector | Rows | Captured |
|---|---|---|---|
| `croma-capture.json` | `c_msz0s41t1e9x7iko4o` | 20 | 2026-08-18T18:58:49Z |
| `reliance-digital-capture.json` | `c_msz0s7tt1xi6d8igif` | 19 | 2026-08-18T19:10:15Z |
| `vijay-sales-capture.json` | `c_msz0s665f574kacpo` | 20 | 2026-08-18T19:00:42Z |
| `reliance-digital-capture-BEFORE-HEAL.json` | `c_msz0s7tt1xi6d8igif` | 19 | 2026-08-18T19:00:14Z |

That table is machine-read. `src/cli/import.ts` takes each collector id and capture time
from it, and `npm run build` takes the two Reliance timestamps for the heal page, so a
missing row fails the build rather than ageing quietly.

## The row shape

```json
{ "title": "Apple MacBook Air (13.6 inch, M5, 16GB, 1TB, ...)", "price": 172990,
  "list_price": 185900, "currency": "INR", "in_stock": false,
  "input": { "url": "https://www.croma.com/..." } }
```

Field names are snake_case and the seed URL arrives nested under `input`, not at the top
level. A parser that assumed otherwise failed on all 59 rows.

## What the four files show

The two Reliance files are one collector id ten minutes apart, either side of one
`scraper heal`. Every price in the BEFORE file is 100 times too large, 13939900 against
139399 on the first row, on all 19 rows, with no null anywhere. Same id in both files, so
the scraper was repaired in place.

`vijay-sales-capture.json` holds a second break, unhealed. 13 of its 20 rows omit the `title`
key entirely, absent rather than null, while `price` came back on all 20.

`in_stock` is `false` on 55 of the 59 after-heal rows, 16/20 at Croma, 19/19 at Reliance
Digital, 20/20 at Vijay Sales. Croma alone emitted a `true`, so whether the other two flags
work is unsettled.

## Reading them from a clone

```bash
npm run board -- --root fixtures/live --json
```

That prints these rows in the store shape, 21 SKUs across 3 retailers,
`"synthetic": false`.

## What it does not prove

One evening, one heal, four files. No catch rate and no false-alarm rate comes from here.
Those are measured over real archived pages in `fixtures/heldout/`, and over the labelled
SYNTHETIC corpus in `fixtures/snapshots/`. `npm run watch:once` does not read these files, it
reads `snapshots/` and falls back to the synthetic corpus.
