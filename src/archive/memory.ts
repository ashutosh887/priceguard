/**
 * The archive, in memory.
 *
 * The interface was designed for this and it was never written, which is why `src/archive/` had
 * zero tests: every property worth asserting, idempotence, the conflict report, ordering, the
 * bounded reads, `close()` reached on the failure path, needs a store to assert it against, and
 * the only store was a cluster over the network.
 *
 * It shares `planPush` and `validateSnapshot` with the MongoDB implementation rather than
 * reimplementing them, so a test that passes here is a test about the real semantics and not about
 * a second, more forgiving archive. What it does not share is the network, the driver and the
 * credentials: so the suite runs with `mongodb` uninstalled, which is the invariant the whole
 * module exists to protect.
 */

import type { ProductRow, Snapshot } from '../core/types.js';
import { validateProductRow, validateSnapshot } from '../store/index.js';
import type { RowValidator } from '../store/index.js';
import { digestOf, documentId } from './identity.js';
import type { EventLedger, LedgerEvent, LedgerQuery, LedgerWriteResult } from './ledger.js';
import { planPush } from './push.js';
import type { ArchivedSnapshot, DurableArchive, PushResult, RateLimiter } from './types.js';

export interface MemoryArchiveOptions<TRow> {
  /** Captures the archive already holds. Written straight in, digests computed. */
  seed?: readonly Snapshot<TRow>[];
  parseRow?: RowValidator<TRow>;
  /**
   * Stands in for a cluster that refuses a write: return a message to reject that document.
   *
   * The one thing an in-memory fake otherwise cannot exercise is the partial-failure arithmetic,
   * the case where an unordered batch inserts some documents and the cluster rejects others.
   */
  rejectWrite?: (document: ArchivedSnapshot<TRow>) => string | null;
}

export interface MemoryArchive<TRow = ProductRow> extends DurableArchive<TRow> {
  /** How many times `close()` was called. Asserting the `finally` needs this. */
  readonly closes: number;
  /** Everything held, in insertion order. */
  documents(): Array<ArchivedSnapshot<TRow> & { _id: string }>;
  /**
   * Writes a document without validating it, a capture archived by an older schema, or one
   * corrupted in place. There is no other way to test that reads validate.
   */
  seedRaw(document: Partial<ArchivedSnapshot<TRow>> & { _id: string; collectorId: string; capturedAt: string }): void;
}

export function createMemoryArchive<TRow = ProductRow>(
  options: MemoryArchiveOptions<TRow> = {},
): MemoryArchive<TRow> {
  const parseRow = options.parseRow ?? (validateProductRow as RowValidator<TRow>);
  const documents = new Map<string, ArchivedSnapshot<TRow> & { _id: string }>();
  const entries = new Map<string, LedgerEvent>();
  let closes = 0;

  for (const snapshot of options.seed ?? []) {
    const _id = documentId(snapshot.collectorId, snapshot.snapshotId);
    documents.set(_id, {
      _id,
      collectorId: snapshot.collectorId,
      snapshotId: snapshot.snapshotId,
      capturedAt: snapshot.capturedAt,
      digest: digestOf(snapshot),
      snapshot,
    });
  }

  const read = (document: ArchivedSnapshot<TRow> & { _id: string }): Snapshot<TRow> =>
    validateSnapshot(document.snapshot, `archive:memory#${document._id}`, parseRow);

  const historyOf = (collectorId: string): Array<ArchivedSnapshot<TRow> & { _id: string }> =>
    [...documents.values()]
      .filter((document) => document.collectorId === collectorId)
      .sort((a, b) => (a.capturedAt < b.capturedAt ? -1 : a.capturedAt > b.capturedAt ? 1 : 0));

  // The same two write semantics the Mongo ledger implements, for the same reasons: a night is an
  // evaluation and can be re-evaluated; a heal is an attempt that happened and is never rewritten.
  const ledger: EventLedger = {
    async record(incoming: readonly LedgerEvent[]): Promise<LedgerWriteResult> {
      const result: LedgerWriteResult = { inserted: 0, updated: 0, skipped: 0 };

      for (const event of incoming) {
        const held = entries.get(event._id);
        if (held === undefined) {
          entries.set(event._id, { ...event, firstRecordedAt: event.recordedAt });
          result.inserted += 1;
          continue;
        }
        if (event.kind === 'heal') {
          result.skipped += 1;
          continue;
        }
        entries.set(event._id, { ...event, firstRecordedAt: held.firstRecordedAt ?? held.recordedAt });
        result.updated += 1;
      }

      return result;
    },

    async recent(query: LedgerQuery): Promise<LedgerEvent[]> {
      if (query.limit <= 0) return [];
      return [...entries.values()]
        .filter((event) => query.collectorId === undefined || event.collectorId === query.collectorId)
        .filter((event) => query.kind === undefined || event.kind === query.kind)
        .filter((event) => query.since === undefined || event.recordedAt >= query.since)
        .sort((a, b) => (a.recordedAt < b.recordedAt ? 1 : a.recordedAt > b.recordedAt ? -1 : 0))
        .slice(0, query.limit);
    },
  };

  /** The same contract as the driver's, in a Map. Deterministic, so a test can drive the window. */
  const taken = new Map<string, string>();
  const limiter: RateLimiter = {
    async lastTakenAt(name: string): Promise<string | null> {
      return taken.get(name) ?? null;
    },
    async take(name: string, now: Date, windowMs: number): Promise<boolean> {
      const last = taken.get(name);
      if (last !== undefined && Date.parse(last) > now.getTime() - windowMs) return false;
      taken.set(name, now.toISOString());
      return true;
    },
  };

  return {
    ledger,
    limiter,

    get closes() {
      return closes;
    },

    documents() {
      return [...documents.values()];
    },

    seedRaw(document) {
      documents.set(document._id, document as ArchivedSnapshot<TRow> & { _id: string });
    },

    async push(snapshots: readonly Snapshot<TRow>[]): Promise<PushResult> {
      if (snapshots.length === 0) return { inserted: 0, skipped: 0, conflicts: [], failures: [] };

      const held = new Map<string, string | null>(
        [...documents.values()].map((document) => [document._id, document.digest ?? null]),
      );
      const plan = planPush(snapshots, held);

      let inserted = 0;
      const failures: string[] = [];
      for (const document of plan.toInsert) {
        const rejection = options.rejectWrite?.(document) ?? null;
        if (rejection !== null) {
          failures.push(rejection);
          continue;
        }
        documents.set(document._id, document);
        inserted += 1;
      }

      return { inserted, skipped: plan.skipped, conflicts: plan.conflicts, failures };
    },

    async load(collectorId: string, snapshotId: string): Promise<Snapshot<TRow> | null> {
      const document = documents.get(documentId(collectorId, snapshotId));
      return document === undefined ? null : read(document);
    },

    async recent(collectorId: string, n: number): Promise<Snapshot<TRow>[]> {
      if (n <= 0) return [];
      const history = historyOf(collectorId);
      return history.slice(Math.max(0, history.length - n)).map(read);
    },

    async since(collectorId: string, iso: string, limit: number): Promise<Snapshot<TRow>[]> {
      if (limit <= 0) return [];
      return historyOf(collectorId)
        .filter((document) => document.capturedAt >= iso)
        .slice(0, limit)
        .map(read);
    },

    async count(collectorId: string): Promise<number> {
      return historyOf(collectorId).length;
    },

    async collectorIds(): Promise<string[]> {
      return [...new Set([...documents.values()].map((document) => document.collectorId))].sort();
    },

    async close(): Promise<void> {
      closes += 1;
    },
  };
}
