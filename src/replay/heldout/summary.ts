/**
 * The held-out result as **data** — one value that both `npm run heldout` and the website render.
 *
 * This file exists so that two surfaces cannot disagree about a number. `report.ts` used to
 * compute the score and format it in the same pass, which meant anything else wanting the same
 * figures — a build-time page, a test, a card on the site — had to recompute them and could drift.
 * Here the computation happens once and returns a plain structure; the terminal output is a pure
 * formatter over it, and so is every other reader.
 *
 * Nothing in here prints, reads the clock, or decides anything a human would call a judgement:
 * the labels come off `markers.ts` counting Croma's own archived bytes, and `loadHeldOutCorpus`
 * re-derives every one of them on read.
 */

import { BASELINE_WINDOW } from '../../store/baseline.js';
import {
  DEFAULT_MIN_STRUCTURAL_DISTANCE,
  selectFixtureSet,
  structuralDistance,
} from '../../store/fixtures.js';
import { createDriftWatcher, statusWatcher } from '../../watch/index.js';
import { loadHeldOutCorpus } from './load.js';
import type { HeldOutCorpus } from './load.js';
import type { BucketClassification, BucketTemplate } from './markers.js';
import { HELDOUT_COLLECTOR_ID, ROWS_PER_BUCKET } from './plan.js';
import { scoreChronology } from './score.js';
import type { BaselinePolicy, ChronologyReport } from './score.js';
import type { WatcherScore } from '../types.js';

/** The two watcher names this corpus is scored with, so no caller spells them by hand. */
export const HELDOUT_DRIFT_WATCHER = 'row-drift';
export const HELDOUT_STATUS_WATCHER = 'status-polling';

/** Same false-alarm ceiling the mutation harness gates on. */
export const HELDOUT_MAX_FALSE_ALARM_RATE = 0.1;

/** One scored month, with the counts its label was derived from. */
export interface HeldOutBucketRow {
  snapshotId: string;
  /** `202201`. */
  month: string;
  capturedAt: string;
  /** Real Wayback timestamps the bucket spans — 14 digits, as archived. */
  firstCapture: string;
  lastCapture: string;
  pages: number;
  /** Pages carrying the old template's price anchor. */
  pagesWithPriceIP: number;
  /** Pages carrying a JSON-LD `Product` block. */
  pagesWithLdJsonProduct: number;
  classification: BucketClassification;
  template: BucketTemplate;
  /** Derived from `template` by `expectBreak`, never read off the file. */
  expectBreak: boolean;
  /** The same fact as `expectBreak`, in the word the tables print. */
  label: 'BREAK' | 'ordinary';
}

/** One month sampled only to locate the boundary. Never scored. */
export interface HeldOutCensusRow {
  month: string;
  pages: number;
  pagesWithPriceIP: number;
  pagesWithLdJsonProduct: number;
  template: BucketTemplate;
}

/** One capture in the chronological walk, flattened for rendering. */
export interface HeldOutWalkStep {
  snapshotId: string;
  capturedAt: string;
  rowCount: number;
  label: 'BREAK' | 'ordinary';
  expectBreak: boolean;
  /** How many captures were in this step's baseline. */
  baselineSamples: number;
  /** False when the step was skipped for want of history. */
  scored: boolean;
  /** Watcher name -> did it fire. */
  fired: Record<string, boolean>;
  /** The first reason any watcher gave, or `null` when none fired. */
  reason: string | null;
}

/** One baseline policy's whole result. */
export interface HeldOutPolicyResult {
  policy: BaselinePolicy;
  window: number;
  /** Prior captures a step needs before its verdict counts. */
  minHistory: number;
  scoredSteps: number;
  coldStartSteps: number;
  /** Both halves, always together — a `WatcherScore` cannot be half built. */
  watchers: WatcherScore[];
  /** Watcher name -> first post-migration capture it fired on, or `null`. */
  firstDetection: Record<string, string | null>;
  steps: HeldOutWalkStep[];
  /** Captures skipped for cold start, oldest first. */
  coldStartSnapshotIds: string[];
}

/** One caveat, as data. Every number off this corpus has to be quoted with all of them. */
export interface HeldOutCaveat {
  /** `a`..`f`. Stable, so a renderer can reorder without renaming. */
  id: string;
  /** Four words, for a heading or a bullet label. */
  label: string;
  text: string;
}

/** Did the fixture-selection rule find the migration without being told where it was? */
export interface HeldOutFixtureCheck {
  threshold: number;
  /** Consecutive pairs whose structural distance reached the threshold. */
  pairs: Array<{ before: string; after: string; distance: number; isBoundary: boolean }>;
  selectedSnapshotIds: string[];
  seriesLength: number;
  /** True when a selected pair is exactly the pre -> post migration step. */
  foundBoundary: boolean;
}

/**
 * The build gate's verdict, as data rather than as an exit code.
 *
 * `incomplete` is deliberately not `fail`: a corpus with no post-migration bucket contains no
 * break to catch, and printing FAIL there would read as "the detector missed a real break",
 * which is a claim nothing in the run supports either way.
 */
export interface HeldOutGate {
  status: 'pass' | 'fail' | 'incomplete';
  failures: string[];
  maxFalseAlarmRate: number;
}

export interface HeldOutReport {
  collectorId: string;
  /** When the corpus was extracted, from `markers.json`. ISO 8601. */
  generatedAt: string;
  rowsPerBucket: number;
  snapshotCount: number;
  preMigrationBuckets: number;
  postMigrationBuckets: number;
  /** True once at least one bucket is on the post-migration template. */
  boundaryCrossed: boolean;
  /** Pages carrying both marker families. The corpus claim is that this is 0. */
  bothTemplatePages: number;
  buckets: HeldOutBucketRow[];
  census: HeldOutCensusRow[];
  /** Keyed by policy, so a caller cannot pick one up without knowing which it is. */
  policies: Record<BaselinePolicy, HeldOutPolicyResult>;
  caveats: HeldOutCaveat[];
  fixtureRule: HeldOutFixtureCheck;
  gate: HeldOutGate;
}

/** Convenience: one watcher's score under one policy, or `undefined`. */
export function heldOutScore(
  report: HeldOutReport,
  policy: BaselinePolicy,
  watcher: string,
): WatcherScore | undefined {
  return report.policies[policy].watchers.find((score) => score.watcher === watcher);
}

/**
 * The whole result, from an already-loaded corpus. Pure: no I/O, no clock.
 *
 * Exported separately from `heldOutReport` so a test can hand it a corpus it built in memory.
 */
export function summariseHeldOut(corpus: HeldOutCorpus): HeldOutReport {
  const buckets = corpus.buckets.map(toBucketRow);
  const post = buckets.filter((bucket) => bucket.expectBreak).length;
  const pre = buckets.length - post;

  const policies = {
    rolling: runPolicy(corpus, 'rolling'),
    quarantine: runPolicy(corpus, 'quarantine'),
  } satisfies Record<BaselinePolicy, HeldOutPolicyResult>;

  const fixtureRule = checkFixtureRule(corpus);

  return {
    collectorId: corpus.collectorId,
    generatedAt: corpus.generatedAt,
    rowsPerBucket: ROWS_PER_BUCKET,
    snapshotCount: corpus.snapshots.length,
    preMigrationBuckets: pre,
    postMigrationBuckets: post,
    boundaryCrossed: post > 0,
    bothTemplatePages: [...corpus.buckets, ...corpus.census].reduce(
      (total, bucket) => total + bucket.classification.bothPages,
      0,
    ),
    buckets,
    census: corpus.census.map((month) => ({
      month: month.month,
      pages: month.pages.length,
      pagesWithPriceIP: month.pages.filter((page) => page.priceIP > 0).length,
      pagesWithLdJsonProduct: month.pages.filter((page) => page.ldJsonProduct > 0).length,
      template: month.classification.template,
    })),
    policies,
    caveats: caveatsFor(pre, post),
    fixtureRule,
    gate: gateFor(policies.rolling),
  };
}

/** Loads `fixtures/heldout` and summarises it. The website and the CLI both call this. */
export async function heldOutReport(repoRoot: string = process.cwd()): Promise<HeldOutReport> {
  return summariseHeldOut(await loadHeldOutCorpus(repoRoot));
}

function toBucketRow(bucket: HeldOutCorpus['buckets'][number]): HeldOutBucketRow {
  return {
    snapshotId: bucket.snapshotId,
    month: bucket.month,
    capturedAt: bucket.capturedAt,
    firstCapture: bucket.firstCapture,
    lastCapture: bucket.lastCapture,
    pages: bucket.pages.length,
    pagesWithPriceIP: bucket.pages.filter((page) => page.priceIP > 0).length,
    pagesWithLdJsonProduct: bucket.pages.filter((page) => page.ldJsonProduct > 0).length,
    classification: bucket.classification,
    template: bucket.classification.template,
    expectBreak: bucket.expectBreak,
    label: bucket.expectBreak ? 'BREAK' : 'ordinary',
  };
}

function runPolicy(corpus: HeldOutCorpus, policy: BaselinePolicy): HeldOutPolicyResult {
  const report = scoreChronology({
    snapshots: corpus.snapshots,
    labels: corpus.labels,
    watchers: [statusWatcher, createDriftWatcher()],
    window: BASELINE_WINDOW,
    policy,
  });
  return flatten(report);
}

function flatten(report: ChronologyReport): HeldOutPolicyResult {
  const steps: HeldOutWalkStep[] = report.steps.map((step) => ({
    snapshotId: step.snapshotId,
    capturedAt: step.capturedAt,
    rowCount: step.rowCount,
    label: step.expectBreak ? 'BREAK' : 'ordinary',
    expectBreak: step.expectBreak,
    baselineSamples: step.baselineSampleIds.length,
    scored: step.scored,
    fired: Object.fromEntries(step.verdicts.map((verdict) => [verdict.watcher, verdict.fired])),
    reason: step.verdicts.find((verdict) => verdict.fired)?.reasons[0] ?? null,
  }));

  return {
    policy: report.policy,
    window: report.window,
    minHistory: report.minHistory,
    scoredSteps: report.scoredSteps,
    coldStartSteps: report.coldStartSteps,
    watchers: report.watchers,
    firstDetection: report.firstDetection,
    steps,
    coldStartSnapshotIds: steps.filter((step) => !step.scored).map((step) => step.snapshotId),
  };
}

function checkFixtureRule(corpus: HeldOutCorpus): HeldOutFixtureCheck {
  const selected = selectFixtureSet(corpus.snapshots);
  const selectedIds = new Set(selected.map((snapshot) => snapshot.snapshotId));
  const series = corpus.snapshots;

  const pairs: HeldOutFixtureCheck['pairs'] = [];
  let foundBoundary = false;
  for (let i = 1; i < series.length; i += 1) {
    const before = series[i - 1];
    const after = series[i];
    if (before === undefined || after === undefined) continue;
    const distance = structuralDistance(before, after);
    if (distance < DEFAULT_MIN_STRUCTURAL_DISTANCE) continue;
    const isBoundary =
      corpus.labels.get(before.snapshotId) === false &&
      corpus.labels.get(after.snapshotId) === true;
    if (isBoundary && selectedIds.has(before.snapshotId) && selectedIds.has(after.snapshotId)) {
      foundBoundary = true;
    }
    pairs.push({ before: before.snapshotId, after: after.snapshotId, distance, isBoundary });
  }

  return {
    threshold: DEFAULT_MIN_STRUCTURAL_DISTANCE,
    pairs,
    selectedSnapshotIds: [...selectedIds],
    seriesLength: series.length,
    foundBoundary,
  };
}

/**
 * Every caveat the number has to carry, as data.
 *
 * They are data rather than one paragraph of prose because two surfaces render them now, and a
 * caveat that exists in the terminal but not on the page is worse than no caveat at all. The
 * count in (e) is computed, so it cannot go stale as the corpus grows.
 */
function caveatsFor(pre: number, post: number): HeldOutCaveat[] {
  return [
    {
      id: 'a',
      label: 'Small denominators',
      text:
        `${post} post-migration and ${pre} pre-migration captures. Every rate off this corpus is ` +
        'a count out of a handful, and one bucket either way moves it visibly.',
    },
    {
      id: 'b',
      label: 'One retailer, one event',
      text:
        'Croma only, and one migration. Nothing here says anything about Reliance Digital, Vijay ' +
        'Sales, or retailers in general.',
    },
    {
      id: 'c',
      label: 'Null-rate signal only',
      text:
        `Row count is fixed at ${ROWS_PER_BUCKET} by construction, because bucketing irregular ` +
        "Wayback captures by month would make it a measurement of the Internet Archive's crawl " +
        'schedule rather than of the site. Both row-count rules are structurally unable to fire, ' +
        'so only the null-rate / field-presence signal is measured here.',
    },
    {
      id: 'd',
      label: 'The easiest break shape',
      text:
        `The migration nulls all five extracted fields on ${ROWS_PER_BUCKET}/${ROWS_PER_BUCKET} ` +
        'rows: maximal magnitude, not a graded one. A selector that half-broke would be a harder ' +
        'test and this corpus does not contain one.',
    },
    {
      id: 'e',
      label: 'Months, not nights',
      text:
        'Croma took years to cross this boundary and the buckets straddling it are months apart, ' +
        'not consecutive nights. A 2018–2021 gap sits in the middle that neither CDX inventory ' +
        'covers, so the exact migration night is unidentifiable from the archive.',
    },
    {
      id: 'f',
      label: 'We wrote the extractor',
      text:
        'The pages and the layout change are what nobody here authored — that is the part that ' +
        'matters — but the five selectors are ours, read off archived 2016/2017 markup. A ' +
        'different 2016 author might have anchored on different nodes. The raw HTML is not ' +
        'committed either, so re-deriving the marker counts from bytes means refetching the ' +
        'pages from the Internet Archive; the committed sha256 manifest is what lets a verifier ' +
        'check they got the same bytes.',
    },
    {
      id: 'g',
      label: 'Two watchers are unscored',
      text:
        'Only the two a break of this shape can be judged by are scored: the drift watcher and the ' +
        'status poller. The value-plausibility watcher needs several retailers pricing one SKU and ' +
        'this is one retailer; the freshness watcher needs consecutive captures of the same rows ' +
        'and each bucket is a different sample of PDPs. Neither is scored here at all.',
    },
  ];
}

function gateFor(rolling: HeldOutPolicyResult): HeldOutGate {
  const drift = rolling.watchers.find((score) => score.watcher === HELDOUT_DRIFT_WATCHER);
  const status = rolling.watchers.find((score) => score.watcher === HELDOUT_STATUS_WATCHER);
  const failures: string[] = [];

  if (drift === undefined || status === undefined) {
    return {
      status: 'fail',
      failures: ['expected both watchers in the held-out report'],
      maxFalseAlarmRate: HELDOUT_MAX_FALSE_ALARM_RATE,
    };
  }
  if (drift.totalBreaks === 0) {
    return { status: 'incomplete', failures: [], maxFalseAlarmRate: HELDOUT_MAX_FALSE_ALARM_RATE };
  }
  if (drift.caught <= status.caught) {
    failures.push(
      `${HELDOUT_DRIFT_WATCHER} caught ${drift.caught}, ${HELDOUT_STATUS_WATCHER} caught ${status.caught}`,
    );
  }
  if (drift.falseAlarmRate > HELDOUT_MAX_FALSE_ALARM_RATE) {
    failures.push(
      `${HELDOUT_DRIFT_WATCHER} false-alarm rate ${Math.round(drift.falseAlarmRate * 100)}% exceeds ` +
        `the ${Math.round(HELDOUT_MAX_FALSE_ALARM_RATE * 100)}% ceiling on pre-migration captures`,
    );
  }

  return {
    status: failures.length === 0 ? 'pass' : 'fail',
    failures,
    maxFalseAlarmRate: HELDOUT_MAX_FALSE_ALARM_RATE,
  };
}

/** Re-exported so a caller can assert the corpus it loaded is the one this module scores. */
export { HELDOUT_COLLECTOR_ID };
