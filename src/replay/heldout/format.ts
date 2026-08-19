/**
 * The held-out result as terminal text — a **pure formatter** over `heldOutReport()`.
 *
 * Separated from the CLI in `report.ts` for the same reason `src/replay/format.ts` is separated
 * from `src/cli/replay.ts`: the formatting is worth testing, and importing a module that runs
 * `main()` on load is not a thing a test or a website build should have to do. Nothing here
 * computes a score or decides a verdict — including the exit code, which reads `report.gate`.
 *
 * The caveats are printed in the same block as the numbers, not in a footnote, because the honest
 * reading of this corpus is narrower than the headline invites.
 */

import type { WatcherScore } from '../types.js';
import type { HeldOutPolicyResult, HeldOutReport } from './summary.js';
import { HELDOUT_DRIFT_WATCHER, HELDOUT_STATUS_WATCHER } from './summary.js';

const DRIFT = HELDOUT_DRIFT_WATCHER;
const STATUS = HELDOUT_STATUS_WATCHER;

const RULE = '-'.repeat(94);

function pct(rate: number): string {
  return `${Math.round(rate * 100)}%`;
}

/** The marker census: where the template boundary is, in counts rather than in prose. */
function boundaryTable(report: HeldOutReport): string[] {
  const lines = [
    '  WHERE THE BOUNDARY IS — counted out of the archived HTML, not decided by anyone here',
    '',
    `  ${'bucket'.padEnd(16)}${'pages'.padStart(6)}${'#priceIP'.padStart(10)}${'ld+json Product'.padStart(17)}` +
      `  ${'template'.padEnd(15)}${'label'.padEnd(10)}captures spanned`,
    `  ${RULE}`,
  ];

  for (const month of report.census) {
    lines.push(
      `  ${`(census) ${month.month}`.padEnd(16)}${String(month.pages).padStart(6)}` +
        `${String(month.pagesWithPriceIP).padStart(10)}${String(month.pagesWithLdJsonProduct).padStart(17)}` +
        `  ${month.template.padEnd(15)}${'not scored'.padEnd(10)}`,
    );
  }

  for (const bucket of report.buckets) {
    lines.push(
      `  ${bucket.snapshotId.padEnd(16)}${String(bucket.pages).padStart(6)}` +
        `${String(bucket.pagesWithPriceIP).padStart(10)}${String(bucket.pagesWithLdJsonProduct).padStart(17)}` +
        `  ${bucket.template.padEnd(15)}${bucket.label.padEnd(10)}` +
        `${bucket.firstCapture.slice(0, 8)}..${bucket.lastCapture.slice(0, 8)}`,
    );
  }

  lines.push(`  ${RULE}`);
  lines.push(
    '  The two marker families are mutually exclusive on every page in the corpus: ' +
      `${report.bothTemplatePages} pages carry both.`,
  );
  lines.push(
    `  Each page's sha256 is committed beside its counts, so a refetch can prove the counts came ` +
      'from those bytes.',
  );
  return lines;
}

function walkTable(policy: HeldOutPolicyResult): string[] {
  const lines = [
    `  THE WALK — policy "${policy.policy}", window ${policy.window}, ` +
      `${policy.minHistory} prior captures needed before a step counts`,
    '',
    `  ${'capture'.padEnd(16)}${'label'.padEnd(10)}${STATUS.padEnd(16)}${DRIFT.padEnd(12)}${'baseline'.padEnd(10)}why`,
    `  ${RULE}`,
  ];

  for (const step of policy.steps) {
    const cell = (watcher: string): string => {
      const fired = step.fired[watcher];
      if (fired === undefined) return '-';
      return fired ? 'FIRED' : 'quiet';
    };
    lines.push(
      `  ${step.snapshotId.padEnd(16)}${step.label.padEnd(10)}` +
        `${cell(STATUS).padEnd(16)}${cell(DRIFT).padEnd(12)}${String(step.baselineSamples).padEnd(10)}` +
        `${step.scored ? step.reason ?? '' : 'cold start — not scored'}`,
    );
  }
  return lines;
}

function scoreBlock(policy: HeldOutPolicyResult): string[] {
  const lines = [
    `  SCORE — policy "${policy.policy}", ${policy.scoredSteps} scored captures ` +
      `(${policy.coldStartSteps} skipped for want of history: ${policy.coldStartSnapshotIds.join(', ') || 'none'})`,
    '',
    `  ${'watcher'.padEnd(18)}${'breaks caught'.padStart(15)}${'false alarms'.padStart(15)}${'  first detection'}`,
    `  ${RULE}`,
  ];
  for (const score of policy.watchers) {
    lines.push(
      `  ${score.watcher.padEnd(18)}` +
        `${`${score.caught}/${score.totalBreaks}`.padStart(9)}${` (${pct(score.catchRate)})`.padStart(6)}` +
        `${`${score.falseAlarms}/${score.totalOrdinary}`.padStart(9)}${` (${pct(score.falseAlarmRate)})`.padStart(6)}` +
        `  ${policy.firstDetection[score.watcher] ?? 'never'}`,
    );
  }
  return lines;
}

/**
 * Does the committed fixture-selection rule find the migration on its own?
 *
 * `selectFixtureSet` was written for the live board and has never seen this corpus. If its
 * structural-distance rule picks the boundary pair out of the series without being told where the
 * break is, then the answer to "you chose your own fixtures" is a rule in the repo rather than a
 * promise.
 */
function fixtureBlock(report: HeldOutReport): string[] {
  const check = report.fixtureRule;
  const lines = [
    `  DOES THE COMMITTED FIXTURE RULE FIND IT? — selectFixtureSet, threshold ${check.threshold}, unprompted`,
    '',
  ];
  for (const pair of check.pairs) {
    lines.push(
      `  ${pair.before} -> ${pair.after}   structural distance ${pair.distance.toFixed(3)}` +
        `${pair.isBoundary ? '   <- the migration boundary' : ''}`,
    );
  }
  if (check.pairs.length === 0) lines.push('  (no consecutive pair reached the threshold)');
  lines.push('');
  lines.push(
    `  ${check.selectedSnapshotIds.length} of ${check.seriesLength} captures selected: ` +
      `${check.selectedSnapshotIds.join(', ') || 'none'}`,
  );
  return lines;
}

/**
 * The number restated with every caveat attached, so the quotable sentence is the honest one.
 *
 * The caveats are data on the report — the website prints the same list — and this only reflows
 * them.
 */
function numberBlock(report: HeldOutReport): string[] {
  const rolling = report.policies.rolling;
  const quarantine = report.policies.quarantine;
  const rd = scoreOf(rolling, DRIFT);
  const rs = scoreOf(rolling, STATUS);
  const qd = scoreOf(quarantine, DRIFT);
  if (rd === undefined || rs === undefined || qd === undefined) return [];

  const headline = report.boundaryCrossed
    ? `On a held-out corpus of ${report.snapshotCount} pseudo-runs over Croma's own archived ` +
      `product pages (${report.preMigrationBuckets} pre-migration, ${report.postMigrationBuckets} ` +
      `post-migration, label counted out of the archived HTML), the null-rate drift watcher caught ` +
      `${rd.caught}/${rd.totalBreaks} post-migration captures under the production rolling baseline ` +
      `and ${qd.caught}/${qd.totalBreaks} when a firing capture is kept out of the baseline, with ` +
      `${rd.falseAlarms}/${rd.totalOrdinary} false alarms on the pre-migration captures. Status ` +
      `polling caught ${rs.caught}/${rs.totalBreaks}, because every one of these captures is a page ` +
      `that loaded.`
    : `On a held-out corpus of ${report.snapshotCount} pseudo-runs over Croma's own archived ` +
      `product pages — all ${report.preMigrationBuckets} of them pre-migration — the drift watcher ` +
      `raised ${rd.falseAlarms} false alarms on the ${rd.totalOrdinary} captures it had enough ` +
      `history to judge. That is the false-alarm half of the claim, measured on unauthored data. ` +
      `The catch half is NOT measured: this corpus contains no post-migration capture, so there ` +
      `was no break in it to catch and 0/0 is not a score.`;

  const lines = [
    report.boundaryCrossed
      ? '  THE NUMBER, AND EVERY CAVEAT IT HAS TO CARRY'
      : '  WHAT IS AND IS NOT MEASURED HERE',
    '',
    wrap(headline, 92),
    '',
  ];

  for (const caveat of report.caveats) {
    lines.push(wrap(`(${caveat.id}) ${caveat.label}. ${caveat.text}`, 90));
  }
  lines.push('');

  lines.push(
    wrap(
      rd.caught === qd.caught
        ? `Both baseline policies score the same on this corpus. Under "rolling" the broken captures ` +
          `do enter the baseline behind the detector and the baseline null rate climbs with each ` +
          `one, but with ${rd.totalBreaks} post-migration captures against a ${rolling.window}-capture ` +
          `window it never climbs far enough to silence the rule. A longer post-migration run would, ` +
          `which is the argument for the heal loop in one line: nobody healing anything means the ` +
          `detector eventually accepts the failure as normal. "quarantine" is the same walk with a ` +
          `firing capture kept out of later baselines — the operator loop.`
        : `The gap between the two policies is a real property of the shipped code, not an artefact: ` +
          `under "rolling" the broken captures walk into the baseline behind the detector and ` +
          `redefine normal, so it goes quiet inside about one window (${rolling.window} captures) of ` +
          `the migration. Under "quarantine" — a firing capture never becomes evidence of a healthy ` +
          `day, which is the operator loop this README describes — it keeps firing: ` +
          `${qd.caught}/${qd.totalBreaks} against ${rd.caught}/${rd.totalBreaks}. That difference is ` +
          `what nobody healing anything costs you.`,
      92,
    ),
  );
  lines.push('');
  lines.push(
    wrap(
      report.fixtureRule.foundBoundary
        ? 'selectFixtureSet — the fixture-selection rule committed for the live board, threshold ' +
          `${report.fixtureRule.threshold}, never shown this corpus — picked the migration boundary ` +
          'pair out of the series unprompted. The rule found the real break without being told ' +
          'where it was.'
        : 'selectFixtureSet did NOT pick the migration boundary out of this series. Reported as a ' +
          'negative result rather than adjusted.',
      92,
    ),
  );
  return lines;
}

function scoreOf(policy: HeldOutPolicyResult, watcher: string): WatcherScore | undefined {
  return policy.watchers.find((score) => score.watcher === watcher);
}

/** The whole terminal report, as one string. Pure. */
export function formatHeldOut(report: HeldOutReport): string {
  const out: string[] = [];
  out.push('');
  out.push('HELD-OUT CORPUS — a layout change nobody on this team authored');
  out.push(
    `  collector ${report.collectorId} · ${report.snapshotCount} pseudo-runs · ` +
      `${report.rowsPerBucket} rows each · extracted ${report.generatedAt.slice(0, 10)}`,
  );
  out.push('  Croma migrated its product pages from inline schema.org microdata to a JSON-LD block.');
  out.push('  The extractor below is frozen to the OLD template and run FORWARD in time, which is the');
  out.push("  honest failure: a collector built in 2016 that the retailer's migration broke.");
  out.push('');
  out.push(...boundaryTable(report));
  out.push('');

  if (!report.boundaryCrossed) {
    out.push('  *** BOUNDARY NOT CROSSED ***');
    out.push(
      wrap(
        'Every committed bucket is pre-migration. The pipeline below runs end to end on real ' +
          'archived pages and the false-alarm half of the claim is measured on them, but the corpus ' +
          'does not yet contain the layout change, so NO detection number has been measured off it. ' +
          'The post-migration months are in the plan and their URLs are committed; finishing is a ' +
          'few hundred page fetches from the Internet Archive and no CDX queries.',
        92,
      ),
    );
    out.push('');
  }

  out.push(...walkTable(report.policies.rolling));
  out.push('');
  out.push(...scoreBlock(report.policies.rolling));
  out.push('');
  out.push(...scoreBlock(report.policies.quarantine));
  out.push('');
  out.push(...fixtureBlock(report));
  out.push('');
  out.push(...numberBlock(report));
  out.push('');
  return `${out.join('\n')}\n`;
}

/** The gate's one-line verdict. Reads `report.gate`; decides nothing itself. */
export function formatHeldOutVerdict(report: HeldOutReport): string {
  const rolling = report.policies.rolling;
  const drift = scoreOf(rolling, DRIFT);
  const status = scoreOf(rolling, STATUS);

  if (report.gate.status === 'incomplete') {
    return (
      'INCOMPLETE (held-out): this corpus contains no post-migration capture, so NO detection ' +
      `number has been measured on it. What is measured is the false-alarm half: ` +
      `${drift?.falseAlarms ?? 0}/${drift?.totalOrdinary ?? 0} false alarms over real ` +
      'pre-migration months.\n'
    );
  }
  if (report.gate.status === 'fail') {
    return `FAIL (held-out): ${report.gate.failures.join('; ')}\n`;
  }
  const quarantine = scoreOf(report.policies.quarantine, DRIFT);
  return (
    `PASS (held-out): ${DRIFT} caught ${drift?.caught}/${drift?.totalBreaks} of the post-migration ` +
    `captures under the production rolling baseline and ${quarantine?.caught}/${quarantine?.totalBreaks} ` +
    `under quarantine, with ${drift?.falseAlarms}/${drift?.totalOrdinary} false alarms; ${STATUS} ` +
    `caught ${status?.caught}/${status?.totalBreaks}.\n`
  );
}

/** Reflows one paragraph so the caveats stay readable in a terminal and in a screenshot. */
function wrap(text: string, width: number): string {
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(' ')) {
    if (current.length + word.length + 1 > width && current.length > 0) {
      lines.push(`  ${current}`);
      current = word;
    } else {
      current = current.length === 0 ? word : `${current} ${word}`;
    }
  }
  if (current.length > 0) lines.push(`  ${current}`);
  return lines.join('\n');
}
