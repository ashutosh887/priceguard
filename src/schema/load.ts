/**
 * `DriftSchema` as a file, so a second use case costs a JSON file instead of a fork.
 *
 * `src/core/domains.ts` already proves the detector is domain-generic, but it proves it in
 * TypeScript, which means the only way to point it at your own collector is to edit this repo and
 * rebuild it. That is a code affordance, not a product surface. This module is the same seam with
 * a file on the outside of it.
 *
 * **What a schema file is allowed to contain is deliberately tiny: names, and paths.** The
 * tempting design is an expression language. A little formula per field so a schema can
 * normalise currency, coalesce two candidate selectors, derive a group from a URL host. Every one
 * of those is a program, and a program in a config file is a program nobody reviews, cannot be
 * diffed usefully, and can fail in ways whose blame lands on the detector. A path map plus one
 * group path covers the shape the real payloads actually have (see `examples/*.json`, where the
 * input URL arrives nested under `input`) and stays readable by whoever has to trust the alert it
 * produces at 2am. Anything a path cannot express belongs in a normaliser upstream of the store,
 * where it is code and gets tested like code.
 *
 * Validation here is loud and total for the same reason `src/store/validate.ts` is: a schema
 * accepted with a typo in it silently disables a rule, and a rule that is not running looks
 * exactly like a rule that has nothing to report.
 */

import { readFile } from 'node:fs/promises';

import type { DriftSchema, MeasuredRow } from '../core/schema.js';
import { SchemaFileError } from './errors.js';

/**
 * The file format, as a type.
 *
 * Present for documentation rather than for parsing. Nothing trusts a cast here, every field is
 * checked at runtime below. `schemas/README.md` explains each key and the argument behind it.
 */
export interface DriftSchemaFile {
  /** Identifies the schema in evidence and reason strings. */
  readonly name: string;
  /** Free-form note for whoever opens the file next. Never read by the detector. */
  readonly description?: string;
  /** The human word for one group: `retailer`, `board`, `warehouse`. */
  readonly groupLabel: string;
  /** Every group, including ones that may return nothing tonight. */
  readonly groups: readonly string[];
  /** The fields a null rate is measured over. */
  readonly fields: readonly string[];
  /** Fields whose absence is information rather than breakage. Must be a subset of `fields`. */
  readonly optionalFields: readonly string[];
  /** What a reader loses when one group goes blank, in their words. */
  readonly blankGroupConsequence: string;
  /** How to reduce one source row to the group key and the measured fields. */
  readonly project: {
    /** Dotted path to the group key, e.g. `retailer` or `input.board`. */
    readonly group: string;
    /** Field name to dotted path, e.g. `{ "price": "offers.price" }`. */
    readonly fields: Readonly<Record<string, string>>;
  };
}

/** Keys a schema file may carry. */
const ACCEPTED_KEYS = [
  'name',
  'description',
  'groupLabel',
  'groups',
  'fields',
  'optionalFields',
  'blankGroupConsequence',
  'project',
  'expiryField',
] as const;

/**
 * Keys that must be present.
 *
 * `optionalFields` is on this list even though `[]` is a perfectly ordinary value. Declaring it
 * empty is a claim, "no field in this domain is absent-as-information", and a schema author who
 * has not thought about that claim has probably got it wrong. See `schemas/README.md`.
 */
const REQUIRED_KEYS = [
  'name',
  'groupLabel',
  'groups',
  'fields',
  'optionalFields',
  'blankGroupConsequence',
  'project',
] as const;

const PROJECT_KEYS = ['group', 'fields'] as const;

/**
 * Group assigned to a row whose group path read nothing.
 *
 * The alternative, dropping the row, or folding it into the first declared group, hides a
 * misconfigured `project.group` behind numbers that still look plausible. With a sentinel, every
 * declared group reads 0 rows on the first run and the per-group rule fires on all of them at
 * once: unmistakable, immediate, and it names the schema in the output. A path typo should cost
 * one loud night, not a season of quiet ones. Declared groups may not use this literal, so it can
 * never be confused for a real one.
 */
export const UNREADABLE_GROUP = '(group path read nothing)';

/** A dotted path, split once at load time because `project` runs per row per field. */
type CompiledPath = readonly string[];

/**
 * Reads a dotted path out of one source row.
 *
 * Missing, `null` along the way, or a non-object where a key was expected all read as
 * `undefined`, which the watcher already treats exactly like `null`, a failed extraction. That
 * is the right collapse: the detector measures presence, and "the page had no such field" and
 * "the row is not shaped the way this schema thinks" are both absences as far as a null rate is
 * concerned. A numeric segment indexes an array, so `offers.0.price` works on payloads that
 * sometimes wrap one offer in a list.
 */
export function readPath(row: unknown, dottedPath: string): unknown {
  return walk(row, dottedPath.split('.'));
}

function walk(row: unknown, path: CompiledPath): unknown {
  let current: unknown = row;

  for (const segment of path) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0) return undefined;
      current = current[index];
      continue;
    }
    if (typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/** Reads and validates a schema file. The only entry point a CLI needs. */
export async function loadDriftSchemaFile(filePath: string): Promise<DriftSchema<unknown>> {
  let contents: string;
  try {
    contents = await readFile(filePath, 'utf8');
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new SchemaFileError(filePath, `it could not be read (${detail}).`, { cause });
  }
  return parseDriftSchema(filePath, contents);
}

/** Parses and validates the contents of one schema file. */
export function parseDriftSchema(filePath: string, contents: string): DriftSchema<unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new SchemaFileError(filePath, `it is not valid JSON (${detail}).`, { cause });
  }
  return buildDriftSchema(filePath, parsed);
}

/**
 * Validates an already-parsed value and builds the schema it describes.
 *
 * Every check below exists because its absence would produce a detector that runs and is wrong,
 * rather than one that refuses to start. The messages name the key and the consequence, because
 * the person reading them is editing a JSON file, not debugging this module.
 */
export function buildDriftSchema(filePath: string, value: unknown): DriftSchema<unknown> {
  const fail = (reason: string): never => {
    throw new SchemaFileError(filePath, reason);
  };

  if (!isRecord(value)) return fail(`the top level is not a JSON object (got ${render(value)}).`);

  const accepted: readonly string[] = ACCEPTED_KEYS;
  const unknownKeys = Object.keys(value).filter((key) => !accepted.includes(key));
  if (unknownKeys.length > 0) {
    return fail(
      `unknown ${plural('key', unknownKeys.length)} ${list(unknownKeys)}. Accepted keys are: ` +
        `${ACCEPTED_KEYS.join(', ')}. An unknown key is rejected rather than ignored because it ` +
        `means the value you wrote is never read, and a rule running on something you did not ` +
        `choose is the failure this detector exists to catch.`,
    );
  }

  const missing = REQUIRED_KEYS.filter((key) => value[key] === undefined);
  if (missing.length > 0) {
    return fail(
      `missing required ${plural('key', missing.length)} ${list(missing)}. Every key is required ` +
        `, copy \`schemas/price-board.json\` and edit it, or read \`schemas/README.md\` for what ` +
        `each one declares.`,
    );
  }

  const name = requireText(fail, 'name', value['name']);
  const groupLabel = requireGroupLabel(fail, value['groupLabel']);
  const consequence = requireText(fail, 'blankGroupConsequence', value['blankGroupConsequence']);
  const groups = requireGroups(fail, value['groups']);
  const fields = requireFields(fail, value['fields']);
  const optionalFields = requireOptionalFields(fail, value['optionalFields'], fields);
  const { groupPath, fieldPaths } = requireProjection(fail, value['project'], fields);
  const expiry = requireExpiryField(fail, value['expiryField'], fields);

  return {
    name,
    groupLabel,
    groups,
    fields,
    optionalFields,
    blankGroupConsequence: consequence,
    // The expiry field is projected but deliberately not measured: a validity date absent from
    // one whole board is that board's ordinary Tuesday, not a null-rate alarm.
    ...(expiry === null ? {} : { expiryField: { path: expiry.as } }),
    project: (row: unknown): MeasuredRow => ({
      group: groupKeyOf(walk(row, groupPath)),
      fields: Object.fromEntries([
        ...fieldPaths.map(([field, path]) => [field, walk(row, path)] as const),
        ...(expiry === null ? [] : [[expiry.as, walk(row, expiry.reads)] as const]),
      ]),
    }),
  };
}

/**
 * `expiryField`, the one key outside the null-rate rule.
 *
 * `{ "as": "validThrough", "reads": "validThrough" }`: the projected key the row-expiry watcher
 * reads, and the dotted path into the raw row it comes from. Absent means this domain declares
 * no validity date and the fifth watcher reports itself not-applicable rather than guessing one.
 */
function requireExpiryField(
  fail: Fail,
  raw: unknown,
  fields: readonly string[],
): { as: string; reads: CompiledPath } | null {
  if (raw === undefined) return null;
  if (!isRecord(raw)) {
    return fail(
      '`expiryField` must be an object `{ "as": <projected key>, "reads": <dotted path> }`; ' +
        `got ${render(raw)}.`,
    );
  }
  const unknownKeys = Object.keys(raw).filter((key) => key !== 'as' && key !== 'reads');
  if (unknownKeys.length > 0) {
    return fail(`\`expiryField\` accepts only \`as\` and \`reads\`, got ${list(unknownKeys)}.`);
  }
  if (typeof raw['as'] !== 'string' || raw['as'].length === 0) {
    return fail('`expiryField.as` must be a non-empty string naming the projected field.');
  }
  if (fields.includes(raw['as'])) {
    return fail(
      `\`expiryField.as\` is ${JSON.stringify(raw['as'])}, which \`fields\` already measures. A ` +
        'validity date is absent-as-information on boards that never publish one; measuring its ' +
        'null rate would fire every night on exactly those boards.',
    );
  }
  return { as: raw['as'], reads: requirePath(fail, 'expiryField.reads', raw['reads']) };
}

/**
 * The group key as a string.
 *
 * Numbers and booleans are stringified rather than rejected: a warehouse id or a numeric board id
 * is a legitimate grouping dimension, and a schema author should not have to normalise it upstream
 * to use this. Anything else, absent, `null`, an object, has no reading as a group name, and
 * gets the sentinel rather than a guess. See `UNREADABLE_GROUP`.
 */
function groupKeyOf(value: unknown): string {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return String(value);
  return UNREADABLE_GROUP;
}

type Fail = (reason: string) => never;

function requireText(fail: Fail, key: string, raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return fail(`\`${key}\` must be a non-empty string; got ${render(raw)}.`);
  }
  return raw;
}

/**
 * `groupLabel`, which is interpolated into evidence keys like `retailerRowCount.croma`.
 *
 * Whitespace is rejected for that reason alone: `job boardRowCount.shine` is a key nobody can
 * grep for, in output that exists to be read at speed.
 */
function requireGroupLabel(fail: Fail, raw: unknown): string {
  const label = requireText(fail, 'groupLabel', raw);
  if (/\s/.test(label)) {
    return fail(
      `\`groupLabel\` is ${JSON.stringify(label)}, which contains whitespace. It is pasted into ` +
        `evidence keys such as \`${label}RowCount.<group>\`, so use one word, \`retailer\`, ` +
        `\`board\`, \`warehouse\`.`,
    );
  }
  return label;
}

function requireGroups(fail: Fail, raw: unknown): readonly string[] {
  const groups = requireStringArray(fail, 'groups', raw);
  if (groups.length === 0) {
    return fail(
      '`groups` is empty. The per-group rule enumerates groups instead of deriving them from the ' +
        'rows precisely so that a group whose extraction broke completely, and which therefore ' +
        'appears in no row at all, is still visible; with none declared, that rule cannot run.',
    );
  }
  const duplicate = firstDuplicate(groups);
  if (duplicate !== null) {
    return fail(`\`groups\` lists ${JSON.stringify(duplicate)} twice. Each group must appear once.`);
  }
  const sentinel = groups.find((group) => group === UNREADABLE_GROUP);
  if (sentinel !== undefined) {
    return fail(
      `\`groups\` contains ${JSON.stringify(sentinel)}, which is reserved: it is the group a row ` +
        'gets when `project.group` reads nothing, and a real group sharing that name would hide ' +
        'a broken group path.',
    );
  }
  return groups;
}

function requireFields(fail: Fail, raw: unknown): readonly string[] {
  const fields = requireStringArray(fail, 'fields', raw);
  if (fields.length === 0) {
    return fail(
      '`fields` is empty. The null-rate rule measures the fields declared here, so an empty list ' +
        'removes that rule entirely and leaves a detector that can only see rows disappearing, ' +
        'never a field that stopped extracting while the rows kept arriving.',
    );
  }
  const duplicate = firstDuplicate(fields);
  if (duplicate !== null) {
    return fail(
      `\`fields\` lists ${JSON.stringify(duplicate)} twice. A duplicate does not strengthen the ` +
        'rule; it reports the same field twice in one verdict.',
    );
  }
  return fields;
}

function requireOptionalFields(
  fail: Fail,
  raw: unknown,
  fields: readonly string[],
): readonly string[] {
  const optional = requireStringArray(fail, 'optionalFields', raw);

  const duplicate = firstDuplicate(optional);
  if (duplicate !== null) {
    return fail(`\`optionalFields\` lists ${JSON.stringify(duplicate)} twice. Each field once.`);
  }

  const stray = optional.find((field) => !fields.includes(field));
  if (stray !== undefined) {
    return fail(
      `\`optionalFields\` names ${JSON.stringify(stray)}, which \`fields\` does not declare ` +
        `(fields are: ${fields.join(', ')}). A field can only be exempted from a rule it is ` +
        'subject to, so this is either a typo or a field you meant to declare.',
    );
  }

  if (optional.length === fields.length && fields.length > 0) {
    return fail(
      '`optionalFields` names every field in `fields`, which switches the null-rate rule off ' +
        'completely. If that is really true of this domain, the domain has no field worth ' +
        'measuring and the schema is not the thing to fix.',
    );
  }
  return optional;
}

function requireProjection(
  fail: Fail,
  raw: unknown,
  fields: readonly string[],
): { groupPath: CompiledPath; fieldPaths: readonly [string, CompiledPath][] } {
  if (!isRecord(raw)) {
    return fail(
      '`project` must be a JSON object with `group` (a path to the group key) and `fields` (a ' +
        `map from field name to path); got ${render(raw)}.`,
    );
  }

  const accepted: readonly string[] = PROJECT_KEYS;
  const unknownKeys = Object.keys(raw).filter((key) => !accepted.includes(key));
  if (unknownKeys.length > 0) {
    return fail(
      `unknown ${plural('key', unknownKeys.length)} ${list(unknownKeys)} under \`project\`. It ` +
        `accepts only: ${PROJECT_KEYS.join(', ')}.`,
    );
  }

  const groupPath = requirePath(fail, 'project.group', raw['group']);

  const map = raw['fields'];
  if (!isRecord(map)) {
    return fail(
      '`project.fields` must be a JSON object mapping each declared field to a path into the ' +
        `source row, like \`{ "price": "offers.price" }\`; got ${render(map)}.`,
    );
  }

  const uncovered = fields.filter((field) => map[field] === undefined);
  if (uncovered.length > 0) {
    return fail(
      `\`project.fields\` has no path for ${list(uncovered)}, which \`fields\` declares. Without ` +
        'a path the field reads as absent on every row, so its null rate would sit at 100% and ' +
        'the detector would fire every night on a schema mistake.',
    );
  }

  const stray = Object.keys(map).filter((field) => !fields.includes(field));
  if (stray.length > 0) {
    return fail(
      `\`project.fields\` maps ${list(stray)}, which \`fields\` does not declare, so nothing ` +
        'would ever read it. Add the field to `fields`, or drop the path.',
    );
  }

  return {
    groupPath,
    fieldPaths: fields.map((field) => [
      field,
      requirePath(fail, `project.fields.${field}`, map[field]),
    ]),
  };
}

function requirePath(fail: Fail, where: string, raw: unknown): CompiledPath {
  if (typeof raw !== 'string' || raw.length === 0) {
    return fail(
      `\`${where}\` must be a non-empty string holding a path into the source row, like ` +
        `"price" or "input.url"; got ${render(raw)}.`,
    );
  }
  const segments = raw.split('.');
  if (segments.some((segment) => segment.length === 0)) {
    return fail(
      `\`${where}\` is ${JSON.stringify(raw)}, which has an empty path segment. Use dot-separated ` +
        'keys with a name between every pair of dots, like "input.url".',
    );
  }
  return segments;
}

function requireStringArray(fail: Fail, key: string, raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return fail(`\`${key}\` must be an array of strings; got ${render(raw)}.`);
  }
  raw.forEach((entry, index) => {
    if (typeof entry !== 'string' || entry.trim().length === 0) {
      fail(`\`${key}[${index}]\` must be a non-empty string; got ${render(entry)}.`);
    }
  });
  return raw as string[];
}

function firstDuplicate(values: readonly string[]): string | null {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) return value;
    seen.add(value);
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `a`, `a` and `b`, `a`, `b` and `c`. Read out loud in an error message. */
function list(values: readonly string[]): string {
  const quoted = values.map((value) => `\`${value}\``);
  if (quoted.length <= 1) return quoted.join('');
  return `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}`;
}

function plural(word: string, count: number): string {
  return count === 1 ? word : `${word}s`;
}

/** A short, safe rendering of what actually arrived. Never dumps a whole payload. */
function render(value: unknown): string {
  if (value === undefined) return 'nothing';
  if (typeof value === 'string') return JSON.stringify(value);
  if (value === null || typeof value !== 'object') return String(value);
  return Array.isArray(value) ? `an array of ${value.length}` : 'an object';
}
