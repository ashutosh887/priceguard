/**
 * The heal-vs-rebuild classifier, wedge 2 of `docs/reference/failure-surface.md`.
 *
 * A site migrating to JS rendering or infinite scroll is not a selector problem a heal can
 * fix. Worker type is frozen at collector build time, the Code worker throws
 * `not_supported_in_code_worker` on any click/scroll/type, and every `tag_*` capture is
 * Browser-worker-only. Prompting a heal at such a break bills page loads three times over
 * (heal + verify re-run, on top of the run that detected it) and cannot succeed.
 *
 * Three verdicts, no fourth:
 *
 * - `rebuild-required`: the platform itself named the worker wall. Refuse the spend.
 * - `heal-eligible`: rows kept arriving while extracted fields went empty, the selector-drift
 *   shape a heal prompt is built to describe.
 * - `unclear`: everything else, each with what would settle it. A bare row collapse is
 *   deliberately unclear rather than a heal: the same shape is also what a rendering
 *   migration looks like, and this repo refuses to pick between readings an artifact does
 *   not distinguish (the same policy as the empty-array branch in `src/brightdata/snapshot.ts`).
 *
 * NO INFERENCE BEYOND THE ARTIFACT. This function reads only what we already hold: the job
 * metadata and rows of one stored snapshot, and the baseline computed before it.
 *
 * **UNVERIFIED-AGAINST-A-LIVE-THROW.** We have never seen a live throw, and the pinned
 * package cannot confirm the wire shape: grep over `@brightdata/cli@0.3.5`'s `dist/`
 * returns zero occurrences of the literal token. What the source does show is that the
 * token can only arrive as free text, never as structured code:
 *
 * - `dist/utils/client.js:95-109`: on a non-2xx the CLI throws `new Error("Error: <raw body>")`,
 *   so a worker-side failure surfaces as prose on stderr.
 * - `dist/commands/scraper.js:191` (`clean_error_message`) and `:202-221`
 *   (`build_heal_envelope`) carry that prose into a heal envelope's `error` field verbatim.
 *
 * This module therefore builds against the documented error class through the same lifting
 * layer every other reader uses (`rebuildCodeFromMessage`, applied to both `job.errorCode`
 * and `job.errorMessage`). If a live throw ever shows up shaped differently, the fix belongs
 * in the lift, not here.
 */

import { REBUILD_ERROR_CODE, rebuildCodeFromMessage } from '../brightdata/index.js';
import type { Baseline, ExtractedField, Snapshot } from '../core/types.js';
import {
  EXTRACTED_FIELDS,
  SEMANTICALLY_OPTIONAL_FIELDS,
} from '../core/types.js';
import { DEFAULT_DRIFT_CONFIG } from '../watch/config.js';
import { formatRate, rowCountFloor, roundTo } from '../watch/stats.js';

/** The verdicts, exactly three. */
export type HealVerdict = 'rebuild-required' | 'heal-eligible' | 'unclear';

/** One classification, carrying its own justification so callers never re-derive it. */
export interface Classification {
  verdict: HealVerdict;
  /** One sentence, plain prose, printable as-is next to a cost estimate or a refusal. */
  reason: string;
  /**
   * The evidence line quoted verbatim. Present only for `rebuild-required`, where the quote
   * is the whole argument; `null` for the other two verdicts.
   */
  evidenceLine: string | null;
  /**
   * What would settle an `unclear` call, as one sentence. `null` for the other two verdicts,
   * which are already settled by definition.
   */
  settle: string | null;
}

/**
 * Fields whose emptiness counts as extraction failure. `listPrice` is excluded on the same
 * grounds the drift watcher excludes it: a struck-through MRP vanishing means a sale ended,
 * and classifying a Tuesday as heal-eligible would be a false alarm wearing evidence.
 */
const OPTIONAL_FIELDS = new Set<string>(SEMANTICALLY_OPTIONAL_FIELDS);

const MEASURED_FIELDS: readonly ExtractedField[] = EXTRACTED_FIELDS.filter(
  (field) => !OPTIONAL_FIELDS.has(field),
);

interface FieldBreak {
  field: ExtractedField;
  nullRows: number;
  observedRate: number;
  baselineRate: number;
}

/**
 * Classify one broken capture against its baseline, before anyone spends anything.
 *
 * Pure: no I/O, no clock, no platform calls. The CLI prints the verdict before the first
 * billed command and refuses rebuilds outright with `--go`; `runHealLoop` keeps its own
 * identical refusal as defense in depth behind this one.
 */
export function classifyHeal(broken: Snapshot, baseline: Baseline | null): Classification {
  if (isRebuildSignal(broken)) {
    const quotedInMessage = broken.job.errorMessage?.includes(REBUILD_ERROR_CODE) === true;
    return {
      verdict: 'rebuild-required',
      reason:
        `the run failed on ${REBUILD_ERROR_CODE}, a browser-only call the collector's frozen ` +
        'Code worker cannot execute, and no heal prompt can change a worker type fixed at build time.',
      evidenceLine: quotedInMessage
        ? broken.job.errorMessage
        : `job.errorCode '${REBUILD_ERROR_CODE}'`,
      settle: null,
    };
  }

  const rowCount = broken.rows.length;
  const breaks = fieldBreaksOf(broken.rows, baseline);
  const collapsed = isCollapsed(broken, baseline);

  // Selector drift: rows held while fields emptied. Needs a baseline, because "emptied" is a
  // comparison against normal, and needs rows still arriving, because a collapse changes the
  // question entirely.
  if (!collapsed && breaks.length > 0) {
    const named = breaks
      .map((b) => `${b.field} (${formatRate(b.observedRate)} vs baseline ${formatRate(b.baselineRate)})`)
      .join(', ');
    return {
      verdict: 'heal-eligible',
      reason:
        `${named} went empty while all ${rowCount} rows kept arriving: selectors moved but row ` +
        'selection still works, which is what a heal prompt repairs.',
      evidenceLine: null,
      settle: null,
    };
  }

  if (collapsed) {
    const usual =
      baseline === null
        ? ''
        : ` against a usual ${roundTo(baseline.rowCount.mean, 1)} rows`;
    return {
      verdict: 'unclear',
      reason:
        `row selection collapsed to ${rowCount} rows${usual} with no worker error named: this is ` +
        'either discovery or selectors, which a heal fixes, or a move to client-side rendering ' +
        'the frozen Code worker cannot follow.',
      evidenceLine: null,
      settle:
        `an error line naming ${REBUILD_ERROR_CODE} would prove the rebuild; short of that, ` +
        'whoever holds --go owns the call.',
    };
  }

  if (baseline === null) {
    return {
      verdict: 'unclear',
      reason:
        'no baseline exists yet, so neither the row count nor the field rates have a normal ' +
        'to be read against.',
      evidenceLine: null,
      settle:
        'one more capture to build a baseline, or an error line naming ' +
        `${REBUILD_ERROR_CODE}.`,
    };
  }

  const trouble = otherTroubleOf(broken);
  if (trouble !== null) {
    return {
      verdict: 'unclear',
      reason:
        `the job reports ${trouble}, which names no browser-only limit, and neither the row ` +
        'count nor any measured field moved far enough to classify.',
      evidenceLine: null,
      settle: `an error line naming ${REBUILD_ERROR_CODE} would settle it.`,
    };
  }

  return {
    verdict: 'unclear',
    reason:
      'nothing in this capture reports a failure: rows and fields sit inside their baseline, ' +
      'so there is no break here to classify.',
    evidenceLine: null,
    settle: 'a failing capture; this one gives the classifier no break to read.',
  };
}

/* ------------------------------------------------------------------ the signals -- */

/**
 * The one artifact-level proof of a rebuild: the platform naming the worker wall.
 *
 * Read through both fields, because the code can be lifted into `job.errorCode` upstream or
 * arrive only inside the message line, depending on which surface carried it.
 */
function isRebuildSignal(broken: Snapshot): boolean {
  return (
    broken.job.errorCode?.includes(REBUILD_ERROR_CODE) === true ||
    rebuildCodeFromMessage(broken.job.errorMessage) !== null
  );
}

/** Per-field emptiness that trips the same margins the drift watcher defends. */
function fieldBreaksOf(rows: Snapshot['rows'], baseline: Baseline | null): FieldBreak[] {
  if (baseline === null) return [];

  const rowCount = rows.length;
  if (rowCount < DEFAULT_DRIFT_CONFIG.minRowsForNullRateCheck) return [];

  const breaks: FieldBreak[] = [];
  for (const field of MEASURED_FIELDS) {
    const nullRows = rows.filter((row) => row[field] === null).length;
    if (nullRows < DEFAULT_DRIFT_CONFIG.minNullRowsToTrip) continue;

    const observedRate = nullRows / rowCount;
    const baselineRate = baseline.nullRate[field] ?? 0;
    const margin =
      DEFAULT_DRIFT_CONFIG.fieldNullRateMargin[field] ?? DEFAULT_DRIFT_CONFIG.defaultNullRateMargin;

    if (observedRate - baselineRate > margin) {
      breaks.push({ field, nullRows, observedRate, baselineRate });
    }
  }
  return breaks;
}

/**
 * Row-count collapse, by the watcher's own floor so the classifier and the detector cannot
 * disagree about what "collapsed" means.
 *
 * An empty snapshot on `ready` collapses even at cold start, mirroring
 * `fireOnEmptyReadyWithoutBaseline`. A baseline mean below `minBaselineMeanRows` disables the
 * proportional rule entirely, exactly as `checkRowCountCollapse` does: on four rows, losing
 * two is noise, not evidence.
 */
function isCollapsed(broken: Snapshot, baseline: Baseline | null): boolean {
  if (broken.status === 'ready' && broken.rows.length === 0) return true;
  if (baseline === null || baseline.rowCount.mean < DEFAULT_DRIFT_CONFIG.minBaselineMeanRows) {
    return false;
  }
  const floor = rowCountFloor(
    baseline.rowCount.mean,
    baseline.rowCount.stdDev,
    DEFAULT_DRIFT_CONFIG.maxDropRatio,
    DEFAULT_DRIFT_CONFIG.rowCountZScore,
  );
  return broken.rows.length < floor;
}

/** Trouble short of a rebuild: another error code, or a status that admits failure. */
function otherTroubleOf(broken: Snapshot): string | null {
  if (broken.job.errorCode !== null && broken.job.errorCode.trim().length > 0) {
    return `errorCode '${broken.job.errorCode}'`;
  }
  if (broken.status === 'failed') return "status 'failed'";
  if (broken.status === 'expired') return "status 'expired'";
  return null;
}
