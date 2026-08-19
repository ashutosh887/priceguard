/**
 * The MongoDB implementation of `SnapshotArchive`.
 *
 * The driver is imported **dynamically**, and that is the whole design. `mongodb` sits in
 * `optionalDependencies`: the board, the detector, the replay harness and every test run must
 * work with it absent, so nothing may import it at module load. A missing driver has to produce
 * a sentence a person can act on, not a resolution error out of Node.
 *
 * One collection, one document per capture, `_id` = `<collectorId>:<snapshotId>`. That makes the
 * archive idempotent for free: the nightly script can run twice and the second run inserts
 * nothing. A snapshot is immutable evidence, so a re-push of the same id is a no-op rather than
 * an update — and an id arriving with genuinely different bytes is a bug to surface, not a value
 * to overwrite.
 */

import type { Snapshot } from '../core/types.js';
import type { ArchivedSnapshot, PushResult, SnapshotArchive } from './types.js';

const COLLECTION = 'snapshots';

export class ArchiveUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ArchiveUnavailableError';
  }
}

/** `<collectorId>:<snapshotId>` — the identity that makes a push idempotent. */
function documentId(collectorId: string, snapshotId: string): string {
  return `${collectorId}:${snapshotId}`;
}

/**
 * Opens the archive, or explains why it cannot.
 *
 * @param uri a MongoDB connection string, from `MONGODB_URI`. Never logged: it carries a password.
 */
export async function openMongoArchive(uri: string, dbName: string): Promise<SnapshotArchive> {
  let MongoClient: typeof import('mongodb').MongoClient;
  try {
    ({ MongoClient } = await import('mongodb'));
  } catch (error) {
    throw new ArchiveUnavailableError(
      'the `mongodb` driver is not installed. It is an optional dependency, because everything ' +
        'except `npm run archive` works without it — run `npm install --save-optional mongodb`.',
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
    );
  }

  const collection = client.db(dbName).collection<ArchivedSnapshot & { _id: string }>(COLLECTION);
  // Queried on every pull, and the archive is expected to outgrow a collection scan.
  await collection.createIndex({ collectorId: 1, capturedAt: 1 });

  return {
    async push(snapshots: readonly Snapshot[]): Promise<PushResult> {
      if (snapshots.length === 0) return { inserted: 0, skipped: 0 };

      const operations = snapshots.map((snapshot) => ({
        updateOne: {
          filter: { _id: documentId(snapshot.collectorId, snapshot.snapshotId) },
          // `$setOnInsert` and nothing else: an archived capture is never rewritten.
          update: {
            $setOnInsert: {
              collectorId: snapshot.collectorId,
              snapshotId: snapshot.snapshotId,
              capturedAt: snapshot.capturedAt,
              snapshot,
            },
          },
          upsert: true,
        },
      }));

      const result = await collection.bulkWrite(operations, { ordered: false });
      const inserted = result.upsertedCount;
      return { inserted, skipped: snapshots.length - inserted };
    },

    async pull(collectorId: string): Promise<Snapshot[]> {
      const documents = await collection
        .find({ collectorId }, { sort: { capturedAt: 1 } })
        .toArray();
      return documents.map((document) => document.snapshot);
    },

    async collectorIds(): Promise<string[]> {
      const ids = await collection.distinct('collectorId');
      return [...ids].sort();
    },

    async close(): Promise<void> {
      await client.close();
    },
  };
}
