/**
 * Runtime validation for snapshots read back off disk.
 *
 * TypeScript guarantees nothing about a file: it may be a truncated write, a stale schema,
 * or a fixture someone edited by hand. Every read goes through here so that a partially
 * shaped object can never reach `computeBaseline` and shift a statistic by a few percent
 * without anyone noticing.
 */

import type {
  JobMeta,
  ProductRow,
  Snapshot,
  SnapshotProvenance,
  SnapshotStatus,
} from '../core/types.js';
import { MalformedSnapshotError } from './errors.js';
import { ALL_RETAILERS, isRetailer } from './retailers.js';

/**
 * Runtime mirror of the `SnapshotStatus` union, which is a type only and so cannot be read at
 * runtime. Typing it as `Record<SnapshotStatus, true>` makes the compiler reject this table
 * the moment the union gains or loses a member, so the mirror cannot drift. `Retailer` has the
 * same treatment in `retailers.js`, where the per-retailer statistics also need it.
 */
const STATUSES: Record<SnapshotStatus, true> = {
  running: true,
  ready: true,
  failed: true,
  expired: true,
  unknown: true,
};

/** Parses and validates the contents of one snapshot file. */
export function parseSnapshotFile(filePath: string, contents: string): Snapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new MalformedSnapshotError(filePath, `not valid JSON (${detail})`);
  }
  return validateSnapshot(parsed, filePath);
}

/**
 * Validates an already-parsed value as a `Snapshot`.
 *
 * Unknown extra properties are ignored on purpose: Bright Data may add envelope fields, and
 * rejecting a snapshot for carrying one would fail closed on a harmless change.
 */
export function validateSnapshot(value: unknown, filePath: string): Snapshot {
  const fail = (reason: string): never => {
    throw new MalformedSnapshotError(filePath, reason);
  };

  if (!isRecord(value)) return fail('top level is not a JSON object');

  const { snapshotId, collectorId, capturedAt, status, rows, job, provenance } = value;

  if (!isNonEmptyString(snapshotId)) return fail('`snapshotId` must be a non-empty string');
  if (!isNonEmptyString(collectorId)) return fail('`collectorId` must be a non-empty string');
  if (!isTimestamp(capturedAt)) return fail('`capturedAt` must be an ISO 8601 timestamp');
  if (!isStatus(status)) return fail(`\`status\` must be one of ${Object.keys(STATUSES).join(', ')}`);
  if (!Array.isArray(rows)) return fail('`rows` must be an array');

  const snapshot: Snapshot = {
    snapshotId,
    collectorId,
    capturedAt,
    status,
    rows: rows.map((row, index) => validateRow(row, filePath, index)),
    job: validateJob(job, filePath),
  };

  // `exactOptionalPropertyTypes` is on: the key is set only when a value really exists,
  // because `provenance: undefined` and an absent `provenance` mean different things here
  // (a mutated capture is never allowed into a baseline).
  if (provenance !== undefined) snapshot.provenance = validateProvenance(provenance, filePath);

  return snapshot;
}

function validateRow(value: unknown, filePath: string, index: number): ProductRow {
  const fail = (reason: string): never => {
    throw new MalformedSnapshotError(filePath, `rows[${index}]: ${reason}`);
  };

  if (!isRecord(value)) return fail('not a JSON object');

  const { sku, retailer, url, title, price, listPrice, currency, inStock } = value;

  if (!isNonEmptyString(sku)) return fail('`sku` must be a non-empty string');
  if (!isRetailer(retailer)) return fail(`\`retailer\` must be one of ${ALL_RETAILERS.join(', ')}`);
  if (!isNonEmptyString(url)) return fail('`url` must be a non-empty string');
  if (!isNullableString(title)) return fail('`title` must be a string or null');
  if (!isNullableFiniteNumber(price)) return fail('`price` must be a finite number or null');
  if (!isNullableFiniteNumber(listPrice)) return fail('`listPrice` must be a finite number or null');
  if (!isNullableString(currency)) return fail('`currency` must be a string or null');
  if (!isNullableBoolean(inStock)) return fail('`inStock` must be a boolean or null');

  return { sku, retailer, url, title, price, listPrice, currency, inStock };
}

function validateJob(value: unknown, filePath: string): JobMeta {
  const fail = (reason: string): never => {
    throw new MalformedSnapshotError(filePath, `job: ${reason}`);
  };

  if (!isRecord(value)) return fail('missing or not a JSON object');

  const { pageLoads, errorCode, errorMessage } = value;

  if (!isNullableFiniteNumber(pageLoads)) return fail('`pageLoads` must be a finite number or null');
  if (!isNullableString(errorCode)) return fail('`errorCode` must be a string or null');
  if (!isNullableString(errorMessage)) return fail('`errorMessage` must be a string or null');

  return { pageLoads, errorCode, errorMessage };
}

function validateProvenance(value: unknown, filePath: string): SnapshotProvenance {
  const fail = (reason: string): never => {
    throw new MalformedSnapshotError(filePath, `provenance: ${reason}`);
  };

  if (!isRecord(value)) return fail('not a JSON object');

  const { derivedFrom, mutation, expectBreak } = value;

  if (!isNonEmptyString(derivedFrom)) return fail('`derivedFrom` must be a non-empty string');
  if (!isNonEmptyString(mutation)) return fail('`mutation` must be a non-empty string');
  if (typeof expectBreak !== 'boolean') return fail('`expectBreak` must be a boolean');

  return { derivedFrom, mutation, expectBreak };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isNullableFiniteNumber(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

function isNullableBoolean(value: unknown): value is boolean | null {
  return value === null || typeof value === 'boolean';
}

function isTimestamp(value: unknown): value is string {
  return isNonEmptyString(value) && Number.isFinite(Date.parse(value));
}

function isStatus(value: unknown): value is SnapshotStatus {
  return typeof value === 'string' && Object.hasOwn(STATUSES, value);
}
