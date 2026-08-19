/**
 * The one seam through which a detector may reach the durable archive.
 *
 * `npm run watch:once` and `npm run heal` are default paths. They have to run on a clone with no
 * `.env`, no network and `npm install --omit=optional`, which is why nothing under `src/archive/`
 * may be imported at module load anywhere near them — the driver is an *optional* dependency, and a
 * static import would make every command depend on it. So the import lives inside this function,
 * behind the flag, and `theArchiveIsReachedOnlyDynamically` in `src/preflight/checks.ts` fails the
 * build if that ever stops being true.
 *
 * Two refusals and no third behaviour: either you get an archive-backed reader, or you get a
 * sentence telling you what to fix. There is deliberately **no fallback to disk** — a detector that
 * silently answered a question about ninety nights with seven would be the exact class of quiet
 * failure this whole project exists to catch.
 *
 * `openArchive` is injectable for the same reason `src/cli/archive.ts` injects it: the suite drives
 * this against `createMemoryArchive`, so it passes with the `mongodb` driver uninstalled and never
 * dials a cluster.
 */

import { loadEnvValue } from '../config/index.js';
import type { ProductRow } from '../core/types.js';
import type { RowValidator, SnapshotReader } from '../store/index.js';
// Type-only, and it has to stay that way: `verbatimModuleSyntax` erases these, so nothing here
// loads the archive until `openArchiveReader` is called.
import type {
  DurableArchive,
  EventLedger,
  HealEventInput,
  HealRecordAttempt,
} from '../archive/index.js';

/** The default database, matching `npm run archive`. The two must read the same collections. */
const DEFAULT_DB = 'priceguard';

/**
 * Why the flag is real, in one sentence, because it reads as a nicety and is not.
 *
 * `BASELINE_WINDOW` is 7 nights, Bright Data deletes batch results after 16 days and judging runs
 * into September — so by the time anyone reads the board, the nights that make "normal" mean
 * anything are nights only the archive still has.
 */
export const ARCHIVE_FLAG_WHY =
  'compute the baseline from the MongoDB archive instead of this disk. BASELINE_WINDOW is 7 ' +
  'nights, Bright Data deletes batch results after 16 days and judging runs into September, so ' +
  'the nights that define "normal" are ones the platform has already deleted. Needs MONGODB_URI, ' +
  'and refuses rather than falling back to disk.';

/**
 * The `--help` entry, laid out to whatever column the calling command's usage block uses.
 *
 * Both `watch:once` and `heal` take the flag and their usage blocks align descriptions differently,
 * so the text lives in one place and the formatting is the caller's.
 */
export function archiveFlagHelp(column: number, width = 88): string {
  const head = '--archive'.padEnd(column);
  const lines: string[] = [];
  let current = '';

  for (const word of ARCHIVE_FLAG_WHY.split(' ')) {
    if (current.length + word.length + 1 > width - column && current.length > 0) {
      lines.push(current);
      current = word;
    } else {
      current = current.length === 0 ? word : `${current} ${word}`;
    }
  }
  if (current.length > 0) lines.push(current);

  return lines.map((line, index) => `${index === 0 ? head : ' '.repeat(column)}${line}`).join('\n');
}

/**
 * There is no usable archive, and `--archive` was asked for anyway.
 *
 * One class for all three causes — no `MONGODB_URI`, no driver, no cluster — because the caller's
 * response to each is identical: print the sentence, exit on bad input, spend nothing. The
 * distinction that matters is in the message, and every message says what to type next.
 */
export class ArchiveNotUsableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArchiveNotUsableError';
  }
}

/** The refusal `--archive` prints with no `MONGODB_URI`, in the shape `npm run archive` uses. */
export function noArchiveConfigured(flag = '--archive'): string {
  return (
    `no MONGODB_URI in .env, so ${flag} has no archive to read. Drop ${flag} and the baseline is\n` +
    '  computed from the captures on this disk — the watchers, the board and the replay all work\n' +
    '  without an archive. `npm run archive -- --push` is what puts captures in one.'
  );
}

/**
 * The note a heal prints when there is nowhere to record it.
 *
 * Deliberately not phrased as a refusal: the heal is already done, and the operator asked for a
 * repair rather than for bookkeeping. It says what was lost and how to put it back by hand.
 */
export function noLedgerConfigured(): string {
  return (
    'no MONGODB_URI in .env, so there is no heal ledger to write to. Nothing above is affected.\n' +
    '  `npm run archive -- --record-heal` records this attempt by hand once an archive exists.'
  );
}

/** An archive, as the detector uses it: three read methods, a ledger, and a socket to close. */
export interface ArchiveHandle<TRow = ProductRow> {
  /** The same three-method surface `SnapshotStore` offers, over history the platform deleted. */
  reader: SnapshotReader<TRow>;
  /** Where a heal writes what it did. See `src/archive/ledger.ts`. */
  ledger: EventLedger;
  close(): Promise<void>;
}

export interface OpenArchiveOptions<TRow> {
  /** Repository root, for reading `.env`. */
  root: string;
  /** Which flag asked for the archive, named in the refusal. */
  flag?: string;
  /** Replaces the "no MONGODB_URI" sentence, for callers that are not answering a flag. */
  absentMessage?: string;
  /** Injected so the suite never needs a `.env`. */
  env?: (key: string) => string | null;
  /** How a row of a pulled capture is checked. `--schema` passes the opaque validator. */
  parseRow?: RowValidator<TRow>;
  /** Injected so the suite never needs a cluster or the driver. */
  openArchive?: (
    uri: string,
    dbName: string,
    options: { parseRow?: RowValidator<TRow> },
  ) => Promise<DurableArchive<TRow>>;
}

/**
 * Opens the archive, or refuses with a sentence.
 *
 * The dynamic `import()` below is the whole point of this module: it is the only place a detector
 * touches `src/archive/`, and it runs only once a caller has decided the flag was passed.
 */
export async function openArchiveReader<TRow = ProductRow>(
  options: OpenArchiveOptions<TRow>,
): Promise<ArchiveHandle<TRow>> {
  const flag = options.flag ?? '--archive';
  const env = options.env ?? ((key: string): string | null => loadEnvValue(key, options.root));

  const uri = env('MONGODB_URI');
  if (uri === null || uri === '') {
    throw new ArchiveNotUsableError(options.absentMessage ?? noArchiveConfigured(flag));
  }

  const { archiveReader, ArchiveUnavailableError, openMongoArchive } = await import('../archive/index.js');
  const open = options.openArchive ?? (openMongoArchive as OpenArchiveOptions<TRow>['openArchive']);
  if (open === undefined) throw new ArchiveNotUsableError(`${flag}: no way to open an archive.`);

  let archive: DurableArchive<TRow>;
  try {
    archive = await open(uri, env('MONGODB_DB') ?? DEFAULT_DB, {
      ...(options.parseRow === undefined ? {} : { parseRow: options.parseRow }),
    });
  } catch (error) {
    // A missing driver and an unreachable cluster both arrive here already phrased as a sentence
    // with a next step. Re-thrown as one class so the caller has one branch, with the pointer back
    // to the disk baseline appended — the thing the operator actually wants to know.
    if (error instanceof ArchiveUnavailableError) {
      throw new ArchiveNotUsableError(
        `${error.message}\n  Drop ${flag} to compute the baseline from the captures on this disk.`,
      );
    }
    throw error;
  }

  return {
    reader: archiveReader(archive),
    ledger: archive.ledger,
    close: () => archive.close(),
  };
}

/* --------------------------------------------------------------- the heal ledger -- */

/**
 * An archive when one is configured, and a printable reason when not.
 *
 * Used by `npm run heal` on the path where recording is *not* what the operator asked for: they
 * asked for a heal, and the ledger row is a consequence. So this never throws — an absent
 * `MONGODB_URI`, a missing driver and an unreachable cluster all come back as a sentence, and the
 * heal's own exit code stays a statement about the heal.
 */
export async function openArchiveIfConfigured<TRow = ProductRow>(
  options: OpenArchiveOptions<TRow>,
): Promise<ArchiveHandle<TRow> | { unavailable: string }> {
  try {
    return await openArchiveReader<TRow>(options);
  } catch (error) {
    if (error instanceof ArchiveNotUsableError) return { unavailable: error.message };
    throw error;
  }
}

/**
 * One finished heal loop, into the ledger.
 *
 * The dynamic import is the same rule as above and the same reason: `npm run heal` is a default
 * path. It may not carry `src/archive/` at module load, so the translation from a `HealLoopResult`
 * to a `HealEvent` — which is code that has to know both vocabularies — lives in
 * `src/archive/heal-record.ts` and is reached from here, once, after the loop is over.
 */
export async function recordHealResult(
  handle: Pick<ArchiveHandle<unknown>, 'ledger'>,
  input: HealEventInput,
): Promise<HealRecordAttempt> {
  const { healEventForResult, recordHealAttempt } = await import('../archive/index.js');
  return recordHealAttempt(handle.ledger, healEventForResult(input));
}

/**
 * The heal that changed the collector id, into the ledger, before the failure propagates.
 *
 * `CollectorIdChangedError` is fatal by design, so there is no loop result to translate — and it is
 * the one event that could ever falsify the hackathon's claim. A `true` in `collectorIdChanged` has
 * to be writable or the column of `false`s underneath it means nothing.
 */
export async function recordHealIdChange(
  handle: Pick<ArchiveHandle<unknown>, 'ledger'>,
  input: {
    collectorIdBefore: string;
    observed: string;
    startedAt: string;
    recordedAt: string;
    trigger: string;
    prompt: string;
    pageLoads: number | null;
  },
): Promise<HealRecordAttempt> {
  const { healEventForIdChange, recordHealAttempt } = await import('../archive/index.js');
  return recordHealAttempt(handle.ledger, healEventForIdChange(input));
}
