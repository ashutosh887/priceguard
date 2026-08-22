/**
 * The expiry signal. The fifth statistic, and the only one that needs **no history at all**.
 *
 * Every rule above it answers a question about this capture compared against something else:
 * a baseline summary, peer rows, or the previous capture's actual rows. There is one failure
 * that carries its own proof inside the rows:
 *
 * > A board serves a cached or not-found template with HTTP 200. The rows are last week's.
 * > Every posting on it advertises a validity window that has since closed. Nothing is null,
 * > every value is real, the job reports `ready`, and `validThrough < capturedAt` on every
 * > dated row says the bytes predate their own expiry stamps.
 *
 * A live board always has openings whose windows are open. Every advertised window having
 * lapsed at once has no honest reading left, and it is readable from a single capture, which
 * is exactly what the freshness rule cannot do: `row-freshness` needs the previous capture's
 * rows, so on night one of a collector, or on a domain whose schema declares an expiry field,
 * there was no net at all against this shape until now.
 *
 * ## Generic over the domain, or silent
 *
 * Which field carries the expiry is the domain's declaration, not this file's assumption:
 * `DriftSchema.expiryField`, set on `JOB_BOARD_SCHEMA` as `{ path: 'validThrough' }`. A schema
 * that declares none, like the price board, gets a verdict that says the watcher did not apply
 * rather than a quiet one that looks like a clean bill of health; the two print differently in
 * evidence, because a signal that silently did not run is indistinguishable from a signal that
 * found nothing, and that confusion is the failure this repo exists to catch.
 *
 * The value is read off the projected row, beside the measured fields but deliberately not in
 * them: Wellfound never publishes `validThrough`, so measuring its null rate would fire
 * permanently on one group. Here absence is simply "no opinion about this row".
 *
 * ## The rule, and where tolerance lives
 *
 * Count dated rows, count expired ones (`Date.parse(validThrough) < Date.parse(capturedAt)`,
 * strict, zero grace), and fire when the share reaches `expiredShareToFire`: 1 by default,
 * every dated row. Boards purge lazily, so a minority lapsed is an ordinary day and the share
 * threshold is set past all of it; the full argument and the cost, a blind spot for partial
 * caches, sit in `ExpiryConfig.expiredShareToFire`.
 *
 * Verdicts are classed `data-stale` and reuse its conventions, including `watch:once`'s exit
 * code for that class wherever this watcher is composed: like `row-freshness`, there is
 * nothing to heal here. The extraction read the page it was served; what needs looking at is
 * what the URL is serving.
 */

import type { ProductRow, Snapshot, Verdict, Watcher } from '../core/types.js';
import type { DriftSchema } from '../core/schema.js';
import { PRICE_BOARD_SCHEMA } from '../core/domains.js';
import type { ExpiryConfig } from './config.js';
import { resolveExpiryConfig } from './config.js';
import { toVerdict } from './platform-signals.js';
import { roundTo } from './stats.js';

const WATCHER_NAME = 'row-expiry';

/** Evidence keys are strings the demo prints verbatim, so they are built in one place. */
type Evidence = Record<string, number | string | null>;

export interface ExpiryWatcherOptions<TRow> {
  /** Defaults to the price board, like every other watcher in this directory. */
  schema?: DriftSchema<TRow>;
  config?: Partial<ExpiryConfig>;
}

/**
 * The watcher that reads each row's own answer to "until when am I true?".
 *
 * Complementary, never cumulative, like the freshness and plausibility signals: every verdict
 * it returns is classed `data-stale`, a call no other class describes. It takes no baseline and
 * no prior capture, and that absence is the point: the proof it reads is inside the row.
 */
export function createExpiryWatcher<TRow = ProductRow>(
  options: ExpiryWatcherOptions<TRow> = {},
): Watcher<TRow> {
  const config = resolveExpiryConfig(options.config);
  const schema = options.schema ?? (PRICE_BOARD_SCHEMA as DriftSchema<TRow>);

  return {
    name: WATCHER_NAME,
    evaluate: (snapshot) => evaluateExpiry(snapshot, config, schema),
  };
}

function evaluateExpiry<TRow>(
  snapshot: Snapshot<TRow>,
  config: ExpiryConfig,
  schema: DriftSchema<TRow>,
): Verdict {
  const evidence: Evidence = { status: snapshot.status, rowCount: snapshot.rows.length };
  const quiet = (): Verdict => toVerdict(WATCHER_NAME, snapshot, [], evidence, 'data-stale');

  const expiryField = schema.expiryField;
  if (expiryField === undefined) {
    // Declared not-applicable rather than quietly quiet: "this rule did not run" and "the board
    // is fresh" must not look alike anywhere in this repo's output.
    evidence['applicable'] =
      `no, the ${schema.name} schema declares no expiry field, so there is nothing to read`;
    return quiet();
  }
  evidence['applicable'] = `yes, via ${schema.name}.${expiryField.path}`;
  evidence['capturedAt'] = snapshot.capturedAt;

  // Rows are only worth judging once the run has finished producing them. On `running` the
  // extraction is in flight; on anything else the status watcher has already spoken and the
  // rows mean nothing. Same refusal as every other rule here.
  if (snapshot.status !== 'ready') {
    evidence['judged'] = 'no, status is not ready';
    return quiet();
  }

  const capturedMs = Date.parse(snapshot.capturedAt);
  let dated = 0;
  let expired = 0;
  let unpublished = 0;
  let unreadable = 0;

  for (const row of snapshot.rows) {
    // Read through the projection, not off the raw row: the schema's `project` is the single
    // place a domain's vocabulary is allowed to differ from the measured shape.
    const raw = schema.project(row).fields[expiryField.path];
    if (raw === null || raw === undefined) {
      unpublished += 1;
      continue;
    }
    const ms = Date.parse(String(raw));
    if (Number.isNaN(ms)) {
      // A malformed date is an extraction artefact, not proof of staleness. Skipped rather than
      // counted either way; printed so a board full of them is visible instead of silently clean.
      unreadable += 1;
      continue;
    }
    dated += 1;
    if (ms < capturedMs) expired += 1;
  }

  evidence['datedRows'] = dated;
  evidence['expiredRows'] = expired;
  evidence['unpublishedRows'] = unpublished;
  if (unreadable > 0) evidence['unreadableDates'] = unreadable;
  evidence['expiredShare'] = dated === 0 ? null : roundTo(expired / dated, 4);
  evidence['threshold'] = config.expiredShareToFire;

  if (dated < config.minDatedRows) {
    evidence['judged'] = `no, ${dated} dated rows < ${config.minDatedRows}`;
    return quiet();
  }

  const share = expired / dated;
  if (share < config.expiredShareToFire) {
    // Recorded even when quiet, like every block that prints its evidence: a board that is
    // genuinely alive must be distinguishable from a rule that had nothing to say.
    evidence['judged'] = `no, ${dated - expired} of ${dated} windows are still open`;
    return quiet();
  }
  evidence['judged'] = 'yes';

  const fieldLabel = `${schema.name}.${expiryField.path}`;
  const reasons = [
    `every one of ${dated} rows carrying an expiry (${fieldLabel}) expires before this capture's ` +
      `timestamp (${snapshot.capturedAt}): all ${expired} advertised windows have already closed while ` +
      `the page still serves them. A live board would still be listing rows whose window is open, ` +
      `so these bytes predate their own expiry stamps`,
  ];
  return toVerdict(WATCHER_NAME, snapshot, reasons, evidence, 'data-stale');
}
