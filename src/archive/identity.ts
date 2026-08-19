/**
 * Identity, integrity and redaction — the three things the archive needs before it stores a byte,
 * and none of them need the driver.
 *
 * Kept driver-free on purpose: `mongodb` is an optional dependency, so everything that can be
 * decided without a connection is decided here, where a test can reach it with the driver
 * uninstalled.
 */

import { createHash } from 'node:crypto';

import type { Snapshot } from '../core/types.js';
import { assertSafeId } from '../store/ids.js';

/**
 * `<collectorId>:<snapshotId>` — the identity that makes a push idempotent.
 *
 * Both halves are checked first. Joining two unchecked strings on `:` is not an identity: with
 * ids that may contain the separator, `("a:b", "c")` and `("a", "b:c")` produce the same `_id`,
 * so two distinct captures would collide and the second would be silently discarded as "already
 * held". The disk store has refused `:` in an id since it existed — `assertSafeId` is that same
 * rule, now shared, so the archive cannot drift away from it.
 */
export function documentId(collectorId: string, snapshotId: string): string {
  assertSafeId('collectorId', collectorId);
  assertSafeId('snapshotId', snapshotId);
  return `${collectorId}:${snapshotId}`;
}

/**
 * A content hash of one capture.
 *
 * This is what makes "the same id must never arrive with different bytes" an enforceable claim
 * rather than a sentence in a doc comment. Stored beside the snapshot, so a re-push compares a
 * 64-character string instead of re-downloading the document it is about to not write.
 */
export function digestOf(snapshot: Snapshot<unknown>): string {
  return createHash('sha256').update(canonicalJson(snapshot)).digest('hex');
}

/**
 * JSON with object keys in sorted order.
 *
 * `JSON.stringify` preserves insertion order, so two structurally identical captures that
 * travelled different code paths — one parsed from a file, one built by the normaliser — can
 * serialise differently and would then look like tampering. Sorting the keys makes the digest a
 * function of the content and nothing else.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`);

  return `{${entries.join(',')}}`;
}

/** Where a connection string's secret has been taken out. */
export const REDACTED = '<redacted>';

/**
 * A function that removes a connection string, and the password inside it, from any text.
 *
 * The connect path already knew the driver's error messages quote the URI, and dropped them
 * entirely for that reason. Every *other* failure — a write error, an auth error on the first
 * query, a topology error mid-pull — went straight to the CLI, which prints `error.message`
 * verbatim. So the password was one failed write away from stdout, and the guard was in the one
 * place it was least needed.
 *
 * This is the boundary instead: built once when the archive opens, applied to everything that
 * leaves it.
 */
export function createRedactor(uri: string): (text: string) => string {
  const secrets: string[] = [uri];

  // Parsed by hand rather than with `new URL`: a malformed URI still has to be scrubbed, and
  // `URL` throws on exactly the inputs most likely to end up in an error message.
  const credentials = /^mongodb(?:\+srv)?:\/\/([^@/]*)@/i.exec(uri);
  const userinfo = credentials?.[1];
  if (userinfo !== undefined && userinfo.length > 0) {
    secrets.push(userinfo);
    const separator = userinfo.indexOf(':');
    // Only the password. The username is not a secret and scrubbing it makes an auth failure
    // unreadable — "authentication failed for <redacted>" tells nobody which account to fix.
    if (separator !== -1) {
      const password = userinfo.slice(separator + 1);
      if (password.length >= 3) secrets.push(password);
    }
  }

  const longestFirst = [...new Set(secrets)].filter((s) => s.length > 0).sort((a, b) => b.length - a.length);

  return (text: string): string => {
    let scrubbed = text;
    for (const secret of longestFirst) scrubbed = scrubbed.split(secret).join(REDACTED);
    // Catches a second connection string the driver mentions that is not the one we opened —
    // replica-set members arrive in topology errors with their own credentials attached.
    return scrubbed.replace(/(mongodb(?:\+srv)?:\/\/)[^\s@/]*:[^\s@/]*@/gi, `$1${REDACTED}@`);
  };
}
