/**
 * The printed scoreboard.
 *
 * This output is the artefact a judge actually looks at, in the demo video, in the README,
 * and in CI. So it is plain ASCII, fixed width, and shows both rates on the same screen:
 * breaks caught on one line, false alarms on the next, never one without the other.
 */

import { SYNTHETIC_COLLECTOR_ID } from './corpus.js';
import type { ReplayReport, WatcherScore } from './types.js';

const INDENT = '  ';
const GAP = '  ';

/**
 * How one block of the scoreboard is labelled.
 *
 * `npm run replay` prints two blocks, the pre-registered null-rate score and the
 * value-plausibility score, and they measure different things over different mutation sets.
 * Two tables under one generic heading would invite exactly the conflation the pre-registration
 * exists to prevent, so the caller has to say which is which, and `subtitle` carries the sentence
 * that stops a cropped screenshot being misread.
 *
 * `banner: false` suppresses only the large synthetic-corpus box, never the footer line under the
 * totals: printing the box twice on one screen is noise, but the block must still say what it was
 * measured on.
 */
export interface ReportHeading {
  title?: string;
  subtitle?: string;
  banner?: boolean;
}

export function formatReport(report: ReplayReport, heading: ReportHeading = {}): string {
  const watcherNames = report.watchers.map((score) => score.watcher);
  // +2 so the longest mutation id never touches the KIND column.
  const labelWidth = Math.max(20, ...report.byMutation.map((row) => row.mutationId.length)) + 2;
  const kindWidth = 8;
  const trialsWidth = 6;
  const columnWidths = watcherNames.map((name) => columnWidth(name, report));

  const lines: string[] = [];
  if (heading.banner !== false) lines.push(...syntheticBanner(report));
  lines.push(heading.title ?? 'REPLAY, staged breaks replayed over stored snapshots');
  lines.push(summaryLine(report));
  if (heading.subtitle !== undefined) lines.push(heading.subtitle);
  lines.push('');
  lines.push(
    row(
      'MUTATION',
      'KIND',
      'TRIALS',
      watcherNames,
      { labelWidth, kindWidth, trialsWidth, columnWidths },
    ),
  );

  const rule = INDENT + '-'.repeat(tableWidth(labelWidth, kindWidth, trialsWidth, columnWidths));
  lines.push(rule);

  for (const breakdown of report.byMutation) {
    const cells = watcherNames.map(
      (name) => `${breakdown.firedByWatcher[name] ?? 0}/${breakdown.trials}`,
    );
    lines.push(
      row(
        breakdown.mutationId,
        breakdown.breaking ? 'break' : 'ordinary',
        String(breakdown.trials),
        cells,
        { labelWidth, kindWidth, trialsWidth, columnWidths },
      ),
    );
  }

  lines.push(rule);
  lines.push(
    totalsRow('BREAKS CAUGHT', report.watchers, (score) => [score.caught, score.totalBreaks], {
      labelWidth,
      kindWidth,
      trialsWidth,
      columnWidths,
    }),
  );
  lines.push(
    totalsRow('FALSE ALARMS', report.watchers, (score) => [score.falseAlarms, score.totalOrdinary], {
      labelWidth,
      kindWidth,
      trialsWidth,
      columnWidths,
    }),
  );
  const footer = syntheticFooter(report);
  if (footer !== null) lines.push(footer);
  lines.push('');
  lines.push(`${INDENT}break    = a correct detector MUST fire   (counts toward breaks caught)`);
  lines.push(`${INDENT}ordinary = a correct detector MUST NOT fire (counts toward false alarms)`);
  lines.push('');
  lines.push(`${INDENT}WHAT EACH MUTATION MODELS`);
  for (const breakdown of report.byMutation) {
    lines.push(`${INDENT}${breakdown.mutationId.padEnd(labelWidth)}${breakdown.description}`);
  }

  return lines.join('\n');
}

interface Widths {
  labelWidth: number;
  kindWidth: number;
  trialsWidth: number;
  columnWidths: number[];
}

function summaryLine(report: ReplayReport): string {
  const parts = [
    `seed ${report.seed}`,
    `${report.baseSnapshotIds.length} base captures`,
    `${report.mutationCount} mutations`,
    `${report.totalTrials} trials`,
    report.generatedAt,
  ];
  if (report.skippedSnapshotIds.length > 0) {
    parts.splice(2, 0, `${report.skippedSnapshotIds.length} skipped`);
  }
  return parts.join(' · ');
}

/** Wide enough for the watcher's name and for its widest cell, totals included. */
function columnWidth(name: string, report: ReplayReport): number {
  const score = report.watchers.find((entry) => entry.watcher === name);
  const cells = report.byMutation.map(
    (breakdown) => `${breakdown.firedByWatcher[name] ?? 0}/${breakdown.trials}`.length,
  );
  const totals =
    score === undefined
      ? [0]
      : [
          fraction(score.caught, score.totalBreaks).length,
          fraction(score.falseAlarms, score.totalOrdinary).length,
        ];
  return Math.max(name.length, ...cells, ...totals);
}

function tableWidth(labelWidth: number, kindWidth: number, trialsWidth: number, columns: number[]): number {
  const columnsWidth = columns.reduce((sum, width) => sum + width + GAP.length, 0);
  return labelWidth + kindWidth + trialsWidth + GAP.length * 2 + columnsWidth;
}

function row(label: string, kind: string, trials: string, cells: string[], widths: Widths): string {
  const head =
    INDENT +
    label.padEnd(widths.labelWidth) +
    kind.padEnd(widths.kindWidth) +
    trials.padStart(widths.trialsWidth) +
    GAP;
  const body = cells
    .map((cell, index) => GAP + cell.padStart(widths.columnWidths[index] ?? cell.length))
    .join('');
  return (head + body).trimEnd();
}

function totalsRow(
  label: string,
  scores: WatcherScore[],
  pick: (score: WatcherScore) => [number, number],
  widths: Widths,
): string {
  const cells = scores.map((score) => {
    const [numerator, denominator] = pick(score);
    return fraction(numerator, denominator);
  });
  return row(label, '', '', cells, widths);
}

/** `30/32 94%`. The count and the rate, because a rate alone hides the sample size. */
function fraction(numerator: number, denominator: number): string {
  const percent = denominator === 0 ? 0 : Math.round((numerator / denominator) * 100);
  return `${numerator}/${denominator} ${percent}%`;
}

// ---------------------------------------------------------------------------
// The honesty banner.
//
// A table of counts is the most quotable thing this project prints, and a
// screenshot of it carries no context at all. So when any base capture was
// invented, that fact is printed above the table in a box the reader cannot
// scroll past, and repeated on the line directly under the totals, the line
// most likely to survive being cropped into a slide.
// ---------------------------------------------------------------------------

/** Box width chosen to sit inside an 80-column terminal. */
const BOX_WIDTH = 76;

function syntheticBanner(report: ReplayReport): string[] {
  const body = bannerBody(report);
  if (body === null) return [];

  const rule = '#'.repeat(BOX_WIDTH);
  const padded = ['', ...body, ''].map(
    (line) => `##  ${line.padEnd(BOX_WIDTH - 8)}  ##`,
  );
  return [rule, ...padded, rule, ''];
}

function bannerBody(report: ReplayReport): string[] | null {
  const total = report.baseSnapshotIds.length;
  const collectors = report.baseCollectorIds.join(', ');

  if (report.corpus === 'synthetic') {
    return [
      'SYNTHETIC DATA. THIS IS NOT MEASURED EVIDENCE',
      '',
      `All ${total} base captures below were generated by seeded code`,
      `(collector ${collectors}). Nothing here was captured from a live`,
      'retailer, and no page was ever loaded to produce it.',
      '',
      'These numbers show only that the replay harness runs and is',
      'reproducible. They say NOTHING about how the detector performs on',
      'real pages and must not be quoted as a result. They are replaced',
      'the moment real Bright Data captures exist.',
      '',
      'See fixtures/snapshots/README.md.',
    ];
  }

  if (report.corpus === 'mixed') {
    return [
      'MIXED CORPUS, PART OF THIS IS SYNTHETIC DATA',
      '',
      `${report.syntheticBaseCount} of ${total} base captures were generated by seeded code`,
      `(collectors: ${collectors}).`,
      '',
      'The totals below blend invented captures with real ones, so they',
      'are a measured result for neither. Re-run against a single real',
      'collector before quoting any number from this table.',
    ];
  }

  return null;
}

function syntheticFooter(report: ReplayReport): string | null {
  // Named from the report rather than from the one constant: the expiry block replays a second
  // synthetic corpus under its own collector id, and a footer that named the wrong corpus would
  // be exactly the quiet wrongness this project exists to catch.
  const collectors = report.baseCollectorIds.join(', ');
  if (report.corpus === 'synthetic') {
    return `${INDENT}^ SYNTHETIC CORPUS (${collectors}), invented captures, not measured evidence.`;
  }
  if (report.corpus === 'mixed') {
    return `${INDENT}^ MIXED CORPUS, ${report.syntheticBaseCount}/${report.baseSnapshotIds.length} base captures are invented. Not a measured result.`;
  }
  return null;
}
