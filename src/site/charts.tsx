/**
 * The two charts, drawn as SVG during the build.
 *
 * No charting library ships, because `dependencies` in `package.json` is empty and a preflight
 * check keeps it that way. No script runs, because nothing on this site does. So these are `<svg>`
 * elements written from the same objects the tables are written from, which also means a chart here
 * cannot disagree with the number beside it.
 *
 * What that costs is the hover layer a charting library would give for free. The substitution is
 * the one the accessibility pass asks for anyway: every chart ships the table it was drawn from, in
 * a disclosure underneath, so the values are readable and not merely visible.
 *
 * Colour follows the site's existing rule and the reserved status palette: red is the side where
 * the detector went quiet, green the side where it stayed on, amber a number going stale, and the
 * cyan accent marks something a reader can act on. Red against green is the worst pair there is for
 * deuteranopia — 6.4 ΔE at the dark-mode steps, inside the band that is only legal with secondary
 * encoding — so both series carry a glyph and a direct label as well as a hue, and the strip is
 * legible with no colour at all.
 */

import type * as React from 'react';

import { cn } from './ui/index.js';
import { Disclosure } from './shell.js';

// ---------------------------------------------------------------------------
// The detection timeline
// ---------------------------------------------------------------------------

/** One month of one policy's run: what was true, and what the watcher said. */
export interface TimelineStep {
  /** `wayback-2022-01`. Used as the column's accessible name. */
  snapshotId: string;
  /** The month, `2022-01`. */
  month: string;
  /** Ground truth from the marker rule: a post-migration month is a break. */
  expectBreak: boolean;
  /** False while the rolling window has too little history to compute a baseline. */
  scored: boolean;
  fired: boolean;
}

export interface TimelineLane {
  /** `Rolling baseline`. Direct-labelled at the left of the lane. */
  label: string;
  /** One sentence, under the label. */
  note: string;
  steps: readonly TimelineStep[];
}

type CellState = 'caught' | 'missed' | 'quiet' | 'false-alarm' | 'cold-start';

function stateOf(step: TimelineStep): CellState {
  if (!step.scored) return 'cold-start';
  if (step.expectBreak) return step.fired ? 'caught' : 'missed';
  return step.fired ? 'false-alarm' : 'quiet';
}

/** Reserved status palette. Every one ships with a glyph and a legend entry, never colour alone. */
const CELL: Readonly<Record<CellState, { fill: string; glyph: string; label: string }>> = {
  caught: { fill: 'chart-caught', glyph: '✓', label: 'break, and it fired' },
  missed: { fill: 'chart-missed', glyph: '✕', label: 'break, and it stayed quiet' },
  quiet: { fill: 'chart-quiet', glyph: '·', label: 'ordinary month, correctly quiet' },
  'false-alarm': { fill: 'chart-alarm', glyph: '!', label: 'ordinary month, false alarm' },
  'cold-start': { fill: 'chart-cold', glyph: '', label: 'cold start, too little history to score' },
};

/**
 * Two lanes, one column per month, and the boundary where the site changed.
 *
 * The finding is a shape rather than a number: under the window that ships, the broken months walk
 * into the baseline and the row turns from ✓ to ✕ part way along. Under quarantine it does not. A
 * pair of totals cannot show that and this can.
 */
export function DetectionTimeline({
  lanes,
  boundaryMonth,
  boundaryLabel,
}: {
  lanes: readonly TimelineLane[];
  /** The first month on the far side of the change. A rule is drawn before this column. */
  boundaryMonth: string;
  boundaryLabel: string;
}) {
  const first = lanes[0];
  if (first === undefined) return null;

  const months = first.steps;
  const cols = months.length;
  const cell = 26;
  const gap = 3;
  // Room above each strip for its own name, because a left-hand gutter scrolls away with the strip.
  const laneH = 46;
  const left = 0;
  const top = 40;
  const width = cols * (cell + gap) - gap;
  const height = top + lanes.length * laneH + 26;
  const boundaryAt = months.findIndex((step) => step.month === boundaryMonth);
  const states = new Set(lanes.flatMap((lane) => lane.steps.map(stateOf)));

  return (
    <figure className="m-0">
      <div className="overflow-x-auto pb-1">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          width={width}
          height={height}
          role="img"
          aria-label={`Detection over ${cols} months for ${lanes
            .map((lane) => lane.label)
            .join(' and ')}, with the ${boundaryLabel} marked`}
          className="chart block"
        >
          {boundaryAt > 0 ? (
            <g>
              <line
                x1={left + boundaryAt * (cell + gap) - gap / 2}
                x2={left + boundaryAt * (cell + gap) - gap / 2}
                y1={6}
                y2={top + lanes.length * laneH + 2}
                className="chart-rule"
                strokeDasharray="3 3"
              />
              <text
                x={left + boundaryAt * (cell + gap) + 4}
                y={13}
                className="chart-annotation"
              >
                {boundaryLabel}
              </text>
            </g>
          ) : null}

          {lanes.map((lane, laneIndex) => (
            <g key={lane.label}>
              <text x={0} y={top + laneIndex * laneH - 6} className="chart-lane-label">
                {lane.label}
              </text>
              {lane.steps.map((step, index) => {
                const state = stateOf(step);
                const spec = CELL[state];
                const x = left + index * (cell + gap);
                const y = top + laneIndex * laneH;
                return (
                  <g key={step.snapshotId}>
                    <title>{`${lane.label} · ${step.month} · ${spec.label}`}</title>
                    <rect
                      x={x}
                      y={y}
                      width={cell}
                      height={cell - 4}
                      rx={4}
                      className={spec.fill}
                    />
                    {spec.glyph === '' ? null : (
                      <text
                        x={x + cell / 2}
                        y={y + (cell - 4) / 2 + 4}
                        textAnchor="middle"
                        className="chart-glyph"
                      >
                        {spec.glyph}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          ))}

          {months.map((step, index) =>
            index % 3 === 0 ? (
              <text
                key={step.snapshotId}
                x={left + index * (cell + gap) + cell / 2}
                y={top + lanes.length * laneH + 14}
                textAnchor="middle"
                className="chart-tick"
              >
                {step.month.slice(2)}
              </text>
            ) : null,
          )}
        </svg>
      </div>

      {/* The name sits on the strip itself; this is what each one means. */}
      <dl className="mt-4 grid gap-x-8 gap-y-2 sm:grid-cols-2">
        {lanes.map((lane) => (
          <div key={lane.label}>
            <dt className="text-[0.8125rem] font-medium">{lane.label}</dt>
            <dd className="text-muted-foreground text-[0.8125rem]">{lane.note}</dd>
          </div>
        ))}
      </dl>

      <ul className="text-muted-foreground mt-4 flex flex-wrap gap-x-5 gap-y-1.5 text-[0.6875rem]">
        {[...states].map((state) => (
          <li key={state} className="flex items-center gap-1.5">
            <span className={cn('chart-swatch', CELL[state].fill)} aria-hidden="true">
              {CELL[state].glyph}
            </span>
            {CELL[state].label}
          </li>
        ))}
      </ul>

      <figcaption className="mt-4">
        <Disclosure
          label="The months behind the chart, as a table"
          summary={
            <span className="disc-price text-muted-foreground text-xs">
              The same months as a table <span className="disc-mark inline-block">⌄</span>
            </span>
          }
        >
          <table className="mt-1 text-left">
            <caption className="sr-only">
              Every month in the corpus, what the marker rule says it was, and what each baseline
              policy&#x27;s watcher did about it
            </caption>
            <thead>
              <tr>
                <th className="pr-4">month</th>
                <th className="pr-4">truth</th>
                {lanes.map((lane) => (
                  <th key={lane.label} className="pr-4">
                    {lane.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {months.map((step, index) => (
                <tr key={step.snapshotId}>
                  <td className="pr-4">{step.month}</td>
                  <td className="pr-4">{step.expectBreak ? 'break' : 'ordinary'}</td>
                  {lanes.map((lane) => {
                    const own = lane.steps[index];
                    return (
                      <td key={lane.label} className="pr-4">
                        {own === undefined ? '' : CELL[stateOf(own)].label}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </Disclosure>
      </figcaption>
    </figure>
  );
}

// ---------------------------------------------------------------------------
// The gaps
// ---------------------------------------------------------------------------

export interface GapBar {
  label: string;
  sublabel: string;
  /** Rupees between the cheapest and the dearest retailer stocking the SKU. */
  gap: number;
  /** The gap as a percentage of the cheapest price. */
  pct: number;
  cheapest: string;
  dearest: string;
  formatted: string;
}

/**
 * One measure across a handful of SKUs, so: horizontal bars, sorted, directly labelled.
 *
 * One series, so no legend, and one hue rather than a rainbow. The cyan accent rather than a
 * verdict colour, because a gap is not a fault, it is the thing a buyer can act on, which is
 * exactly what this site spends that colour on everywhere else.
 */
export function GapBars({ bars }: { bars: readonly GapBar[] }) {
  const widest = bars.reduce((most, bar) => Math.max(most, bar.gap), 0);
  if (widest === 0) return null;

  return (
    <figure className="m-0">
      <ul className="flex flex-col gap-4">
        {bars.map((bar) => (
          <li key={bar.label}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5">
              <p className="min-w-0 text-[0.875rem] font-medium">{bar.label}</p>
              <p className="tnum flex-none text-[0.875rem] font-semibold">
                {bar.formatted}
                <span className="text-muted-foreground ml-2 text-[0.6875rem] font-normal">
                  {bar.pct}% of the low
                </span>
              </p>
            </div>
            <div className="chart-track mt-1.5">
              <div
                className="chart-bar"
                style={{ width: `${Math.max((bar.gap / widest) * 100, 1.5)}%` }}
              />
            </div>
            <p className="text-muted-foreground mt-1 text-[0.6875rem]">
              {bar.cheapest} cheapest &middot; {bar.dearest} dearest &middot; {bar.sublabel}
            </p>
          </li>
        ))}
      </ul>
    </figure>
  );
}
