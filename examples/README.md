# Example structured output

Verbatim output from the three Scraper Studio collectors. **Nothing here is edited, reordered
or prettified** — these are the bytes `bdata scraper run` wrote, copied out of the run
envelopes.

| File | Collector | Rows | Captured |
|---|---|---|---|
| `croma-capture.json` | `c_msz0s41t1e9x7iko4o` | 20 | 2026-08-18T18:58:49Z |
| `reliance-digital-capture.json` | `c_msz0s7tt1xi6d8igif` | 19 | 2026-08-18T19:10:15Z |
| `vijay-sales-capture.json` | `c_msz0s665f574kacpo` | 20 | 2026-08-18T19:00:42Z |
| `reliance-digital-capture-BEFORE-HEAL.json` | `c_msz0s7tt1xi6d8igif` | 19 | 2026-08-18T19:00:14Z |

## The row shape

```json
{
  "title": "Apple MacBook Air (13.6 inch, M5, 16GB, 1TB, macOS Tahoe, Midnight)",
  "price": 172990,
  "list_price": 185900,
  "currency": "INR",
  "in_stock": false,
  "input": { "url": "https://www.croma.com/..." }
}
```

The input URL comes back nested under `input` rather than at the top level. That is worth
knowing before you write a parser against it; ours assumed otherwise and failed on all 59
rows of the first live capture.

## The two Reliance Digital files are the point

They are the same collector, ten minutes apart, either side of one `scraper heal`.

```
$ diff <(jq -r '.[0] | "\(.price) \(.list_price)"' reliance-digital-capture-BEFORE-HEAL.json) \
       <(jq -r '.[0] | "\(.price) \(.list_price)"' reliance-digital-capture.json)
< 13939900 14990000
> 139399 149900
```

Every price in the "before" file is **100× too large**. That page shows ₹1,39,399;
`offers.price` in its JSON-LD is the string `"139399.00"`, and the collector description we
wrote said *"digits only"* — which strips the decimal point along with the currency symbol.
Nineteen rows, all wrong, all plausible-looking, and **not one null anywhere**.

That last part matters. A watcher polling job status sees `ready` and stays quiet. A watcher
counting rows sees 19 of 19. A watcher measuring null rates sees 0%. All three are correct
and all three are useless here, which is why the repo declares this failure shape as a known
blind spot rather than claiming to catch everything.

The repair, in full, is in the README. The one line worth reading twice:
**the collector id is identical in both files.** The scraper was fixed in place, not replaced.

## The Vijay Sales file has a second, unhealed break in it

`vijay-sales-capture.json` is 20 rows with **13 null titles**. Prices came back on all 20; the
title selector matched on 7. That is a partial extraction failure, sitting in the file this repo
files as its Rule 9 example output.

It is here deliberately, unedited, because it is the honest state of that collector and because
the detector this project is about calls it correctly. `src/watch/config.ts` sets the `title`
null-rate margin at **0.20**, with the argument written beside it: *a PDP without a title is a
page we failed to read, not a product without a name.* Observed rate is 13/20 = **0.65**. The
watcher fires.

So the file is two things at once: a valid capture whose prices are correct and usable, and a
live example of the failure shape the README's whole argument is about — arriving on a snapshot
the platform reported as `ready`, with a healthy row count, from a collector nobody had flagged.

We have not healed it. A heal costs credits and would replace the artifact; leaving it lets the
claim be checked rather than taken on trust:

```bash
npx tsx src/cli/board.ts --root fixtures/live --json   # or: npm run watch:once
```

## An open question about `in_stock`, stated rather than resolved

`in_stock` is `false` on **55 of the 59 rows**: 16/20 at Croma, and **20/20 and 19/19** at Vijay
Sales and Reliance Digital. Croma is the only retailer that produced a single `true`.

That asymmetry is the whole point. Croma's extractor demonstrably emits both values, so the field
works there. The other two emitted one value, every time. Either those catalogues really were
entirely out of stock that evening — plausible for M5 MacBooks a few weeks after launch — or
their selector resolves to `false` whenever it fails to find the element.

**We do not know which, and settling it costs page loads we would rather spend on the demo.**
What we can say is what it means for the detector: a uniformly `false` boolean produces **zero
nulls**, so the null-rate rule is structurally blind to it, exactly as it is blind to the 100x
prices. It is the same declared blind spot showing up a third time, in the committed data,
found by looking at the board rather than by any watcher.

## Reproducing these

```bash
npx -p @brightdata/cli@0.3.5 bdata scraper run c_msz0s41t1e9x7iko4o \
  --input-file seeds/croma.txt --timeout 3600 --json -o croma.json
```

Costs one credit per record returned — 59 for all three collectors. The seed URLs and the
cross-retailer SKU join are committed under `seeds/`.
