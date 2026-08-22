/**
 * What a domain has to declare before the drift watcher can measure it.
 *
 * The watcher's rules were never about prices. `rowCountFloor` counts rows; the null-rate rule
 * counts nulls; neither has any opinion about rupees. What tied them to this one board was
 * vocabulary, not logic: a closed `Retailer` union, a frozen `EXTRACTED_FIELDS` list, and a
 * literal `row.retailer` property read. This file is that vocabulary, lifted out.
 *
 * The alternative was making `Snapshot`, `Baseline` and `Watcher` generic in a row type. That
 * ripples through the store, the replay harness, the board and the heal path, and under
 * `noUncheckedIndexedAccess` every field read becomes `T | undefined`, which silently disables
 * whatever rule depended on it. Projecting instead keeps each domain's row strongly typed at its
 * own edges and gives the watcher one flat shape it can measure without knowing the domain.
 *
 * `ProductRow` is unchanged by any of this. It is now one instance of the idea rather than the
 * idea itself.
 */

/**
 * A row reduced to the two things the drift rules actually read: which group it belongs to, and
 * the extracted values by name.
 *
 * Deliberately not generic. The watcher measures presence, never meaning. A `null` is a failed
 * extraction whatever its type was, so widening this to carry the domain's types would buy
 * precision nothing downstream can spend.
 */
export interface MeasuredRow {
  /** The dimension whose column going blank is a per-group collapse. Was `retailer`. */
  readonly group: string;
  /** Extracted values by field name. `null` means extraction produced nothing. */
  readonly fields: Readonly<Record<string, unknown>>;
}

/**
 * One domain's declaration of what "normal" is shaped like.
 *
 * @typeParam TRow - the domain's own row type, kept intact so its edges stay type-safe.
 */
export interface DriftSchema<TRow> {
  /** Identifies the schema in evidence and reason strings. */
  readonly name: string;

  /**
   * The human word for a group, used to build reason strings a person reads in a terminal.
   * `retailer` here, `board` for job postings. Without it every reason says "group", which is
   * accurate and useless.
   */
  readonly groupLabel: string;

  /**
   * Every group, including ones that may return nothing.
   *
   * Enumerated rather than derived from the rows on purpose, and this is the whole point of the
   * per-group rule: a group whose extraction broke completely does not appear in the rows at
   * all, so a watcher that learned its groups from the data it was handed could never notice
   * one had gone. Was `ALL_RETAILERS`.
   */
  readonly groups: readonly string[];

  /** The fields a null rate is measured over. Was `EXTRACTED_FIELDS`. */
  readonly fields: readonly string[];

  /**
   * Fields whose absence is *information* rather than breakage, skipped by the null-rate rule
   * rather than given a looser threshold. Was `SEMANTICALLY_OPTIONAL_FIELDS`.
   *
   * This is the least obvious and most load-bearing thing here. `listPrice` forced it: a
   * struck-through MRP only exists while a SKU is discounted, so on a quiet day it is
   * legitimately null on ~80% of rows against a ~20% baseline. No threshold survives that, one
   * high enough to sleep through an ordinary Tuesday is high enough to sleep through the field
   * genuinely vanishing, so the rule was never measuring extraction health on that field.
   *
   * A domain without an analogue does not need this list to be empty so much as it needs
   * checking: a field that is *usually* absent and a field that *broke* look identical to a
   * null count, and only the domain knows which is which.
   */
  readonly optionalFields: readonly string[];

  /**
   * What a reader loses when one group goes blank, appended to the per-group collapse reason.
   * "its column on the board is blank", the consequence, not the statistic, because the
   * statistic is already in the sentence.
   */
  readonly blankGroupConsequence: string;

  /**
   * The field whose value says when this row stops being true, where the domain publishes one.
   *
   * A job posting carries `validThrough`; past that instant the listing is dead even while the
   * page still serves it, which is evidence about the age of the bytes that needs **no history
   * at all**: `validThrough < capturedAt` is proof of staleness from a single capture. A domain
   * that declares nothing here simply has no such field, and the watcher that reads it reports
   * itself not-applicable rather than inventing a comparison. The price board declares none,
   * which is stated in its entry rather than assumed.
   *
   * `path` names the key under which {@link DriftSchema.project} exposes the value in
   * `MeasuredRow.fields`, exactly like an entry in `fields` except that it is deliberately
   * **not** measured: on Wellfound the source never publishes the field at all, so folding it
   * into the null rate would fire permanently on one group. The contract for the value itself:
   * ISO 8601, date or full timestamp, `null` when the source published none. Anything else is
   * unreadable and is skipped by the rule rather than guessed at.
   */
  readonly expiryField?: {
    /** Key under which `project()` exposes the value in `MeasuredRow.fields`. */
    readonly path: string;
  };

  /** Reduces a domain row to what the rules measure. */
  project(row: TRow): MeasuredRow;
}

/**
 * Builds a record holding an entry for **every** group the schema declares, including ones with
 * no rows in the data at hand.
 *
 * Callers index these under `noUncheckedIndexedAccess`; a missing key reads as `undefined` and
 * quietly disables whatever rule depended on it, so the complete record is built up front rather
 * than accumulated from whatever happened to appear. Was `byRetailer`.
 */
export function byGroup<T>(schema: DriftSchema<unknown>, make: (group: string) => T): Record<string, T> {
  return Object.fromEntries(schema.groups.map((group) => [group, make(group)]));
}

/** Fields actually measured for nulls: declared fields minus the semantically optional ones. */
export function measuredFields<TRow>(schema: DriftSchema<TRow>): readonly string[] {
  const optional = new Set(schema.optionalFields);
  return schema.fields.filter((field) => !optional.has(field));
}

/**
 * Rows per group, seeded with every group the schema declares.
 *
 * Seeding from the schema rather than accumulating from the rows is what makes a total
 * extraction failure visible: a group with no rows must read `0`, not be absent.
 */
export function countRowsByGroup(
  rows: readonly MeasuredRow[],
  schema: DriftSchema<unknown>,
): Map<string, number> {
  const counts = new Map<string, number>(schema.groups.map((group) => [group, 0]));
  for (const row of rows) {
    counts.set(row.group, (counts.get(row.group) ?? 0) + 1);
  }
  return counts;
}
