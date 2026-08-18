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

They are the same collector, forty-nine minutes apart, either side of one `scraper heal`.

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

## Reproducing these

```bash
npx -p @brightdata/cli@0.3.5 bdata scraper run c_msz0s41t1e9x7iko4o \
  --input-file seeds/croma.txt --timeout 3600 --json -o croma.json
```

Costs one credit per record returned — 59 for all three collectors. The seed URLs and the
cross-retailer SKU join are committed under `seeds/`.
