/**
 * Reading the committed held-out corpus back, and re-deriving its labels every time.
 *
 * The point of the re-derivation is narrow and worth spelling out: `markers.json` carries an
 * `expectBreak` field per bucket, but nothing trusts it. The label is recomputed from the raw
 * per-page marker counts through the same `classifyBucket` / `expectBreak` the build used, and
 * the stored copy is then *asserted* against it. Hand-editing a label in the JSON — the exact
 * move the whole corpus exists to rule out — fails loudly instead of quietly changing a number.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { Snapshot } from '../../core/types.js';
import { SnapshotStore } from '../../store/snapshot-store.js';
import { classifyBucket, expectBreak } from './markers.js';
import type { BucketClassification, PageMarkers } from './markers.js';
import { HELDOUT_COLLECTOR_ID, HELDOUT_ROOT } from './plan.js';

export interface HeldOutBucket {
  snapshotId: string;
  month: string;
  capturedAt: string;
  firstCapture: string;
  lastCapture: string;
  /** Recomputed from `pages`, never read from the file. */
  classification: BucketClassification;
  /** Recomputed from `classification`. */
  expectBreak: boolean;
  pages: PageMarkers[];
}

export interface HeldOutCorpus {
  collectorId: string;
  generatedAt: string;
  snapshots: Snapshot[];
  buckets: HeldOutBucket[];
  /** `snapshotId` -> `expectBreak`, ready for `scoreChronology`. */
  labels: Map<string, boolean>;
  /** The pre-microdata months, kept as evidence for where the old era starts. */
  census: Array<{ month: string; classification: BucketClassification; pages: PageMarkers[] }>;
}

/** Loads the corpus from `fixtures/heldout`, relative to `repoRoot`. */
export async function loadHeldOutCorpus(repoRoot = process.cwd()): Promise<HeldOutCorpus> {
  const raw = JSON.parse(
    await readFile(path.join(repoRoot, HELDOUT_ROOT, 'markers.json'), 'utf8'),
  ) as {
    collectorId: string;
    generatedAt: string;
    scored: Array<Omit<HeldOutBucket, 'classification' | 'expectBreak'> & {
      classification: BucketClassification;
      expectBreak: boolean;
    }>;
    census: Array<{ month: string; pages: PageMarkers[] }>;
  };

  const buckets: HeldOutBucket[] = raw.scored.map((bucket) => {
    const classification = classifyBucket(bucket.pages);
    const derived = expectBreak(classification.template);

    if (derived !== bucket.expectBreak || classification.template !== bucket.classification.template) {
      throw new Error(
        `heldout: ${bucket.snapshotId} carries expectBreak=${String(bucket.expectBreak)} / ` +
          `${bucket.classification.template}, but its marker counts derive ` +
          `expectBreak=${String(derived)} / ${classification.template}. The label is not editable.`,
      );
    }
    if (classification.template === 'mixed') {
      throw new Error(`heldout: ${bucket.snapshotId} is template-mixed and must not be scored.`);
    }

    return {
      snapshotId: bucket.snapshotId,
      month: bucket.month,
      capturedAt: bucket.capturedAt,
      firstCapture: bucket.firstCapture,
      lastCapture: bucket.lastCapture,
      classification,
      expectBreak: derived,
      pages: bucket.pages,
    };
  });

  const store = new SnapshotStore(path.join(repoRoot, HELDOUT_ROOT));
  const snapshots = await store.list(HELDOUT_COLLECTOR_ID);

  const labels = new Map(buckets.map((bucket) => [bucket.snapshotId, bucket.expectBreak]));
  for (const snapshot of snapshots) {
    if (!labels.has(snapshot.snapshotId)) {
      throw new Error(
        `heldout: ${snapshot.snapshotId} is on disk with no marker counts behind it. Every ` +
          'capture in this corpus must be labellable from the archived bytes.',
      );
    }
    if (snapshot.provenance !== undefined) {
      throw new Error(
        `heldout: ${snapshot.snapshotId} carries provenance. These are real archived pages; ` +
          'provenance marks a capture we manufactured and would bar it from every baseline.',
      );
    }
  }

  return {
    collectorId: raw.collectorId,
    generatedAt: raw.generatedAt,
    snapshots,
    buckets,
    labels,
    // Re-derived here too, for the same reason as the scored buckets: the census is the evidence
    // for where the old era starts, so its classification must come out of the counts on read.
    census: raw.census.map((month) => ({
      month: month.month,
      classification: classifyBucket(month.pages),
      pages: month.pages,
    })),
  };
}
