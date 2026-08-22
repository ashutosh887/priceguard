# schemas: point the detector at your own collector

Two schema files, and a schema file is how you measure a domain this repo has never seen
without writing TypeScript. `price-board.json` declares the laptop board this repo ships
collectors for, the same declaration as `PRICE_BOARD_SCHEMA` in `src/core/domains.ts`.
`job-board.json` declares job postings, a vocabulary that shares no field with it. The 36
cases in `tests/schema-file.test.ts` score both files over the committed corpus crossed with
every staged break and require identical verdicts, so the format cannot drift away from the
code it mirrors.

Each file has seven required keys, `name`, `groupLabel`, `groups`, `fields`, `optionalFields`,
`blankGroupConsequence` and `project`, whose `group` and `fields` are dot-separated paths into
a source row. `description` is optional and never read. One more key is optional:
`expiryField`, written `{ "as": <projected key>, "reads": <dotted path> }`, declares the field
the row-expiry watcher reads. The projected field is deliberately not added to `fields`, so a
validity date that one whole board never publishes stays absent-as-information instead of
becoming a nightly null-rate alarm. An unknown key is refused rather than
ignored, because `feilds` accepted quietly would leave the real list unset. A path that reads
nothing yields absent, which the null-rate rule already counts, so a typo shows up as that
field being null on 100% of rows instead of switching a rule off in silence. There is no
expression language, on purpose. A program in a config file is a program nobody reviews.

## What reads them

```bash
npm run watch:once -- --schema schemas/job-board.json
```

It names the schema on screen, `grouping by board over 3 groups`, measuring one field, `title`, with
`company`, `locality`, `employmentType`, `postedAt` and `salaryMin` listed as absent-as-information
and not measured. That split is not a guess: on the first real capture of the three job boards
(22 Aug 2026, verbatim in `examples/job-*-capture.json`), only `title` was populated on every board.
Built In returned `company` and `posted_at` on exactly 1 row of 18, so a field list written before
that capture would have fired permanently on one whole board. On a fresh clone there is no real store
on disk, so it falls back to the committed SYNTHETIC corpus and says so in a banner before any number.

## Why `optionalFields` exists

A struck-through MRP only exists while a SKU is discounted, so `listPrice` is legitimately
null on most rows some days and broken-null on others, and no threshold separates those. The
rule is switched off for that field rather than tuned. On the job board the same exemption is
earned by measurement: employers omit pay on about half of Dice and Built In rows, remote roles
have no city, and Built In's template omits company and posted date entirely. The cost is stated
rather than hidden. If a selector for one of these genuinely breaks, nothing here notices.

## What it does not prove

The value-plausibility watcher reads `price`, `sku` and `retailer` by name, so it is not
schema-driven and reports `did not run` over rows that are not price rows. `npm run replay`
takes no `--schema`, because its pre-registered catalogue is written against price rows. No
scored corpus in this repo covers a domain of your own.
