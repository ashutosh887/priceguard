/**
 * The corpus plan: which archived pages go into the held-out set, decided by a rule.
 *
 * Nothing here was chosen by looking at an extraction result. The months come off capture
 * counts in the CDX inventory, the pages come off a lexicographic sort, and the size of a
 * bucket is a constant. That ordering matters: "we picked the months that worked" is the same
 * objection as "you produced your own fixtures", one level up.
 */

/** The collector these pseudo-runs are filed under. Not a Bright Data collector; nothing ran. */
export const HELDOUT_COLLECTOR_ID = 'WAYBACK-CROMA';

/** Where the committed corpus lives, relative to the repo root. */
export const HELDOUT_ROOT = 'fixtures/heldout';

/**
 * Rows per pseudo-run, held **constant by construction** — and this is a measurement decision,
 * not a convenience.
 *
 * Wayback's capture dates are irregular: a month in which the Internet Archive crawled Croma
 * hard would produce a fat bucket and a quiet month a thin one, so a row count bucketed this way
 * measures the *archive's* crawl schedule rather than the retailer's site. The drift watcher has
 * two rules that read row counts (whole-run collapse and per-group collapse) and both would be
 * reading that noise as signal. Fixing every bucket at the same size takes them off the table
 * entirely: they cannot fire, so they cannot be credited. What is left is the null-rate /
 * field-presence signal, which is the only thing this corpus is honestly able to measure.
 *
 * 18 clears `minRowsForNullRateCheck` (8) with room, and `minNullRowsToTrip` (4) is 22% of it.
 */
export const ROWS_PER_BUCKET = 18;

/**
 * Candidate captures considered per month, before any are dropped.
 *
 * `ROWS_PER_BUCKET` plus slack: the Internet Archive stores the occasional error page under a
 * product URL, two archived URLs can carry the same product id, and a capture listed in the CDX
 * inventory does not always retrieve. Walking the month's captures in sorted order and keeping the
 * first 18 that retrieve keeps the selection deterministic and independent of anything in the
 * pages themselves.
 *
 * A month that cannot reach 18 from these 30 is **dropped**, and `heldout:build` prints it. The
 * criterion is retrieval, never content: the build has not looked at a single extracted field by
 * the time it decides.
 */
export const CANDIDATES_PER_MONTH = 30;

/**
 * The pre-migration months: every month from 2016-11 with at least 25 captures in the inventory,
 * through the end of 2017.
 *
 * 2016-11 is where the run starts because that is where Croma's microdata rollout lands — the
 * census months below are the evidence, and they are committed rather than described. 2017-06 and
 * 2017-09 are absent because the inventory holds 2 and 22 captures for them; the cut is the
 * capture count, not anything about what those months contain.
 */
export const OLD_MONTHS: readonly string[] = [
  '201611', '201612', '201701', '201702', '201703', '201704',
  '201705', '201707', '201708', '201710', '201711', '201712',
];

/**
 * The post-migration months: every month from 2022 on with at least 100 captures in the
 * inventory.
 *
 * A higher bar than the old side because the 2022+ inventory is much denser and 100 still leaves
 * ten months spread across four years. They are not contiguous, and that is the migration's own
 * shape rather than a choice — see caveat (c) in the README.
 */
export const NEW_MONTHS: readonly string[] = [
  '202201', '202205', '202208', '202212', '202306',
  '202412', '202501', '202502', '202503', '202505',
];

/**
 * Months sampled only to locate the boundary, never scored.
 *
 * Croma ran a *third*, earlier template before the microdata one — same visual layout, no
 * `itemprop` anywhere, the price in an `<h2>`. These months are fetched at a smaller sample size
 * and their marker counts committed, so the claim "the old era starts in 2016-11" is a number a
 * reader can check instead of a sentence they have to accept.
 */
export const CENSUS_MONTHS: readonly string[] = [
  '201604', '201605', '201606', '201607', '201608', '201609', '201610',
];

export const CENSUS_PER_MONTH = 12;

/** The two CDX inventories, and which months each one serves. */
export const INVENTORIES = {
  old: 'croma-cdx-2015-2018.json',
  new: 'croma-cdx-2022-2026.json',
} as const;

/** `201611` -> `2016-11-01T00:00:00.000Z`. */
export function bucketCapturedAt(month: string): string {
  return `${month.slice(0, 4)}-${month.slice(4, 6)}-01T00:00:00.000Z`;
}

/** `201611` -> `wayback-2016-11`. Sorts chronologically, and is a legal path segment. */
export function bucketSnapshotId(month: string): string {
  return `wayback-${month.slice(0, 4)}-${month.slice(4, 6)}`;
}
