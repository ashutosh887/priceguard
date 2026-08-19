# Schema files

A schema file is how you point PriceGuard's detector at **your** Bright Data collector without
touching TypeScript.

```bash
npm run watch:once -- --schema schemas/job-board.json
```

The two files here are the repo's own built-in domains, written in the format. `price-board.json`
is the same declaration as `PRICE_BOARD_SCHEMA` in [`src/core/schema.ts`](../src/core/schema.ts)'s
neighbour [`src/core/domains.ts`](../src/core/domains.ts), and
[`tests/schema-file.test.ts`](../tests/schema-file.test.ts) scores both of them over the committed
corpus crossed with every staged break and requires **identical verdicts** — so the format cannot
quietly drift away from the code it mirrors.

Captures go where they always go: `snapshots/<collectorId>/<capturedAt>-<snapshotId>.json`, which
is what `npm run capture` and `npm run import` write. `--schema` changes how those rows are *read*,
not where they live. With a schema file the store stops validating rows as price rows and only
requires each one to be a JSON object; your paths are then the sole claim about their shape.

## The whole format

```json
{
  "name": "price-board",
  "groupLabel": "retailer",
  "groups": ["croma", "reliance_digital", "vijay_sales"],
  "fields": ["title", "price", "listPrice", "currency", "inStock"],
  "optionalFields": ["listPrice"],
  "blankGroupConsequence": "its column on the board is blank",
  "project": {
    "group": "retailer",
    "fields": {
      "title": "title",
      "price": "price",
      "listPrice": "listPrice",
      "currency": "currency",
      "inStock": "inStock"
    }
  }
}
```

Every key is required. An unknown key is **rejected**, not ignored: `feilds` silently accepted
would leave the real list unset, and a rule running on something nobody chose is the exact failure
this project exists to catch.

| Key | What it declares |
|---|---|
| `name` | Labels the schema in reason strings and in the banner `watch:once` prints, so a run is traceable to a file. |
| `description` | Optional, free-form, never read by the detector. For whoever opens the file next. |
| `groupLabel` | The human word for one group — `retailer`, `board`, `warehouse`. It is pasted into evidence keys (`retailerRowCount.croma`), so no whitespace: `job boardRowCount.shine` is a key nobody can grep for. |
| `groups` | Every group, **enumerated**, including ones that may return nothing tonight. |
| `fields` | The fields a null rate is measured over. Leave out anything you *supply* as an input — a seed URL or a key you assign cannot go null, and would only dilute the statistic. |
| `optionalFields` | Fields whose absence is information rather than breakage. Must be a subset of `fields`. See below; this is the one that matters. |
| `blankGroupConsequence` | What a reader loses when one group goes blank, in their words. Appended to the collapse reason, so write the consequence and not the statistic — the statistic is already in the sentence. |
| `project.group` | Path to the group key on a source row. |
| `project.fields` | One path per declared field. Every field needs one, and a path for a field you did not declare is refused. |

### Paths, and why there is nothing else

A path is dot-separated keys: `price`, `input.url`, `offers.price`. A numeric segment indexes an
array, so `offers.0.price` works on payloads that sometimes wrap one offer in a list. Nesting is
not a hypothetical — the real captures in [`examples/`](../examples) return the input URL under
`input`, and the parser that assumed otherwise failed on all 59 rows of the first live capture.

A path that reads nothing — a missing key, a `null` on the way down, a string where an object was
expected — yields *absent*, which the null-rate rule already measures. That is the right collapse:
"the page had no such field" and "this row is not shaped the way the schema thinks" are the same
event as far as a null count is concerned. The practical consequence is worth knowing: **a typo in
a path shows up as that field being null on 100% of rows**, so it fires loudly on the first run
instead of disabling a rule in silence. A `project.group` that reads nothing does the same — every
declared group reports 0 rows and the per-group rule fires on all of them at once.

There is deliberately **no expression language**. No formula per field, no coalescing of two
candidate paths, no deriving a group from a URL host. Each of those is a program, and a program in
a config file is a program nobody reviews, that cannot be diffed usefully, and that fails in ways
whose blame lands on the detector. Names and paths are auditable by whoever has to trust the alert
at 2am. Anything a path cannot express belongs in a normaliser upstream of the store, where it is
code and gets tested like code.

## Why `optionalFields` exists

This is the least obvious idea in the detector and the one most likely to be deleted by someone
tidying up. It is not a "nullable fields" list, and it is not a looser threshold.

The null-rate rule fires when a field is null far more often tonight than it was across the
baseline window. That works because, for most fields, a null means one thing: extraction failed.
A price is on every listed product page; if `price` comes back null on 30 of 30 rows, the selector
is broken, full stop.

`listPrice` broke that assumption and forced this list. A struck-through MRP only exists **while a
SKU is discounted**. On a day with no promotions running it is legitimately null on ~80% of rows,
against a baseline of ~20% gathered during a sale. So consider what a threshold would have to be:

- Tight enough to catch the selector genuinely breaking → it fires every quiet Tuesday. A detector
  that cries wolf nightly is *worse* than the status polling it replaces, because people stop
  reading it and then it is not there for the night that matters.
- Loose enough to sleep through a quiet Tuesday → it also sleeps through the field vanishing
  entirely, because 80% legitimate and 100% broken are not far apart.

There is no number in between. The rule was never measuring extraction health on that field, so it
is switched **off** for that field rather than tuned. A number tuned until the trap case passes is
worse than no rule at all: it looks like evidence.

And here is the part only you can supply. **A field that is usually absent and a field that just
broke look identical to a null count.** Nothing in the data distinguishes them — same nulls, same
rate, same rows. Only the domain knows which is which. On job postings the same field is
`salaryMonthlyMin`: most Indian employers decline to publish a salary, and they encode that
refusal three different ways (omitted, the literal string "Not Disclosed", or a zero), so a null
rate over it measures employer disclosure habits and never extraction health. Different vocabulary,
identical argument.

So `optionalFields` is required even when the answer is `[]`. An empty list is a *claim* — "no
field in this domain is absent-as-information" — and a schema author who has not thought about that
claim has probably got it wrong. Listing every field is refused for the mirror reason: it switches
the null-rate rule off completely, and a domain with no field worth measuring is not a schema
problem.

**The cost, stated rather than hidden:** if the `listPrice` selector genuinely breaks, nothing
notices. That is an accepted blind spot, taken on the field the board's decision depends on least —
a buyer calls on the live selling price, not the struck-through one. Choose yours the same way.

## What the loader refuses

Every message names the key and the consequence, because the person reading it is editing a JSON
file, not debugging the loader.

- not valid JSON, or a top level that is not an object
- a missing required key — all of them at once, plus what to copy
- an unknown key, at the top level or under `project`
- `groups` empty, duplicated, or using the reserved sentinel name
- `fields` empty or duplicated
- `optionalFields` naming a field `fields` does not declare, or naming all of them
- `project.fields` missing a path for a declared field, or carrying one for a field that is not
  declared
- a path that is empty, not a string, or has an empty segment (`stock..quantity`)
- a `groupLabel` with whitespace in it

## What `--schema` does not carry across

The **value-plausibility** watcher reads `price`, `sku` and `retailer` by name. It is the one part
of the detector that is not schema-driven, so under `--schema` it prints `did not run` rather than
`plausible` — a signal that silently did not run is indistinguishable from one that found nothing.
The staged breaks behind `--break` are price-board failures for the same reason (they edit `price`,
`listPrice` and `retailer`), so that flag reports why it stood down rather than pretending.

`npm run replay` takes no `--schema`, deliberately. Its whole value is a **pre-registered** catch
rate and false-alarm rate over one named catalogue of failure shapes, and every shape in that
catalogue is written against price rows. A replay of your domain would need your own catalogue, and
a number produced from one would not be the number this submission registered.
