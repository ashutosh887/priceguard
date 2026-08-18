/**
 * Every failure this module can produce, as a named type.
 *
 * These are thrown, not returned, because each one means a caller is about to compute a
 * statistic over data it cannot trust — and a wrong number that looks fine is the exact
 * failure mode this project exists to catch.
 */

/** Base class, so a caller can catch everything the store throws in one clause. */
export class SnapshotStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotStoreError';
  }
}

/**
 * A file under the store root is not a `Snapshot`.
 *
 * Always names the file: a truncated write or a hand-edited fixture must be traceable to
 * one path on disk, never swallowed into a half-populated object that quietly skews a
 * baseline.
 */
export class MalformedSnapshotError extends SnapshotStoreError {
  readonly filePath: string;
  readonly reason: string;

  constructor(filePath: string, reason: string) {
    super(`Malformed snapshot file ${filePath}: ${reason}`);
    this.name = 'MalformedSnapshotError';
    this.filePath = filePath;
    this.reason = reason;
  }
}

/**
 * A baseline could not be computed from the window it was given.
 *
 * Callers are expected to catch this and pass a `null` baseline downstream — the watcher
 * contract already allows for "not enough history yet". Inventing a baseline out of
 * unusable snapshots would be worse than having none.
 */
export class BaselineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BaselineError';
  }
}
