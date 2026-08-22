/**
 * The event ledger: what the watchers said, and what a heal did about it, in queryable form.
 *
 * Nothing in this repo persisted a verdict. `scripts/nightly-capture.sh` ran the capture and the
 * watchers and appended stdout to `logs/nightly-YYYY-MM.log`, which is gitignored, so the entire
 * operational history of this system lived in one untracked text file plus run envelopes under a
 * gitignored `docs/`. Nothing could answer "how many nights has this collector been quiet", and
 * nothing could answer the question the whole hackathon is about:
 *
 *     the Collector ID never changes across a heal
 *
 * That is the thesis, and until now it was a sentence in a README. A heal event carries
 * `collectorIdBefore`, `collectorIdAfter` and `collectorIdChanged`, so the claim is a query with an
 * answer: `{ kind: 'heal', collectorIdChanged: true }` returning nothing is the evidence, and it
 * is evidence that would survive being wrong.
 *
 * Two write semantics in one collection, and the difference is deliberate:
 *
 * - A **night** is an evaluation, and re-running the nightly script re-evaluates the same night.
 *   The later record supersedes the earlier one, so it upserts. `firstRecordedAt` is kept, so a
 *   re-record is visible rather than invisible.
 * - A **heal** is an attempt that happened, at a time, with a prompt, and it is never re-decided.
 *   It inserts once and is never rewritten, the same rule the snapshots collection follows,
 *   for the same reason.
 *
 * Pure: builders only, no driver, no clock, no I/O. The Mongo half is in `mongo.ts` and the
 * in-memory half in `memory.ts`, and both write documents this module shaped.
 */

import type { Baseline, Snapshot, Verdict, VerdictClass } from '../core/types.js';
import { verdictClassOf } from '../core/types.js';
import { assertSafeId } from '../store/ids.js';

/** What a night amounted to. `quiet` is the good one. */
export type NightClassification = VerdictClass | 'quiet';

/**
 * Which fired verdict names the night, when more than one did.
 *
 * The same precedence `watch:once` uses for its exit code: a break outranks an implausible value
 * because there is nothing to trust in the values of a broken run, and staleness is the weakest
 * signal of the three. Written as a list rather than a chain of ifs so that a `VerdictClass` added
 * to the union and forgotten here fails the compiler instead of vanishing from the ledger.
 */
const CLASSIFICATION_PRECEDENCE: readonly VerdictClass[] = [
  'extraction-break',
  'value-implausible',
  'data-stale',
];

/** What each `watch:once` exit code means, so the ledger records the meaning and not just the number. */
export const WATCH_EXIT_MEANINGS: Readonly<Record<number, string>> = {
  0: 'quiet',
  1: 'extraction break, heal it',
  2: 'bad input',
  3: 'implausible value, look first',
};

interface LedgerEventBase {
  /** `<kind>:<collectorId>:<night or startedAt>`. Idempotent by construction. */
  _id: string;
  night: string;
  /** ISO 8601. Rewritten on a re-record; `firstRecordedAt` is not. */
  recordedAt: string;
  firstRecordedAt?: string;
  collectorId: string;
}

/** One collector, one night, as the watchers saw it. */
export interface NightEvent extends LedgerEventBase {
  kind: 'night';
  snapshotId: string;
  capturedAt: string;
  status: Snapshot['status'];
  rowCount: number;
  /** Null when there was not enough history to compute one, a state a reader acts on. */
  baseline: { sampleSize: number; rowCountMean: number; computedAt: string } | null;
  /** Every watcher's reading, verbatim: `fired`, its reasons, and the numbers behind the call. */
  verdicts: Verdict[];
  classification: NightClassification;
  /**
   * What `npm run watch:once` returned that night, and what that code means.
   *
   * Recorded beside the verdicts rather than derived from them, so the two can be compared. They
   * are computed by the same watchers over the same store, so a disagreement means the nightly run
   * and this record did not see the same thing, which is worth knowing and impossible to notice if
   * only one of them is kept.
   */
  nightly: { exitCode: number | null; meaning: string };
}

/** One heal attempt: what triggered it, what it was told, who approved, what came back. */
export interface HealEvent extends LedgerEventBase {
  kind: 'heal';
  /** ISO 8601. Part of the id: a night can hold more than one attempt. */
  startedAt: string;
  /** The identity under test. Equal to `collectorId` unless something went very wrong. */
  collectorIdBefore: string;
  collectorIdAfter: string;
  /**
   * The thesis, as a boolean.
   *
   * A heal rewrites the collector's template and keeps its id, which is what makes a repaired
   * scraper the *same* scraper, every downstream reference, every baseline, every row of history
   * still points at it. `false` on every event is the claim; one `true` falsifies it.
   */
  collectorIdChanged: boolean;
  /** Which watcher's verdict the loop acted on. */
  trigger: string;
  /**
   * The heal-vs-rebuild read of the evidence, classified before the first billed call.
   *
   * Written by the loop's own preflight (`classifyHeal`), so a row whose outcome says
   * `failed` can be told apart from one that should never have started. Absent on rows
   * recorded before the classifier shipped; absence is not `unclear`.
   */
  classification?: string;
  prompt: { text: string; length: number };
  /** What the human gate did. `dry-run` means nothing was ever sent. */
  gate: HealGate;
  outcome: HealOutcome;
  /** Bright Data page loads the loop spent, when it is known. */
  pageLoads: number | null;
  /**
   * Where that number came from. Recorded because the number alone is not readable.
   *
   * The README's credit accounting is partly arrived at by subtracting one `bdata budget` reading
   * from another, because nothing in this repo meters a single operation. A ledger row that said
   * `pageLoads: 38` without saying whether 38 was read off an invoice or computed from the cost
   * estimate would launder that estimate into a measurement. The one thing a ledger must not do.
   *
   * - `measured`. A human read `bdata budget` before and after, or the platform reported it.
   * - `upper-bound`, the loop's own ceiling: what it could have billed at most. `heal` writes this,
   *   because the CLI posts `custom_input: []` and the platform decides how many pages to load.
   * - `unknown`. Nothing was recorded, which is what a null means.
   */
  pageLoadsBasis: PageLoadsBasis;
}

/** How a page-load figure was arrived at. See `HealEvent.pageLoadsBasis`. */
export const PAGE_LOAD_BASES = ['measured', 'upper-bound', 'unknown'] as const;
export type PageLoadsBasis = (typeof PAGE_LOAD_BASES)[number];

export const HEAL_GATES = ['approved', 'rejected', 'refused', 'dry-run'] as const;
export type HealGate = (typeof HEAL_GATES)[number];

export const HEAL_OUTCOMES = ['healed', 'planned', 'refused', 'failed', 'unverified'] as const;
export type HealOutcome = (typeof HEAL_OUTCOMES)[number];

export type LedgerEvent = NightEvent | HealEvent;

/** What a read of the ledger is allowed to ask for. Bounded, like every archive read. */
export interface LedgerQuery {
  collectorId?: string;
  kind?: LedgerEvent['kind'];
  /** ISO 8601: events recorded at or after this. */
  since?: string;
  limit: number;
}

/** Measured, like `PushResult`: what a record actually did. */
export interface LedgerWriteResult {
  inserted: number;
  /** Nights re-evaluated: the record was replaced by a later reading of the same night. */
  updated: number;
  /** Heal events that were already held. A heal is never rewritten. */
  skipped: number;
}

export interface EventLedger {
  record(events: readonly LedgerEvent[]): Promise<LedgerWriteResult>;
  /** Newest first. The ledger is read to answer "what happened lately". */
  recent(query: LedgerQuery): Promise<LedgerEvent[]>;
}

/** `2026-08-19T02:14:00.000Z` -> `2026-08-19`. The unit a nightly schedule runs in. */
export function nightOf(iso: string): string {
  return iso.slice(0, 10);
}

export function nightEventId(collectorId: string, night: string): string {
  assertSafeId('collectorId', collectorId);
  return `night:${collectorId}:${night}`;
}

export function healEventId(collectorId: string, startedAt: string): string {
  assertSafeId('collectorId', collectorId);
  return `heal:${collectorId}:${startedAt}`;
}

export function classificationOf(verdicts: readonly Verdict[]): NightClassification {
  const fired = new Set(verdicts.filter((verdict) => verdict.fired).map(verdictClassOf));
  return CLASSIFICATION_PRECEDENCE.find((candidate) => fired.has(candidate)) ?? 'quiet';
}

export function buildNightEvent(input: {
  snapshot: Snapshot<unknown>;
  baseline: Baseline | null;
  verdicts: readonly Verdict[];
  recordedAt: string;
  /** What `npm run watch:once` returned, when the caller knows. */
  exitCode: number | null;
}): NightEvent {
  const { snapshot, baseline, verdicts, recordedAt, exitCode } = input;
  const night = nightOf(snapshot.capturedAt);

  return {
    _id: nightEventId(snapshot.collectorId, night),
    kind: 'night',
    night,
    recordedAt,
    collectorId: snapshot.collectorId,
    snapshotId: snapshot.snapshotId,
    capturedAt: snapshot.capturedAt,
    status: snapshot.status,
    rowCount: snapshot.rows.length,
    baseline:
      baseline === null
        ? null
        : {
            sampleSize: baseline.sampleIds.length,
            rowCountMean: baseline.rowCount.mean,
            computedAt: baseline.computedAt,
          },
    verdicts: [...verdicts],
    classification: classificationOf(verdicts),
    nightly: {
      exitCode,
      meaning: exitCode === null ? 'not recorded' : (WATCH_EXIT_MEANINGS[exitCode] ?? 'unknown code'),
    },
  };
}

export function buildHealEvent(input: {
  collectorIdBefore: string;
  collectorIdAfter: string;
  startedAt: string;
  recordedAt: string;
  trigger: string;
  /** The pre-spend classification, when the caller computed one. */
  classification?: string;
  prompt: string;
  gate: HealGate;
  outcome: HealOutcome;
  pageLoads: number | null;
  /** Defaults to `measured` for a number a caller bothered to pass, `unknown` for a null. */
  pageLoadsBasis?: PageLoadsBasis;
}): HealEvent {
  const night = nightOf(input.startedAt);

  return {
    _id: healEventId(input.collectorIdBefore, input.startedAt),
    kind: 'heal',
    night,
    recordedAt: input.recordedAt,
    collectorId: input.collectorIdBefore,
    startedAt: input.startedAt,
    collectorIdBefore: input.collectorIdBefore,
    collectorIdAfter: input.collectorIdAfter,
    collectorIdChanged: input.collectorIdBefore !== input.collectorIdAfter,
    trigger: input.trigger,
    // `exactOptionalPropertyTypes` is on: an absent classification and an undefined one are
    // different facts about which code path wrote the row.
    ...(input.classification === undefined ? {} : { classification: input.classification }),
    prompt: { text: input.prompt, length: input.prompt.length },
    gate: input.gate,
    outcome: input.outcome,
    pageLoads: input.pageLoads,
    pageLoadsBasis: input.pageLoadsBasis ?? (input.pageLoads === null ? 'unknown' : 'measured'),
  };
}

/** `12 page loads` or `<= 12 page loads (ceiling)`. An estimate never prints as a measurement. */
export function describePageLoads(event: HealEvent): string {
  if (event.pageLoads === null) return '';
  if (event.pageLoadsBasis === 'upper-bound') return ` · <= ${event.pageLoads} page loads (ceiling)`;
  return ` · ${event.pageLoads} page loads`;
}

/** One event as a line for a terminal. Newest-first lists of these are the whole `--events` view. */
export function describeEvent(event: LedgerEvent): string {
  if (event.kind === 'night') {
    const rows = `${event.rowCount} rows`;
    const fired = event.verdicts.filter((verdict) => verdict.fired).map((verdict) => verdict.watcher);
    return (
      `${event.night}  ${event.collectorId.padEnd(24)} ${event.classification.padEnd(17)} ` +
      `${rows.padEnd(9)} ${fired.length === 0 ? 'all watchers quiet' : `fired: ${fired.join(', ')}`}`
    );
  }

  return (
    `${event.night}  ${event.collectorId.padEnd(24)} heal ${event.outcome.padEnd(12)} ` +
    `gate ${event.gate.padEnd(9)} id ${event.collectorIdChanged ? 'CHANGED' : 'unchanged'}` +
    describePageLoads(event)
  );
}
