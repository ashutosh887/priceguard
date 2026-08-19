/**
 * What a collector id and a snapshot id are allowed to be.
 *
 * One definition, because there are now two stores. On disk an id becomes a path segment, so
 * anything that could escape the store root or confuse a shell has to be refused. In the MongoDB
 * archive the same two ids are joined into an `_id` — and a rule that lived only in
 * `snapshot-store.ts` left that side unguarded, which is how two distinct captures could have
 * collided on one document (`a:b` + `c` and `a` + `b:c` produce the same `_id`).
 *
 * The character class already excluded `:`, so the archive gets its separator guarantee for free
 * from the rule the disk side was enforcing anyway. That is the reason to share the definition
 * rather than write a second one that agrees with this one today.
 */

import { SnapshotStoreError } from './errors.js';

/**
 * Letters, digits, `.`, `_`, `-`. Deliberately narrow.
 *
 * Note what is absent and load-bearing elsewhere: `/` and `..` (path escape), whitespace and
 * shell metacharacters (a store root pasted into a command), and `:` (the archive's `_id`
 * separator, and a character Windows refuses in a filename).
 */
export const SAFE_ID = /^[A-Za-z0-9._-]+$/;

export function isSafeId(value: string): boolean {
  return SAFE_ID.test(value) && value !== '.' && value !== '..';
}

/** Throws `SnapshotStoreError` naming the offending id, never just "invalid input". */
export function assertSafeId(kind: string, value: string): void {
  if (!isSafeId(value)) {
    throw new SnapshotStoreError(
      `Unsafe ${kind} ${JSON.stringify(value)}: it becomes a path segment on disk and half of a ` +
        "document id in the archive, so only letters, digits, '.', '_' and '-' are allowed.",
    );
  }
}
