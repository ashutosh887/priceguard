/**
 * The local snapshot store.
 *
 * Bright Data deletes batch results after 16 days and real-time results after 7, while
 * judging runs into September — so every capture is written here the moment we have it, and
 * the rolling baseline is computed from our own files rather than their history API.
 */

import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { ProductRow, Snapshot } from '../core/types.js';
import { sortedByCapturedAt } from './chronology.js';
import { SnapshotStoreError } from './errors.js';
import type { RowValidator } from './validate.js';
import { parseSnapshotFile, validateProductRow } from './validate.js';

/**
 * Ids become path segments, so they are restricted to characters that cannot escape the
 * store root or confuse a shell.
 */
const SAFE_ID = /^[A-Za-z0-9._-]+$/;

/**
 * Snapshots as JSON files: `<rootDir>/<collectorId>/<capturedAt>-<snapshotId>.json`.
 *
 * Generic in the row type, with the price board's row as the default, so that the one caller who
 * needs it — a CLI handed a schema file for somebody else's collector — can read the same layout
 * with the rows left opaque. Every other caller writes `new SnapshotStore(dir)` and gets the full
 * `ProductRow` check exactly as before.
 */
export class SnapshotStore<TRow = ProductRow> {
  readonly rootDir: string;
  /** How one row is checked on the way in. See `RowValidator`. */
  private readonly parseRow: RowValidator<TRow>;

  constructor(
    rootDir: string,
    // Same cast as `computeBaseline`'s default schema: where the argument is omitted, `TRow` is
    // `ProductRow`, and a caller who supplies one supplies a matching validator with it.
    parseRow: RowValidator<TRow> = validateProductRow as RowValidator<TRow>,
  ) {
    this.rootDir = rootDir;
    this.parseRow = parseRow;
  }

  /**
   * Writes a snapshot and returns its path.
   *
   * Atomic: the JSON goes to a temp file and is then renamed into place, so a reader
   * (or a crash) can never observe a half-written snapshot. Idempotent per `snapshotId` —
   * re-saving overwrites, and any stale file left by an earlier `capturedAt` is removed, so
   * the invariant `one file per snapshotId` that `load` relies on always holds.
   */
  async save(snapshot: Snapshot<TRow>): Promise<string> {
    const dir = this.collectorDir(snapshot.collectorId);
    assertSafeId('snapshotId', snapshot.snapshotId);

    await mkdir(dir, { recursive: true });

    const filePath = path.join(dir, fileNameFor(snapshot));
    const tempPath = `${filePath}.${randomUUID()}.tmp`;

    await writeFile(tempPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
    await rename(tempPath, filePath);
    await this.removeStaleFilesFor(dir, snapshot.snapshotId, filePath);

    return filePath;
  }

  /**
   * Reads one snapshot, or `null` when the collector has no such snapshot.
   *
   * "Absent" and "corrupt" are deliberately different outcomes: absent returns `null`,
   * corrupt throws `MalformedSnapshotError`.
   */
  async load(collectorId: string, snapshotId: string): Promise<Snapshot<TRow> | null> {
    const dir = this.collectorDir(collectorId);
    assertSafeId('snapshotId', snapshotId);

    const fileName = (await this.snapshotFileNames(dir)).find((name) =>
      name.endsWith(`-${snapshotId}.json`),
    );
    if (fileName === undefined) return null;

    return this.read(path.join(dir, fileName));
  }

  /** Every snapshot for a collector, oldest first. Unknown collector yields `[]`. */
  async list(collectorId: string): Promise<Snapshot<TRow>[]> {
    const dir = this.collectorDir(collectorId);
    const fileNames = await this.snapshotFileNames(dir);
    const snapshots = await Promise.all(
      fileNames.map((name) => this.read(path.join(dir, name))),
    );
    return sortedByCapturedAt(snapshots);
  }

  /**
   * The `n` most recent snapshots, still oldest first.
   *
   * This is the baseline window feed: `recent(collectorId, BASELINE_WINDOW)`.
   */
  async recent(collectorId: string, n: number): Promise<Snapshot<TRow>[]> {
    if (n <= 0) return [];
    const snapshots = await this.list(collectorId);
    return snapshots.slice(Math.max(0, snapshots.length - n));
  }

  private collectorDir(collectorId: string): string {
    assertSafeId('collectorId', collectorId);
    return path.join(this.rootDir, collectorId);
  }

  private async read(filePath: string): Promise<Snapshot<TRow>> {
    return parseSnapshotFile(filePath, await readFile(filePath, 'utf8'), this.parseRow);
  }

  /** Snapshot files only — temp files from an interrupted `save` end in `.tmp` and are skipped. */
  private async snapshotFileNames(dir: string): Promise<string[]> {
    try {
      const names = await readdir(dir);
      return names.filter((name) => name.endsWith('.json') && !name.startsWith('.'));
    } catch (error) {
      if (isNotFound(error)) return [];
      throw error;
    }
  }

  private async removeStaleFilesFor(dir: string, snapshotId: string, keep: string): Promise<void> {
    const stale = (await this.snapshotFileNames(dir))
      .map((name) => path.join(dir, name))
      .filter((candidate) => candidate !== keep && candidate.endsWith(`-${snapshotId}.json`));

    await Promise.all(stale.map((candidate) => unlink(candidate)));
  }
}

/**
 * `<capturedAt>-<snapshotId>.json`, with the timestamp's colons swapped for hyphens.
 *
 * ISO 8601 in fixed-width UTC form sorts lexicographically in capture order, which is what
 * makes a plain `ls` of a collector directory a chronological log. The colons only come out
 * because they are illegal in filenames on Windows; the field widths, and so the ordering,
 * are untouched.
 */
function fileNameFor(snapshot: Snapshot<unknown>): string {
  return `${snapshot.capturedAt.replaceAll(':', '-')}-${snapshot.snapshotId}.json`;
}

function assertSafeId(kind: string, value: string): void {
  if (!SAFE_ID.test(value) || value === '.' || value === '..') {
    throw new SnapshotStoreError(
      `Unsafe ${kind} ${JSON.stringify(value)}: it becomes a path segment, so only letters, digits, '.', '_' and '-' are allowed.`,
    );
  }
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}
