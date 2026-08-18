/**
 * Turning a drift verdict into a heal prompt.
 *
 * Bright Data's self-healing is an LLM refactor of the extraction template, and it is only as
 * good as what it is told. "The scraper is broken, please fix it" produces a plausible-looking
 * rewrite of whatever the model decides is wrong. So this module never sends prose: it sends the
 * measurement that fired — which fields went null, on how many rows, against what baseline — plus
 * a worked example of what one correct row looks like.
 *
 * **The hard constraint is 1,000 characters.** Verified in the pinned CLI's own
 * `validate_heal_prompt` (`PROMPT_MAX_LEN = 1000`, rejected client-side before any request is
 * made). Our snapshots have 40-60 rows across five extracted fields, so a naive dump of the
 * evidence blows the cap immediately. The budget is therefore explicit, ordered and testable:
 *
 *   1. `instruction` — mandatory. States the *shape* of the break (rows gone vs fields empty),
 *      because that single distinction is what tells the model whether to look at row selection
 *      or at field selectors.
 *   2. `fields`      — which fields, at what rate, against what baseline. The measurement.
 *   3. `rows`        — the row count against the baseline window, plus a dead retailer if there
 *                      is one.
 *   4. `expected`    — one real row from the last healthy capture. The model can search the page
 *                      for these literal values; this is the single highest-value line in the
 *                      prompt after the field list.
 *   5. `url`         — one affected page. Note `--url` is NOT sent to the heal call (the CLI's
 *                      own help says so), so naming the page in the prompt text is the only way
 *                      the model ever sees it.
 *   6. `guard`       — keep the output schema; take the live price, not the struck-through MRP.
 *   7. `signals`     — platform-level trouble the rows cannot express.
 *
 * **Truncation rule:** sections are added whole, in that order, while they fit. A section that
 * does not fit is dropped entirely and recorded in `dropped` — never half-included, because half
 * a sentence about what broke is worse than silence. The `fields` section is the one elastic
 * part: it lists the worst-affected fields first and sheds the tail with a `+N more` marker, so
 * the strongest evidence always survives the budget. Nothing is ever cut mid-token.
 */

import type { Baseline, ExtractedField, ProductRow, Snapshot } from '../core/types.js';
import { EXTRACTED_FIELDS, SEMANTICALLY_OPTIONAL_FIELDS } from '../core/types.js';
import { HealRefusedError } from './errors.js';
import type {
  FieldBreak,
  HealPrompt,
  HealPromptInput,
  HealPromptSection,
  HealPromptSectionId,
} from './types.js';

/**
 * The platform's cap, verified against `PROMPT_MAX_LEN` in the pinned CLI's
 * `dist/commands/scraper.js`. `BrightDataCli` enforces the same number privately; it is
 * re-declared here because this module has to *budget* against it, not merely obey it.
 */
export const MAX_HEAL_PROMPT_CHARS = 1000;

/** Sections are joined by newlines; the heal body is JSON, so newlines are free of escaping risk. */
const JOIN = '\n';

/** How many broken fields we will name before falling back to a `+N more` marker. */
const MAX_NAMED_FIELDS = 4;

/** A title long enough to eat the budget on its own; the example only needs to be recognisable. */
const MAX_EXAMPLE_TITLE_CHARS = 40;

/**
 * Fields the prompt is allowed to describe as broken.
 *
 * `SEMANTICALLY_OPTIONAL_FIELDS` is excluded for exactly the reason the drift watcher excludes it
 * from the null-rate rule: a struck-through MRP only exists while a SKU is discounted, so its
 * absence is information rather than failure. Asking the model to "fix" a field that is null
 * because the sale ended is how a heal makes a working scraper worse.
 */
const MEASURED_FIELDS: readonly ExtractedField[] = EXTRACTED_FIELDS.filter(
  (field) => !(SEMANTICALLY_OPTIONAL_FIELDS as readonly ExtractedField[]).includes(field),
);

/**
 * Tie-break when two fields moved away from their baseline by the same amount.
 *
 * A total break empties every field at once, so ties are the common case rather than the corner
 * case, and something has to decide which of them the 1,000 characters get spent on. The order is
 * the order the board depends on them: a buyer calls on the live price, reads the title to know
 * which SKU it is, and never looks at the currency.
 */
const FIELD_PRIORITY: readonly ExtractedField[] = [
  'price',
  'title',
  'inStock',
  'currency',
  'listPrice',
];

/** Row count below this share of the baseline mean means row selection is failing, not just fields. */
const ROWS_MOSTLY_GONE_RATIO = 0.6;

/** Baseline mean under which a retailer is too thin to call dead. Mirrors the watcher's rule. */
const MIN_RETAILER_MEAN_TO_NAME = 4;

export function buildHealPrompt(input: HealPromptInput): HealPrompt {
  const max = input.maxChars ?? MAX_HEAL_PROMPT_CHARS;
  const rows = input.broken.rows;
  const breaks = fieldBreaks(rows, input.baseline);

  const instruction = instructionFor(rows.length, breaks.length > 0);
  if (instruction.length > max) {
    // Unreachable with the real cap — the instruction is a constant well under 200 chars — but
    // asserted rather than assumed, because silently emitting an over-cap prompt would be
    // rejected by the CLI *after* we had already decided to spend credits.
    throw new HealRefusedError(
      `the mandatory instruction is ${instruction.length} chars and the cap is ${max}`,
    );
  }

  const included: HealPromptSectionId[] = ['instruction'];
  const dropped: HealPromptSectionId[] = [];
  let text = instruction;
  let namedFields: FieldBreak[] = [];
  let droppedFields: ExtractedField[] = breaks.map((entry) => entry.field);

  // `fields` is elastic and therefore handled before the fixed sections: it is offered whatever
  // budget remains and shrinks to fit, rather than being dropped whole like the rest.
  if (breaks.length > 0) {
    const fitted = fitFieldsSection(breaks, max - text.length - JOIN.length);
    if (fitted === null) {
      dropped.push('fields');
    } else {
      text += JOIN + fitted.text;
      included.push('fields');
      namedFields = fitted.named;
      droppedFields = fitted.dropped;
    }
  }

  for (const section of fixedSections(input)) {
    const candidate = `${text}${JOIN}${section.text}`;
    if (candidate.length <= max) {
      text = candidate;
      included.push(section.id);
    } else {
      dropped.push(section.id);
    }
  }

  return { text, length: text.length, included, dropped, fields: namedFields, droppedFields };
}

/* ---------------------------------------------------------------- the evidence -- */

/**
 * Per-field null counts, worst first.
 *
 * "Worst" is the *excess* over the baseline, not the raw rate: a field that is null on 30% of
 * rows every ordinary night is not the field that broke tonight, even though a field null on 25%
 * of rows against a 0% baseline looks smaller.
 */
export function fieldBreaks(rows: readonly ProductRow[], baseline: Baseline | null): FieldBreak[] {
  if (rows.length === 0) return [];

  const breaks: FieldBreak[] = [];
  for (const field of MEASURED_FIELDS) {
    const nullRows = countNulls(rows, field);
    if (nullRows === 0) continue;

    const observedRate = nullRows / rows.length;
    const baselineRate = baseline === null ? null : (baseline.nullRate[field] ?? 0);
    // A field already null this often on an ordinary night is not evidence of tonight's break.
    if (baselineRate !== null && observedRate <= baselineRate) continue;

    breaks.push({ field, nullRows, totalRows: rows.length, observedRate, baselineRate });
  }

  return breaks.sort(
    (a, b) =>
      excess(b) - excess(a) ||
      b.nullRows - a.nullRows ||
      FIELD_PRIORITY.indexOf(a.field) - FIELD_PRIORITY.indexOf(b.field),
  );
}

function excess(entry: FieldBreak): number {
  return entry.observedRate - (entry.baselineRate ?? 0);
}

/**
 * Local rather than imported from `src/watch/stats.ts`: that module is internal to the watcher
 * and is not re-exported by `src/watch/index.ts`. Four lines is cheaper than widening someone
 * else's public surface.
 */
function countNulls(rows: readonly ProductRow[], field: ExtractedField): number {
  let nulls = 0;
  for (const row of rows) {
    if (row[field] === null || row[field] === undefined) nulls += 1;
  }
  return nulls;
}

/* ----------------------------------------------------------------- the sections -- */

/**
 * The one section that is always sent, and the one that carries the most information per
 * character: rows gone and fields empty are different repairs, and saying which one this is
 * costs 20 words and saves the model from guessing.
 */
function instructionFor(rowCount: number, hasFieldBreaks: boolean): string {
  if (rowCount === 0) {
    return (
      'The scraper returned ZERO rows on a run the platform reported as successful. ' +
      'Fix the template so it finds and extracts the product rows again.'
    );
  }
  if (hasFieldBreaks) {
    return (
      'The scraper still returns rows, but fields below stopped extracting and come back empty. ' +
      'Fix the selectors for those fields. Do not change anything else.'
    );
  }
  return 'The scraper output drifted from its established baseline. Fix the extraction template.';
}

/** Shrink the field list until it fits, keeping the worst-affected fields. */
function fitFieldsSection(
  breaks: readonly FieldBreak[],
  budget: number,
): { text: string; named: FieldBreak[]; dropped: ExtractedField[] } | null {
  if (budget <= 0) return null;

  for (let take = Math.min(breaks.length, MAX_NAMED_FIELDS); take >= 1; take -= 1) {
    const named = breaks.slice(0, take);
    const rest = breaks.slice(take);
    const items = named.map(describeFieldBreak);
    if (rest.length > 0) items.push(`+${rest.length} more field${rest.length === 1 ? '' : 's'}`);

    const text = `BROKEN: ${items.join('; ')}.`;
    if (text.length <= budget) {
      return { text, named: [...named], dropped: rest.map((entry) => entry.field) };
    }
  }
  return null;
}

function describeFieldBreak(entry: FieldBreak): string {
  const against =
    entry.baselineRate === null
      ? 'no baseline'
      : `baseline ${percent(entry.baselineRate)}`;
  return `${entry.field} null on ${entry.nullRows}/${entry.totalRows} rows (${against})`;
}

/** Everything after `fields`, in priority order. Each is all-or-nothing. */
function fixedSections(input: HealPromptInput): HealPromptSection[] {
  const sections: HealPromptSection[] = [];

  sections.push({ id: 'rows', text: rowsSection(input.broken, input.baseline) });

  const expected = expectedSection(input.healthy, input.broken);
  if (expected !== null) sections.push({ id: 'expected', text: expected });

  const url = input.url ?? input.broken.rows[0]?.url ?? input.healthy?.rows[0]?.url;
  if (url !== undefined) sections.push({ id: 'url', text: `ONE AFFECTED PAGE: ${url}` });

  sections.push({
    id: 'guard',
    text:
      'Keep the existing output field names and row shape unchanged. ' +
      'Capture the live selling price, not the struck-through MRP.',
  });

  const signals = signalsSection(input);
  if (signals !== null) sections.push({ id: 'signals', text: signals });

  return sections;
}

function rowsSection(broken: Snapshot, baseline: Baseline | null): string {
  const count = broken.rows.length;
  const parts = [`ROWS: ${count} returned`];

  if (baseline !== null) {
    const { mean, min, max } = baseline.rowCount;
    parts.push(
      `, baseline mean ${round(mean, 1)} over ${baseline.sampleIds.length} runs (min ${min}, max ${max})`,
    );
    if (count === 0) {
      parts.push('. Nothing was extracted at all.');
    } else if (count < mean * ROWS_MOSTLY_GONE_RATIO) {
      parts.push('. Most rows are missing, so row selection is failing as well as the fields.');
    } else {
      parts.push('. Row selection still works, so it is the field selectors that moved.');
    }
  } else {
    parts.push('.');
  }

  const dead = deadRetailers(broken, baseline);
  if (dead.length > 0) {
    parts.push(` No rows at all from: ${dead.join(', ')}.`);
  }
  return parts.join('');
}

/**
 * Retailers that returned nothing while the baseline says they normally return plenty.
 *
 * Worth its own clause: one of three retailers going dark is a blank column on the buyer's board
 * and a completely different repair from a field selector moving, and the model cannot infer it
 * from a whole-run row count.
 */
function deadRetailers(broken: Snapshot, baseline: Baseline | null): string[] {
  if (baseline === null || broken.rows.length === 0) return [];

  const present = new Set<string>(broken.rows.map((row) => row.retailer));
  return Object.entries(baseline.rowCountByRetailer)
    .filter(([retailer, stats]) => stats.mean >= MIN_RETAILER_MEAN_TO_NAME && !present.has(retailer))
    .map(([retailer]) => retailer.replace(/_/g, ' '));
}

/**
 * A worked example of one correct row, taken from the last healthy capture.
 *
 * Preferring a row for a URL that is *also* in the broken capture is deliberate: it gives the
 * model the same page in both states, which turns "find a price somewhere" into "this page used
 * to yield 84990, find where that moved to".
 */
function expectedSection(healthy: Snapshot | undefined, broken: Snapshot): string | null {
  const example = pickExample(healthy, broken);
  if (example === null) return null;

  const shape: Record<string, unknown> = {};
  if (example.title !== null) shape['title'] = truncate(example.title, MAX_EXAMPLE_TITLE_CHARS);
  if (example.price !== null) shape['price'] = example.price;
  // Shown alongside `price` when we have both, because the pair is what makes the difference
  // between the live price and the struck-through one concrete rather than a warning.
  if (example.listPrice !== null) shape['listPrice'] = example.listPrice;
  if (example.currency !== null) shape['currency'] = example.currency;
  if (example.inStock !== null) shape['inStock'] = example.inStock;
  if (Object.keys(shape).length === 0) return null;

  return `EXPECTED per row, e.g. ${JSON.stringify(shape)}`;
}

function pickExample(healthy: Snapshot | undefined, broken: Snapshot): ProductRow | null {
  if (healthy === undefined) return null;
  const brokenUrls = new Set(broken.rows.map((row) => row.url));
  const shared = healthy.rows.find((row) => brokenUrls.has(row.url) && row.price !== null);
  return shared ?? healthy.rows.find((row) => row.price !== null) ?? healthy.rows[0] ?? null;
}

/**
 * Platform-level trouble only.
 *
 * The drift watcher's other reasons restate the row and field numbers we have already sent in a
 * far denser form, so forwarding them would spend budget on saying the same thing twice. What the
 * rows genuinely cannot express is the platform complaining — a job status or a named runtime
 * error code — so that is all this section carries.
 */
function signalsSection(input: HealPromptInput): string | null {
  const reasons = (input.verdict?.reasons ?? []).filter((reason) => reason.startsWith('job '));
  if (reasons.length === 0) return null;
  return `PLATFORM: ${reasons.slice(0, 2).join('; ')}.`;
}

/* ------------------------------------------------------------------- formatting -- */

function percent(rate: number): string {
  return `${round(rate * 100, 0)}%`;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Cut on a character boundary and say so, so a clipped title never reads as the real value. */
function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 3)}...`;
}
