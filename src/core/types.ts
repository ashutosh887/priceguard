/**
 * The domain vocabulary every other module codes against.
 *
 * One rule shapes all of it: the detector reads *extracted rows*, never live pages.
 * That is what lets us replay hundreds of break events offline for zero credits, and
 * it is why `Snapshot`, not an HTTP response, is the unit everything here speaks in.
 */

/** The three Indian retailers on the board. */
export type Retailer = 'croma' | 'reliance_digital' | 'vijay_sales';

/**
 * What Bright Data reports for a collector run.
 *
 * `ready` is not success. A layout change returns `ready` with zero rows, which is the
 * exact case a status-polling watcher sleeps through.
 */
export type SnapshotStatus = 'running' | 'ready' | 'failed' | 'expired' | 'unknown';

/** One PDP extraction: a single product at a single retailer. */
export interface ProductRow {
  /** Key we assign, shared across retailers so the board can pivot on it. */
  sku: string;
  retailer: Retailer;
  url: string;
  title: string | null;
  /** Live selling price, whole rupees. `null` means extraction produced nothing. */
  price: number | null;
  /** Struck-through MRP where the page shows one. */
  listPrice: number | null;
  currency: string | null;
  inStock: boolean | null;
}

/**
 * The fields the drift watcher measures a null rate over.
 *
 * `sku`, `retailer` and `url` are excluded on purpose: we supply them as inputs, so they
 * can never go null and would only dilute the statistic.
 */
export const EXTRACTED_FIELDS = ['title', 'price', 'listPrice', 'currency', 'inStock'] as const;
export type ExtractedField = (typeof EXTRACTED_FIELDS)[number];

/**
 * Fields whose absence is *information*, not an extraction failure.
 *
 * A struck-through MRP only exists while a product is discounted, so `listPrice` going null
 * across most of the catalogue means a sale ended, an ordinary Tuesday, not a broken selector.
 * Measuring a null rate over it produces a confident alert about nothing, which is the one
 * failure mode that makes a detector worse than the status polling it replaces.
 *
 * The cost is a real blind spot, stated plainly rather than hidden: if the `listPrice` selector
 * genuinely breaks, nothing here notices. It is the field the board's decision depends on least.
 */
export const SEMANTICALLY_OPTIONAL_FIELDS = ['listPrice'] as const satisfies readonly ExtractedField[];

/** What the platform told us about the run, kept verbatim where we have it. */
export interface JobMeta {
  /** Billed page loads, when the envelope reports them. */
  pageLoads: number | null;
  /** e.g. `not_supported_in_code_worker`, a rebuild signal, not a heal signal. */
  errorCode: string | null;
  errorMessage: string | null;
}

/** Set by the mutation harness. Absent on real captures from Bright Data. */
export interface SnapshotProvenance {
  /** `snapshotId` of the real capture this was derived from. */
  derivedFrom: string;
  /** `Mutation.id` that produced it. */
  mutation: string;
  /** Ground truth for the replay scorer: should a correct detector fire? */
  expectBreak: boolean;
}

/** One collector run, as stored. This is the unit the whole system operates on. */
export interface Snapshot<TRow = ProductRow> {
  snapshotId: string;
  collectorId: string;
  /** ISO 8601, UTC. */
  capturedAt: string;
  status: SnapshotStatus;
  /**
   * Empty on a `ready` snapshot is the thesis of the project: it means *no rows* or
   * *snapshot expired*, and the platform does not distinguish the two.
   */
  rows: TRow[];
  job: JobMeta;
  provenance?: SnapshotProvenance;
}

/** Spread of a count across the baseline window. */
export interface CountStats {
  mean: number;
  stdDev: number;
  min: number;
  max: number;
}

/** Summary statistics over a rolling window of prior snapshots. */
export interface Baseline {
  collectorId: string;
  /** Snapshots the stats came from, oldest first. */
  sampleIds: string[];
  rowCount: CountStats;
  /**
   * Row count per group, per retailer on the price board.
   *
   * A whole-run count cannot tell a slow site apart from a site whose discovery broke: one of
   * three retailers vanishing costs ~33% of rows, which is inside any drop threshold loose
   * enough to survive an ordinary night. Per retailer the same event is a 100% collapse, and
   * the buyer sees it as a blank column on the board, so it is worth its own rule.
   */
  rowCountByGroup: Record<string, CountStats>;
  /** Per field, the share of rows where it was `null`, in [0, 1]. */
  nullRate: Record<string, number>;
  /** ISO 8601, UTC. */
  computedAt: string;
}

/**
 * What kind of call a verdict is making.
 *
 * The two demand different things of the operator, so collapsing them into one boolean would
 * be a lie of omission:
 *
 * - `extraction-break`, *the scraper is broken.* Rows or fields stopped arriving. The response
 *   is `bdata scraper heal`: the template no longer matches the page.
 * - `value-implausible`, *the scraper is running and the number it produced is wrong.* Nothing
 *   is null, nothing is missing, the job is green, and the value cannot be true. The response is
 *   to look at the value before healing anything, because the same shape is also what a genuine
 *   pricing error at the retailer looks like, and healing a collector that is faithfully
 *   reporting a real ₹86,990 placeholder on the retailer's own page fixes nothing.
 * - `data-stale`, *the scraper is running, every value is real, and none of them is from today.*
 *   A cached or not-found template served with HTTP 200 returns the previous capture verbatim, so
 *   the board looks complete and every cell on it is yesterday's. The response is neither of the
 *   above: there is nothing wrong with the extraction to heal, and no individual value to dispute.
 *   Somebody has to look at what the URL is actually serving, a CDN cache, a soft 404, a bot
 *   wall answering 200, and healing a collector that is reading the page it was given correctly
 *   would fix nothing.
 *
 * Carried on `Verdict` rather than inferred from `watcher` so that a reader, or the CLI, or the
 * heal gate. Never has to keep a list of watcher names in its head to know what a fire means.
 *
 * **Optional on purpose.** The field was added after `status-polling` and `row-drift` shipped,
 * and both only ever make the first kind of call. Making it required would force a value into
 * every hand-built `Verdict` in the suite to say the thing that was already true by default, so
 * absent reads as `extraction-break`, see `DEFAULT_VERDICT_CLASS`.
 */
export type VerdictClass = 'extraction-break' | 'value-implausible' | 'data-stale';

/** What an absent `Verdict.kind` means. Read through `verdictClassOf`, never assumed inline. */
export const DEFAULT_VERDICT_CLASS: VerdictClass = 'extraction-break';

/** One watcher's call on one snapshot. */
export interface Verdict {
  watcher: string;
  snapshotId: string;
  fired: boolean;
  /** One line per reason. Empty when `fired` is false. */
  reasons: string[];
  /** The numbers behind the call, printed in the demo and the README table. */
  evidence: Record<string, number | string | null>;
  /** Which kind of call this is. Absent means `DEFAULT_VERDICT_CLASS`. */
  kind?: VerdictClass;
}

/** The verdict's class, with the default applied in one place. */
export function verdictClassOf(verdict: Verdict): VerdictClass {
  return verdict.kind ?? DEFAULT_VERDICT_CLASS;
}

/**
 * A break detector.
 *
 * Four implementations ship, and the comparison between the first two is the submission:
 * the naive status poller every rival builds, and the drift watcher that reads rows. The other
 * two exist because that comparison is not the whole story. `value-plausibility` reads the
 * values a green run produced, and `row-freshness` reads them against the previous capture's, so
 * each answers a question the null-rate statistic is structurally incapable of asking. All four
 * satisfy this one interface; see `src/watch/index.ts` for what each is for.
 */
export interface Watcher<TRow = ProductRow> {
  readonly name: string;
  /** `baseline` is `null` before enough history exists to compute one. */
  evaluate(snapshot: Snapshot<TRow>, baseline: Baseline | null): Verdict;
}

/**
 * A staged break, applied to a stored snapshot offline.
 *
 * Generic over the row type since the expiry shapes arrived: a job-board mutation edits
 * `validThrough`, which no price-board row carries, and the compiler should refuse the mix
 * rather than trust a cast. The default keeps every pre-existing catalogue entry and call site
 * reading exactly as it did.
 */
export interface Mutation<TRow = ProductRow> {
  id: string;
  description: string;
  /** True when a correct detector is expected to fire on the result. */
  breaking: boolean;
  apply(snapshot: Snapshot<TRow>): Snapshot<TRow>;
}

/** Injected so tests and replays are deterministic. */
export type Clock = () => Date;
