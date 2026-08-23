/**
 * The durable archive: captures somewhere that is not one laptop's disk.
 *
 * Nothing outside this folder and `src/cli/archive.ts` may import `mongodb`, and nothing here
 * imports it at module load. `openMongoArchive` does it dynamically. That is what keeps
 * `dependencies` empty and lets every other command run with the driver absent.
 */

export { canonicalJson, createRedactor, digestOf, documentId, REDACTED } from './identity.js';
export {
  healEventForIdChange,
  healEventForResult,
  healGateOf,
  healOutcomeOf,
  recordHealAttempt,
} from './heal-record.js';
export type { HealEventInput, HealRecordAttempt } from './heal-record.js';
export { createMemoryArchive } from './memory.js';
export type { MemoryArchive, MemoryArchiveOptions } from './memory.js';
export { ArchiveUnavailableError, isDuplicateKeyError, openMongoArchive } from './mongo.js';
export type { MongoArchiveOptions } from './mongo.js';
export {
  buildHealEvent,
  buildNightEvent,
  classificationOf,
  describeEvent,
  describePageLoads,
  healEventId,
  HEAL_GATES,
  HEAL_OUTCOMES,
  nightEventId,
  PAGE_LOAD_BASES,
  nightOf,
  WATCH_EXIT_MEANINGS,
} from './ledger.js';
export type {
  EventLedger,
  HealEvent,
  HealGate,
  HealOutcome,
  LedgerEvent,
  LedgerQuery,
  LedgerWriteResult,
  NightClassification,
  NightEvent,
  PageLoadsBasis,
} from './ledger.js';
export { describeConflict, planPush } from './push.js';
export type { PushPlan } from './push.js';
export { archiveReader, DEFAULT_READER_CAP } from './reader.js';
export type {
  ArchiveConflict,
  ArchivedSnapshot,
  DurableArchive,
  PushResult,
  SnapshotArchive,
} from './types.js';
