/**
 * The MongoDB implementation of `SnapshotArchive`.
 *
 * The driver is imported **dynamically**, and that is the whole design. `mongodb` sits in
 * `optionalDependencies`: the board, the detector, the replay harness and every test run must
 * work with it absent, so nothing may import it at module load. A missing driver has to produce
 * a sentence a person can act on, not a resolution error out of Node.
 *
 * One collection, one document per capture, `_id` = `<collectorId>:<snapshotId>`, both halves
 * checked by the same rule the disk store uses, so two captures cannot collide on one document.
 * That makes the archive idempotent for free: the nightly script can run twice and the second run
 * inserts nothing. A snapshot is immutable evidence, so a re-push of the same id writes nothing,
 * and an id arriving with genuinely different bytes is reported as a conflict, compared by stored
 * digest, not assumed.
 *
 * Three properties this file is responsible for, each of which was prose before:
 *
 * 1. **Nothing leaves here carrying the connection string.** One redactor, built at open, applied
 *    to every method. The URI contains the cluster password and the CLI prints `error.message`.
 * 2. **Nothing leaves here unvalidated.** Reads go through `validateSnapshot`, the same check
 *    every disk read uses, because a pull can land inside `fixtures/` and therefore inside the
 *    evidence the deployed site is built from.
 * 3. **The client is always closed.** A failure between `connect()` and the returned object used
 *    to escape with the client open and the caller's `finally { archive.close() }` never reached,
 *    which hangs the process.
 */

import type { ProductRow, Snapshot } from '../core/types.js';
import { MalformedSnapshotError, validateProductRow, validateSnapshot } from '../store/index.js';
import type { RowValidator } from '../store/index.js';
import { createRedactor, documentId } from './identity.js';
import type { EventLedger, LedgerEvent, LedgerQuery, LedgerWriteResult } from './ledger.js';
import { planPush } from './push.js';
import type { ArchivedSnapshot, DurableArchive, PushResult, RateLimiter } from './types.js';

const COLLECTION = 'snapshots';
const LIMITS = 'rate_limits';
const EVENTS = 'events';

/** Same shape the disk store keeps: `<collectorId>/<capturedAt>-<snapshotId>`, sorted by capture time. */
const HISTORY_INDEX = { collectorId: 1, capturedAt: 1 } as const;

/** How the ledger is read: one collector's events, newest first. */
const LEDGER_INDEX = { collectorId: 1, recordedAt: -1 } as const;

export class ArchiveUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ArchiveUnavailableError';
  }
}

/**
 * Databases whose index this process has already ensured.
 *
 * `createIndex` on an existing index is a no-op server-side, but it was a round trip on every
 * single invocation, including `--events` and `--baseline`, which never write. Keyed by database
 * name, which is all that is needed for a CLI that opens one archive per run.
 */
const indexedDatabases = new Set<string>();

export interface MongoArchiveOptions<TRow> {
  /**
   * How one row of a pulled capture is checked.
   *
   * Present because `SnapshotStore` is generic in the row type and the archive was not, so a store
   * holding a foreign collector's rows, the `--schema` path, could not be archived at all. Pass
   * `validateOpaqueRow` for those; omit it and every read gets the full `ProductRow` check.
   */
  parseRow?: RowValidator<TRow>;
}

/**
 * Opens the archive, or explains why it cannot.
 *
 * @param uri a MongoDB connection string, from `MONGODB_URI`. Never logged: it carries a password.
 */
/**
 * Whether a driver error is a unique-index collision, `_id` already taken.
 *
 * Exported so the limiter's one non-obvious branch is testable without a cluster: the suite runs
 * with no network, so the alternative was leaving the E11000 mapping unpinned, which is how it
 * shipped wrong in the first place.
 *
 * Checked structurally rather than with `instanceof MongoServerError`. `mongodb` is an optional
 * dependency loaded dynamically, so a class identity from this module's own import is not something
 * to lean on, and the driver has carried this as both a bare `code` and a wrapped error over
 * versions.
 */
export function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 11000
  );
}

export async function openMongoArchive<TRow = ProductRow>(
  uri: string,
  dbName: string,
  options: MongoArchiveOptions<TRow> = {},
): Promise<DurableArchive<TRow>> {
  const parseRow = options.parseRow ?? (validateProductRow as RowValidator<TRow>);
  const redact = createRedactor(uri);

  let MongoClient: typeof import('mongodb').MongoClient;
  try {
    ({ MongoClient } = await import('mongodb'));
  } catch (error) {
    throw new ArchiveUnavailableError(
      'the `mongodb` driver is not installed. It is an optional dependency, because everything ' +
        'except `npm run archive` works without it. Run `npm install --save-optional mongodb`.',
      { cause: error },
    );
  }

  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000 });
  try {
    await client.connect();
  } catch (error) {
    // The message from the driver can contain the URI, and the URI contains the password.
    await client.close().catch(() => undefined);
    throw new ArchiveUnavailableError(
      'could not reach the MongoDB cluster. Check that MONGODB_URI is right and that this ' +
        "machine's IP is on the Atlas access list.",
      { cause: error },
    );
  }

  const database = client.db(dbName);
  const collection = database.collection<ArchivedSnapshot<TRow> & { _id: string }>(COLLECTION);
  const events = database.collection<LedgerEvent>(EVENTS);
  const limits = database.collection<{ _id: string; at: string; count: number }>(LIMITS);

  // Everything from here to the returned object runs inside this try: a throw between a
  // successful `connect()` and the caller receiving something with a `close()` on it leaks the
  // client, and the process then hangs on an open socket after printing the error.
  try {
    if (!indexedDatabases.has(dbName)) {
      await collection.createIndex(HISTORY_INDEX);
      await events.createIndex(LEDGER_INDEX);
      indexedDatabases.add(dbName);
    }
  } catch (error) {
    await client.close().catch(() => undefined);
    // Deliberately fatal rather than a warning. This archive exists to outgrow Bright Data's
    // 16-day retention, so every read it will ever serve is `(collectorId, capturedAt)` over a
    // collection that only grows; degrading silently to a collection scan is a decision nobody
    // would revisit. The usual cause is a database user without index rights.
    throw new ArchiveUnavailableError(
      `connected to ${dbName}, but could not create the (collectorId, capturedAt) index the ` +
        'archive reads through. Usually a database user without index privileges. ' +
        `Driver said: ${redact(messageOf(error))}`,
      { cause: error },
    );
  }

  /** Every failure that leaves this module has the connection string taken out of it, once. */
  const guard = async <T>(what: string, operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      // Our own message, built from our own strings, it never saw the URI, and it names the
      // document that is corrupt, which is the point of it.
      if (error instanceof MalformedSnapshotError) throw error;
      throw new ArchiveUnavailableError(`the archive could not ${what}: ${redact(messageOf(error))}`, {
        cause: error,
      });
    }
  };

  /** One document back to a validated `Snapshot`, or a named failure. */
  const read = (document: ArchivedSnapshot<TRow> & { _id: string }): Snapshot<TRow> =>
    validateSnapshot(document.snapshot, `archive:${dbName}.${COLLECTION}#${document._id}`, parseRow);

  /**
   * The ledger, on the same client.
   *
   * Nights upsert. A re-run of the nightly script re-evaluates the same night and the later
   * reading wins, with `firstRecordedAt` kept so the re-record is visible. Heals insert once and
   * are never rewritten, the same rule the captures follow.
   */
  const ledger: EventLedger = {
    async record(entries: readonly LedgerEvent[]): Promise<LedgerWriteResult> {
      if (entries.length === 0) return { inserted: 0, updated: 0, skipped: 0 };

      return guard('write to the event ledger', async () => {
        const nights = entries.filter((entry) => entry.kind === 'night');
        const heals = entries.filter((entry) => entry.kind === 'heal');
        const result: LedgerWriteResult = { inserted: 0, updated: 0, skipped: 0 };

        if (nights.length > 0) {
          const written = await events.bulkWrite(
            nights.map((entry) => ({
              updateOne: {
                filter: { _id: entry._id },
                update: {
                  $set: entry,
                  $setOnInsert: { firstRecordedAt: entry.recordedAt },
                },
                upsert: true,
              },
            })),
            { ordered: false },
          );
          result.inserted += written.upsertedCount;
          result.updated += written.modifiedCount;
        }

        if (heals.length > 0) {
          const written = await events.bulkWrite(
            heals.map((entry) => ({
              updateOne: {
                filter: { _id: entry._id },
                update: { $setOnInsert: { ...entry, firstRecordedAt: entry.recordedAt } },
                upsert: true,
              },
            })),
            { ordered: false },
          );
          result.inserted += written.upsertedCount;
          result.skipped += heals.length - written.upsertedCount;
        }

        return result;
      });
    },

    async recent(query: LedgerQuery): Promise<LedgerEvent[]> {
      if (query.limit <= 0) return [];
      return guard('read the event ledger', async () => {
        const filter: Record<string, unknown> = {};
        if (query.collectorId !== undefined) filter['collectorId'] = query.collectorId;
        if (query.kind !== undefined) filter['kind'] = query.kind;
        if (query.since !== undefined) filter['recordedAt'] = { $gte: query.since };

        const documents = await events
          .find(filter, { sort: { recordedAt: -1 }, limit: query.limit })
          .toArray();
        // Anything that is not one of the two shapes this repo writes is dropped rather than
        // handed on: the ledger is read to make claims from, so an unrecognised document is a
        // document nobody can vouch for.
        return documents.filter((document) => document.kind === 'night' || document.kind === 'heal');
      });
    },
  };

  /**
   * The window is the condition, not a read followed by a write.
   *
   * `updateOne` with `at` older than the cutoff means the database decides who wins. Reading first
   * and then writing would let two callers both pass the check before either wrote.
   */
  const limiter: RateLimiter = {
    async lastTakenAt(name: string): Promise<string | null> {
      return guard(`read the ${name} limit`, async () => {
        const doc = await limits.findOne({ _id: name });
        return doc?.at ?? null;
      });
    },

    async take(name: string, now: Date, windowMs: number): Promise<boolean> {
      return guard(`take the ${name} limit`, async () => {
        const cutoff = new Date(now.getTime() - windowMs).toISOString();
        try {
          const result = await limits.updateOne(
            { _id: name, $or: [{ at: { $lt: cutoff } }, { at: { $exists: false } }] },
            { $set: { at: now.toISOString() }, $inc: { count: 1 } },
            { upsert: true },
          );
          return result.modifiedCount > 0 || result.upsertedCount > 0;
        } catch (error) {
          // A held lock lands here, and it is the *ordinary* outcome, not a fault.
          //
          // The filter is narrowed to a document whose `at` is older than the cutoff. While the
          // window is still open no document matches it, and `upsert: true` then makes Mongo try to
          // insert one carrying this `_id`, which already exists. That is E11000: the unique index
          // on `_id` refusing a second `refresh-lock`. So the one branch this limiter exists to
          // express, "somebody already holds it", arrived as a thrown driver error.
          //
          // Deployed, that was worse than a crash. `guard` wraps anything thrown as
          // ArchiveUnavailableError, `refreshLive` treats an unavailable archive as reason to fall
          // back to the committed captures, and the fallback path is deliberately unlimited. So a
          // refusal became a successful unlimited refresh, and the shared hour the lock exists to
          // enforce turned into a suggestion. `refreshFromArchive`'s own comment says falling back
          // on a refusal must never happen; this is how it happened anyway.
          //
          // The in-memory limiter returns `false` here, which is why the suite never saw it. Two
          // implementations of one contract, and only the one nothing tested was on the request path.
          if (isDuplicateKeyError(error)) return false;
          throw error;
        }
      });
    },
  };

  return {
    ledger,
    limiter,

    async push(snapshots: readonly Snapshot<TRow>[]): Promise<PushResult> {
      if (snapshots.length === 0) return { inserted: 0, skipped: 0, conflicts: [], failures: [] };

      return guard('write the captures', async () => {
        // Digests only. Enough to tell held-and-identical from held-and-different without pulling
        // back the rows of every capture we are about to not write.
        const ids = snapshots.map((snapshot) => `${snapshot.collectorId}:${snapshot.snapshotId}`);
        const existing = await collection
          .find({ _id: { $in: ids } }, { projection: { _id: 1, digest: 1 } })
          .toArray();
        const held = new Map<string, string | null>(
          existing.map((document) => [document._id, document.digest ?? null]),
        );

        const plan = planPush(snapshots, held);
        if (plan.toInsert.length === 0) {
          return { inserted: 0, skipped: plan.skipped, conflicts: plan.conflicts, failures: [] };
        }

        // `$setOnInsert` even though the ids were just checked: another machine may insert between
        // the read and the write, and an archived capture is never rewritten.
        const operations = plan.toInsert.map((document) => ({
          updateOne: {
            filter: { _id: document._id },
            update: { $setOnInsert: document },
            upsert: true,
          },
        }));

        const written = await bulkWrite(() => collection.bulkWrite(operations, { ordered: false }));
        return {
          inserted: written.inserted,
          // A duplicate-key rejection is a capture another writer inserted first, held, not
          // failed. Everything else is a write that did not happen and must not be reported as
          // "already held", which is what `length - upsertedCount` used to do.
          skipped: plan.skipped + written.duplicates,
          conflicts: plan.conflicts,
          failures: written.failures,
        };
      });
    },

    async load(collectorId: string, snapshotId: string): Promise<Snapshot<TRow> | null> {
      const _id = documentId(collectorId, snapshotId);
      return guard(`read ${_id}`, async () => {
        const document = await collection.findOne({ _id });
        return document === null ? null : read(document);
      });
    },

    async recent(collectorId: string, n: number): Promise<Snapshot<TRow>[]> {
      if (n <= 0) return [];
      return guard(`read the last ${n} captures for ${collectorId}`, async () => {
        // Newest first with a limit, then reversed: the sort has to run on the indexed direction
        // for the limit to bound the work rather than just the output.
        const documents = await collection
          .find({ collectorId }, { sort: { capturedAt: -1 }, limit: n })
          .toArray();
        return documents.reverse().map(read);
      });
    },

    async since(collectorId: string, iso: string, limit: number): Promise<Snapshot<TRow>[]> {
      if (limit <= 0) return [];
      return guard(`read captures for ${collectorId} since ${iso}`, async () => {
        const documents = await collection
          .find({ collectorId, capturedAt: { $gte: iso } }, { sort: { capturedAt: 1 }, limit })
          .toArray();
        return documents.map(read);
      });
    },

    async count(collectorId: string): Promise<number> {
      return guard(`count captures for ${collectorId}`, () =>
        collection.countDocuments({ collectorId }),
      );
    },

    async collectorIds(): Promise<string[]> {
      return guard('list its collectors', async () => {
        const ids = await collection.distinct('collectorId');
        return [...ids].sort();
      });
    },

    async close(): Promise<void> {
      await client.close();
    },
  };
}

interface BulkOutcome {
  inserted: number;
  /** Ids a concurrent writer got to first. Held, not failed. */
  duplicates: number;
  failures: string[];
}

/**
 * A bulk write, with the counts kept whichever way it ends.
 *
 * The driver throws `MongoBulkWriteError` when an unordered batch had *any* failure, and the
 * successful writes in that same batch still happened. Catching it without reading `error.result`
 * loses them, so a partly-successful push reported zero inserted and, because `skipped` was
 * inferred by subtraction, reported the failures as captures the archive already held.
 */
async function bulkWrite(execute: () => Promise<{ upsertedCount: number }>): Promise<BulkOutcome> {
  try {
    const result = await execute();
    return { inserted: result.upsertedCount, duplicates: 0, failures: [] };
  } catch (error) {
    const bulk = asBulkWriteError(error);
    if (bulk === null) throw error;

    const duplicates = bulk.writeErrors.filter((writeError) => writeError.code === 11000);
    const failures = bulk.writeErrors.filter((writeError) => writeError.code !== 11000);

    return {
      inserted: bulk.upsertedCount,
      duplicates: duplicates.length,
      failures: failures.map((writeError) => writeError.message),
    };
  }
}

interface BulkWriteFailure {
  upsertedCount: number;
  writeErrors: Array<{ code: number | undefined; message: string }>;
}

/**
 * `MongoBulkWriteError` read by shape rather than by `instanceof`.
 *
 * Importing the class would be a value import of `mongodb` in a module that is only allowed to
 * touch the driver dynamically, and the error can also arrive from a different copy of the
 * driver in the tree, where `instanceof` is false anyway.
 */
function asBulkWriteError(error: unknown): BulkWriteFailure | null {
  if (!(error instanceof Error) || error.name !== 'MongoBulkWriteError') return null;

  const candidate = error as unknown as {
    result?: { upsertedCount?: unknown; nUpserted?: unknown };
    writeErrors?: unknown;
  };
  const result = candidate.result ?? {};
  const upsertedCount =
    typeof result.upsertedCount === 'number'
      ? result.upsertedCount
      : typeof result.nUpserted === 'number'
        ? result.nUpserted
        : 0;

  const raw = Array.isArray(candidate.writeErrors)
    ? candidate.writeErrors
    : candidate.writeErrors === undefined
      ? []
      : [candidate.writeErrors];

  const writeErrors = raw.map((writeError) => {
    const shaped = writeError as { code?: unknown; errmsg?: unknown; message?: unknown };
    return {
      code: typeof shaped.code === 'number' ? shaped.code : undefined,
      message:
        typeof shaped.errmsg === 'string'
          ? shaped.errmsg
          : typeof shaped.message === 'string'
            ? shaped.message
            : 'the cluster rejected the write without saying why',
    };
  });

  return { upsertedCount, writeErrors };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
