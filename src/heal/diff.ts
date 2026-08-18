/**
 * What the proposed template would actually change.
 *
 * `bdata scraper heal` parks at an approval gate and hands back `preview_result`: the rows the
 * *proposed* template produces. This module measures those rows against the broken capture with
 * the same statistic the drift watcher uses — per-field null rate — plus the thing a null rate
 * cannot see: values that were rewritten from one non-null value to another. A heal that swaps
 * the live price for the struck-through MRP shows a perfect 0% null rate and is completely wrong,
 * so "field went from null to a value" is not sufficient evidence on its own.
 *
 * Reading the preview through `parseSnapshotEnvelope` is deliberate. It is the same parser the
 * nightly run uses on real rows, so a preview that our parser cannot read is a preview whose
 * approval would break the board — and we find that out *before* approving rather than on the
 * next morning's run.
 */

import { parseSnapshotEnvelope } from '../brightdata/index.js';
import type { ExtractedField, ProductRow, Snapshot } from '../core/types.js';
import { EXTRACTED_FIELDS } from '../core/types.js';
import type { FieldDelta, FieldDeltaStatus, PreviewDiff, RowSample } from './types.js';

/** Sample rows printed under the table. Enough to spot a wrong fix, short enough to read. */
const MAX_SAMPLES = 6;

/** Values are printed in a terminal; a full product title would wrap three times. */
const MAX_VALUE_CHARS = 34;

export interface PreviewDiffContext {
  collectorId: string;
  /** ISO 8601. Only used to build the throwaway snapshot the parser needs. */
  capturedAt: string;
}

export function diffPreview(
  broken: Snapshot,
  previewResult: unknown,
  ctx: PreviewDiffContext,
): PreviewDiff {
  if (previewResult === undefined || previewResult === null) {
    return unreadable(
      broken.rows.length,
      'the heal envelope carried no preview_result (the CLI only attaches one at the ' +
        'approval gate — see gate.ts)',
    );
  }

  let preview: Snapshot;
  try {
    preview = parseSnapshotEnvelope(previewResult, {
      snapshotId: 'heal-preview',
      collectorId: ctx.collectorId,
      capturedAt: ctx.capturedAt,
    });
  } catch (error) {
    // Not a crash: an unreadable preview is a *finding*. It means the proposed template emits a
    // shape the nightly parser would reject, which is a reason to reject the heal, not a reason
    // to stop the loop.
    return unreadable(
      broken.rows.length,
      `preview_result did not parse as rows: ${(error as Error).message}`,
    );
  }

  const before = broken.rows;
  const after = preview.rows;
  const matched = matchByUrl(before, after);

  const fields = EXTRACTED_FIELDS.map((field) => fieldDelta(field, before, after, matched));
  const recovered = fields.filter((delta) => delta.status === 'recovered').length;
  const improved = fields.filter((delta) => delta.status === 'improved').length;
  const regressed = fields.filter((delta) => delta.status === 'regressed').length;

  return {
    available: true,
    reason: null,
    beforeRowCount: before.length,
    afterRowCount: after.length,
    fields,
    samples: sampleChanges(matched),
    recovered,
    regressed,
    matchedRows: matched.length,
    verdict: regressed > 0 ? 'mixed' : recovered + improved > 0 ? 'looks-correct' : 'no-improvement',
  };
}

function unreadable(beforeRowCount: number, reason: string): PreviewDiff {
  return {
    available: false,
    reason,
    beforeRowCount,
    afterRowCount: 0,
    fields: [],
    samples: [],
    recovered: 0,
    regressed: 0,
    matchedRows: 0,
    verdict: 'unreadable',
  };
}

/* ------------------------------------------------------------------- matching -- */

interface MatchedRow {
  url: string;
  before: ProductRow;
  after: ProductRow;
}

/**
 * Pair rows by URL, which is the only key that is an *input* on both sides.
 *
 * `sku` is ours and is derived from the URL when the template does not echo it, so matching on it
 * would beg the question the diff is asking. An unmatched row on either side is not an error — a
 * preview may cover a subset — but the count is reported, because a preview whose URLs do not
 * line up with the run is itself something a reviewer needs to see.
 */
function matchByUrl(before: readonly ProductRow[], after: readonly ProductRow[]): MatchedRow[] {
  const afterByUrl = new Map<string, ProductRow>();
  for (const row of after) afterByUrl.set(row.url, row);

  const matched: MatchedRow[] = [];
  for (const row of before) {
    const counterpart = afterByUrl.get(row.url);
    if (counterpart !== undefined) matched.push({ url: row.url, before: row, after: counterpart });
  }
  return matched;
}

/* ---------------------------------------------------------------------- deltas -- */

function fieldDelta(
  field: ExtractedField,
  before: readonly ProductRow[],
  after: readonly ProductRow[],
  matched: readonly MatchedRow[],
): FieldDelta {
  const beforeNullRows = countNulls(before, field);
  const afterNullRows = countNulls(after, field);
  const rewrittenRows = matched.filter((pair) => isRewrite(pair, field)).length;

  return {
    field,
    beforeNullRows,
    afterNullRows,
    beforeRows: before.length,
    afterRows: after.length,
    rewrittenRows,
    status: deltaStatus(nullRate(beforeNullRows, before.length), nullRate(afterNullRows, after.length)),
  };
}

/**
 * Null rate, with **no rows counted as everything null**.
 *
 * That is not a convenience default. The headline break this project exists to catch is a `ready`
 * snapshot with zero rows: `0/0` treated as "0% null" would score that as a perfectly healthy
 * field and make a preview that restores the rows look like no improvement at all. No rows means
 * no values, so the rate is 1.
 */
function nullRate(nulls: number, rows: number): number {
  return rows === 0 ? 1 : nulls / rows;
}

function deltaStatus(beforeRate: number, afterRate: number): FieldDeltaStatus {
  const epsilon = 1e-9;
  if (afterRate > beforeRate + epsilon) return 'regressed';
  if (afterRate < beforeRate - epsilon) return afterRate === 0 ? 'recovered' : 'improved';
  return 'unchanged';
}

/** Both sides had a value and the values differ — the change a null rate is blind to. */
function isRewrite(pair: MatchedRow, field: ExtractedField): boolean {
  const before = pair.before[field];
  const after = pair.after[field];
  return before !== null && after !== null && before !== after;
}

function countNulls(rows: readonly ProductRow[], field: ExtractedField): number {
  let nulls = 0;
  for (const row of rows) {
    if (row[field] === null || row[field] === undefined) nulls += 1;
  }
  return nulls;
}

/* --------------------------------------------------------------------- samples -- */

/**
 * Concrete before/after pairs, worst first.
 *
 * Ordered so the two things a reviewer must not miss come first: a field that *regressed* (the
 * heal broke something that worked), then a value that was silently rewritten (the heal swapped
 * one plausible number for another), and only then the recoveries — which are the boring case,
 * because they are what was asked for.
 */
function sampleChanges(matched: readonly MatchedRow[]): RowSample[] {
  const regressions: RowSample[] = [];
  const rewrites: RowSample[] = [];
  const recoveries: RowSample[] = [];

  for (const pair of matched) {
    for (const field of EXTRACTED_FIELDS) {
      const before = pair.before[field];
      const after = pair.after[field];
      if (before === after) continue;

      const sample: RowSample = {
        url: pair.url,
        field,
        before: renderValue(before),
        after: renderValue(after),
      };
      if (after === null) regressions.push(sample);
      else if (before === null) recoveries.push(sample);
      else rewrites.push(sample);
    }
  }

  return [...regressions, ...rewrites, ...recoveries].slice(0, MAX_SAMPLES);
}

/** Printed in a terminal, so strings are quoted (an empty string must not look like a null). */
export function renderValue(value: string | number | boolean | null): string {
  if (value === null) return 'null';
  if (typeof value === 'string') {
    const text = value.length > MAX_VALUE_CHARS ? `${value.slice(0, MAX_VALUE_CHARS - 3)}...` : value;
    return `"${text}"`;
  }
  return String(value);
}
