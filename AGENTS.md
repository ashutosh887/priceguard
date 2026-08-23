# AGENTS.md

Hackathon submission ("Into the Scrape-Verse", WeMakeDevs × Bright Data). PriceGuard is a
**detector** that watches extracted rows, not job status. Submission ships **22 Aug 2026**;
deadline treated as 00:00 IST 23 Aug. Read `CLAUDE.md` too; this file covers what agents get wrong.

**Session start:** `docs/notes/next-session.md` (gitignored, exists locally only), then
`docs/README.md`. `docs/notes/FINAL.md` is the locked contract; do not re-open decided questions.

## Verified commands

| Command | Notes |
|---|---|
| `npm test` | 1111 tests / 27 files, ~5s, no network, no credits |
| `npx vitest run tests/watch.test.ts` | single file; add `-t "name"` for one test |
| `npm run typecheck` | strict TS, `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes` |
| `npm run preflight` | 17 checks; gates `scripts/deploy.sh`; 1 weak warning today (`<!-- DEMO_VIDEO_URL -->`) |
| `npm run replay` · `npm run heldout` | exit non-zero if row-drift stops beating status polling |
| `./scripts/deploy.sh` | **the only deploy.** A push builds but leaves the canonical alias on the old deployment |

`npm run watch:once -- --break <shape>` exits non-zero **by design** — don't chain it after `&&`.
After any deploy, curl `/api/status` and `/api/refresh`, not just the page; the page has returned
200 while both endpoints errored.

## Credits — the one way to cause real damage

Scraper Studio bills **1 credit per page load** against a 5,000/mo pool. `capture`, `heal`,
`collectors:create` are **dry by default**: they print cost first and need `--go` plus
`BRIGHTDATA_API_KEY`. An audit agent once spent 39 credits because an ambient `bdata login`
authenticated without a key — "no key configured" is not "no credits at risk". **Never pass
`--go` or spend a credit without asking the owner.** Check `bdata budget` before and after runs.

- CLI pinned: `npx -p @brightdata/cli@0.3.5 bdata ...`. Envelope shape is v0.3-specific; never
  `--legacy-output`. Every create/run/heal/approve writes `-o docs/runs/<cmd>-<timestamp>.json`.
- Collector IDs survive heals and are immutable identity. New IDs go into `collectors.json`
  immediately.
- Scrapers come only from Scraper Studio (`bdata scraper create`). Hand-rolled scraping breaks
  the event rules.

## Invariants preflight enforces (fail the build, don't argue them)

- `dependencies` in package.json stays empty. `mongodb` lives in `optionalDependencies` and is
  imported **only inside `src/archive/`**. Nothing reachable from `src/cli/site.ts` may import
  `src/archive/`.
- The rendered pages are a pure function of committed files. A page cannot show evidence the repo
  doesn't hold. Site transcripts under `src/site/transcripts/` are captured output — recapture
  with `scripts/capture-transcripts.sh`, never hand-edit; stale counts fail preflight.
- `docs/` is **gitignored**. Never commit or `git add -f` it. Anything a reader is told to run
  must work without `docs/`; the sole exception is `npm run seeds` (reads `docs/data/skus.json`),
  which the README states inline.
- Synthetic numbers always carry their banner and the real measured number leads. Report both
  halves of every score: catch rate without false-alarm rate beside it is unacceptable.
- `grep -o '<!-- [A-Z_]* -->' README.md` must return nothing before submission.
- Any change that alters a README fact (counts, ids, numbers, command names) updates the README
  **in the same commit**.

## Git and GitHub

- Conventional Commits (`feat(scope): …`) with a plain-prose body explaining why. Subject
  lowercase, no trailing period. **Never append a `Co-Authored-By: Claude` trailer.**
- Author is `ashutosh887 <ashutoshj887@gmail.com>` — already set in repo config. This account is
  the only one used for priceguard.
- The `gh` keyring holds two accounts and the wrong one (`ashutosh-ie`) is often active. It 404s
  on this repo **silently**, which has produced wrong conclusions about repo metadata and broken
  deploys. Run `gh auth switch --user ashutosh887` before any `gh` command.
- The repo is currently **private**. Flipping it public is an owner-blocked item, as is the demo
  video.

## Prose rules (apply to README, pages, and CLI output)

- **No em dashes.** Only three exemptions: the verbatim Bright Data quote, captured terminal
  transcripts, and the no-value glyph in table cells.
- Plain words, active voice. On `/` and `/board`, no project jargon (`row-drift`,
  `status-polling`, `quarantine`); tests assert those words are absent. Internal vocabulary stays
  in code, `/proof` and the CLI.
- A UI task is done when someone has looked at the built page, not when measurements pass. Twice,
  success was reported off word counts alone and the owner rejected the page.

## Platform traps

- **Atlas `SSL alert 80` / `tlsv1 alert internal error`** means the connecting IP is not on the
  MongoDB Network Access allowlist, not a TLS bug. Vercel IPs are dynamic, so the cluster needs
  `0.0.0.0/0`. Until then the live site intentionally runs the fixtures fallback path; that is
  designed behaviour, report it accurately rather than "fixing" it.
- Bright Data returns `[]` for *no rows* *and* *expired snapshot*, indistinguishably, with status
  `ready`. That ambiguity is the whole thesis; captures that are empty never enter baselines.
- Batch results are deleted server-side after 16 days. Baselines come only from our own store.

## Working style here

- Commit early in logical chunks without being asked; leave the tree clean and pushed at end of
  session.
- **Comment hygiene:** no chatty or throwaway comments. A comment earns its place by carrying a
  fact the code cannot say (why a number, what breaks if removed). Trim while editing; never
  leave narration of the change you just made.
- Long agent fan-outs: macOS sleep kills background subagents mid-response. Run
  `caffeinate -dimsu -t 5400 &` first, and verify a dead agent actually wrote its files before
  resuming it.
- Do-not-build (standing): provenance/signing layers, a generic scraper-health dashboard frame,
  notifications/accounts, marketing this as "self-healing scrapers". The detector is the pitch.
