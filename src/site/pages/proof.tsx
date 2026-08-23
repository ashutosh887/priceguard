/**
 * `/proof`: the measurement, rendered from the harness rather than transcribed from it.
 *
 * Every number is the return value of `replay()`, computed during the build by `src/cli/site.ts`
 * with the same watchers, catalogue and seed that `npm run replay` uses. The synthetic warning is
 * drawn from `report.corpus`, so it cannot be forgotten either.
 *
 * The page is ordered by how much a number is worth. A held-out corpus of real archived pages is
 * the headline; the staged catalogue is a clearly labelled second block that shows the harness
 * works and nothing more. Blocks are never merged: a signal registered later must not quietly
 * improve an earlier claim, so each carries its own denominators.
 *
 * The synthetic warning is attached to the staged tables it describes, never to the page as a
 * whole: a page-level banner would sit above the real archived-Croma number it does not describe.
 * It is the loudest thing on the page in the only place where being loud is correct.
 */

import type * as React from 'react';

import { heldOutScore } from '../../replay/index.js';
import type {
  HeldOutReport,
  MutationBreakdown,
  ReplayReport,
  WatcherScore,
} from '../../replay/index.js';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  cn,
} from '../ui/index.js';
import { DetectionTimeline } from '../charts.js';
import type { TimelineLane } from '../charts.js';
import type { LedgerView } from '../ledger.js';
import {
  Band,
  Disclosure,
  Footnote,
  Fraction,
  PageHead,
  renderPage,
  type Verdict,
} from '../shell.js';

export interface ProofBlock {
  /** The harness's own label for this block, verbatim. */
  kicker: string;
  title: string;
  lede: string;
  /** The watcher whose claim this block makes. */
  claim: string;
  report: ReplayReport;
  /** Why these denominators, in one sentence. */
  note: string;
}

/**
 * The held-out corpus, and the finding inside it.
 *
 * Real archived Croma pages spanning a platform migration nobody in this repository authored. The
 * denominator is small and honestly small, but a real number over ten breaks outranks a synthetic
 * one over eighty, so this is the headline and the mutation catalogue is what sits under it.
 *
 * The interesting part is not one score, it is the gap between two baseline policies over the same
 * pages: under the rolling window that ships, the broken months walk into the baseline and the
 * detector goes quiet part way through; under quarantine it stays on. Both are rendered, side by
 * side, because a page that showed only the better one would be describing a configuration rather
 * than a detector.
 */
export interface RealCorpusInput {
  /** The whole result of `heldOutReport()`. Every number below is read off it. */
  report: HeldOutReport;
  /** The watcher this repository claims for. */
  claim: string;
  /** The watcher the theme invites you to build instead. */
  baseline: string;
  /** The command that reproduces it. */
  command: string;
  /** Where the corpus lives, for the gutter. */
  source: string;
}

export interface ProofPageInput {
  blocks: readonly ProofBlock[];
  /** How the command that produces this page is spelled. */
  command: string;
  /** Absent only if the corpus cannot be read; the page then carries synthetic numbers alone. */
  real?: RealCorpusInput | undefined;
  /**
   * The committed export of the event ledger, when one exists.
   *
   * Absent from a fresh clone without `fixtures/ledger/events.json`; the page then simply has no
   * decisions list, the same rule every ledger consumer here follows.
   */
  ledger?: LedgerView | undefined;
}

/**
 * What a missed break means, keyed by the condition that models it.
 *
 * Only rendered for conditions the claimed watcher actually scored zero on, read off the report. A
 * blind spot that stopped being one would disappear from this list by itself.
 */
const BLIND_SPOTS: Readonly<Record<string, string>> = {
  'list-price-captured':
    'Wrong but plausible values, and no nulls to count. Catching it needs a value-plausibility statistic, which is block 2.',
  'stale-repeat':
    'Rows byte-identical to last night, served with HTTP 200. Catching it needs the prior rows, not a summary of them. Block 3 does, and catches every one.',
};

export function renderProof(input: ProofPageInput): string {
  const synthetic = input.blocks.some((block) => block.report.corpus !== 'real');
  const first = input.blocks[0];
  // The five ordinary conditions run in all three blocks. Describing them three times is the same
  // sentence three times, so only the block that meets a condition first carries its description.
  const describedIn = new Map<string, string>();
  for (const block of input.blocks) {
    for (const breakdown of block.report.byMutation) {
      if (!describedIn.has(breakdown.mutationId)) describedIn.set(breakdown.mutationId, block.kicker);
    }
  }

  return renderPage(
    {
      // Only the whole page is synthetic when there is no real corpus to head it.
      title:
        synthetic && input.real === undefined ? 'SYNTHETIC · the measurement' : 'The measurement',
      description:
        'Row-drift detection measured against status polling over staged breaks: breaks caught and false alarms, always reported together.',
      current: 'proof',
    },
    <>
      <PageHead
        kicker={
          <>
            {input.blocks.reduce((sum, block) => sum + block.report.totalTrials, 0)} staged trials
            &middot; seed {input.blocks[0]?.report.seed ?? 0} &middot; zero credits
          </>
        }
        title="How the detector was measured"
      >
        <p>
          How often the check catches a real break, and how often it cries wolf.
        </p>
      </PageHead>

      {input.real === undefined ? null : <RealBlock real={input.real} />}

      {input.blocks.map((block, index) => (
        <Block
          key={block.kicker}
          block={block}
          secondary={input.real !== undefined}
          describes={(id) => describedIn.get(id) === block.kicker}
          warning={index === 0 && synthetic ? <SyntheticWarning blocks={input.blocks} /> : undefined}
        />
      ))}

      {first === undefined ? null : <BlindSpots block={first} />}

      {input.ledger === undefined ? null : <RecentDecisions ledger={input.ledger} />}

      <Band
        sourceKind="Enforced by"
        source={input.command}
        title="The measurement is a build gate"
        lede="A block fails the build if its signal stops beating the watchers before it, or exceeds a 10% false-alarm ceiling."
      >
        <Alert>
          <AlertTitle>One command, about a second, no API key and no network</AlertTitle>
          <AlertDescription>
            <p>
              <a href="/cli">Every command, with the output it printed</a>.
            </p>
          </AlertDescription>
        </Alert>
      </Band>
    </>,
  );
}

/**
 * The one loud element on the page, sitting on the tables it describes.
 *
 * `role="alert"` comes from `Alert variant="loud"`.
 */
function SyntheticWarning({ blocks }: { blocks: readonly ProofBlock[] }) {
  const collectors = [...new Set(blocks.flatMap((block) => block.report.baseCollectorIds))].join(', ');
  const bases = blocks[0]?.report.baseSnapshotIds.length ?? 0;

  return (
    <Alert variant="loud" className="mb-5">
      <AlertTitle>Synthetic corpus. These numbers are not measured evidence.</AlertTitle>
      <AlertDescription>
        <p>
          All {bases} base captures behind the staged tables were generated by seeded code (collector{' '}
          <code>{collectors}</code>). <strong>No web page was loaded to produce any of it.</strong>
        </p>
      </AlertDescription>
    </Alert>
  );
}

// ---------------------------------------------------------------------------
// The headline: the real corpus
// ---------------------------------------------------------------------------

function RealBlock({ real }: { real: RealCorpusInput }) {
  const { report } = real;
  const pages = report.buckets.reduce((total, bucket) => total + bucket.pages, 0);
  const rolling = heldOutScore(report, 'rolling', real.claim);
  const quarantine = heldOutScore(report, 'quarantine', real.claim);
  const statusRolling = heldOutScore(report, 'rolling', real.baseline);

  return (
    <Band
      sourceKind="Measured on"
      source={real.source}
      title={`${pages} real archived Croma pages, across a migration nobody here authored`}
      lede="Small denominator, honestly small."
      aside={<Badge variant="repaired">real corpus</Badge>}
    >
      <DetectionTimeline
        lanes={timelineLanes(real)}
        boundaryMonth={firstBreakMonth(real)}
        boundaryLabel="platform migration"
      />

      <div className="mt-8 grid gap-5 lg:grid-cols-2">
        <Policy
          title="Rolling baseline"
          note="What ships: the last few captures, whatever they contain."
          claim={rolling}
          claimName={real.claim}
          baseline={statusRolling}
          baselineName={real.baseline}
          result={report.policies.rolling}
        />
        <Policy
          title="Quarantine baseline"
          note="Suspect captures stay out of the baseline they would poison."
          claim={quarantine}
          claimName={real.claim}
          result={report.policies.quarantine}
        />
      </div>

      <Alert className="mt-5">
        <AlertTitle>The gap between those two columns is the finding</AlertTitle>
        <AlertDescription>
          <p>
            Same pages, same threshold. Only the baseline differs: under the rolling window the
            broken months walk into it and the detector goes quiet.
          </p>
          <p>
            <code>{real.baseline}</code> caught {statusRolling?.caught ?? 0} of{' '}
            {statusRolling?.totalBreaks ?? 0}. Every one of these captures returned HTTP 200, status{' '}
            <code>ready</code>.
          </p>
        </AlertDescription>
      </Alert>

      <div className="mt-7">
        <p className="text-[0.8125rem] font-semibold">
          Every caveat this number is quoted with ({report.caveats.length})
        </p>
        <p className="text-muted-foreground mt-0.5 text-xs">
          Reproduce it: <code>{real.command}</code> &middot; gate {report.gate.status}
        </p>
        <ul className="mt-2.5 space-y-1.5">
          {report.caveats.map((caveat) => (
            <li key={caveat.id}>
              <Disclosure
                label={`Caveat ${caveat.id}: ${caveat.label}`}
                summary={
                  <span className="disc-price flex flex-wrap items-baseline gap-2 text-[0.8125rem]">
                    <code className="text-muted-foreground text-[0.6875rem] uppercase">
                      {caveat.id}
                    </code>
                    <span>{caveat.label}</span>
                    <span className="disc-mark inline-block text-xs">⌄</span>
                  </span>
                }
              >
                <p className="max-w-[86ch] font-sans text-xs">{caveat.text}</p>
              </Disclosure>
            </li>
          ))}
        </ul>
      </div>
    </Band>
  );
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

/** `wayback-2022-01` is a snapshot id. A reader wants "January 2022". */
function monthName(snapshotId: string | null | undefined): string {
  if (snapshotId === null || snapshotId === undefined) return 'never';
  const match = /(\d{4})-(\d{2})$/.exec(snapshotId);
  if (match === null) return snapshotId;
  return `${MONTHS[Number(match[2]) - 1] ?? match[2]} ${match[1]}`;
}

/** The month the ground truth first says break: where the rule is drawn. */
function firstBreakMonth(real: RealCorpusInput): string {
  const step = real.report.policies.rolling.steps.find((entry) => entry.expectBreak);
  return monthOf(step?.snapshotId ?? '');
}

/** `wayback-2022-01` carries the month, so the chart's axis is read off the id, not a date parse. */
function monthOf(snapshotId: string): string {
  return snapshotId.replace(/^wayback-/, '');
}

/**
 * The two policies as two lanes over the same months.
 *
 * Read straight off the chronology each policy produced, so the picture and the fractions beside it
 * are the same numbers. The claimed watcher only: a lane per watcher per policy would be four rows
 * of which two are flat zero, and status polling's flat row is already stated in words.
 */
function timelineLanes(real: RealCorpusInput): TimelineLane[] {
  const lane = (label: string, note: string, policy: 'rolling' | 'quarantine'): TimelineLane => ({
    label,
    note,
    steps: real.report.policies[policy].steps.map((step) => ({
      snapshotId: `${policy}-${step.snapshotId}`,
      month: monthOf(step.snapshotId),
      expectBreak: step.expectBreak,
      scored: step.scored,
      fired: step.fired[real.claim] === true,
    })),
  });

  return [
    lane('Rolling baseline', 'what ships: it goes quiet part way through the broken run', 'rolling'),
    lane('Quarantine baseline', 'a capture it fired on never becomes evidence of a healthy day', 'quarantine'),
  ];
}

/**
 * One baseline policy's score, with the two facts that make it comparable to the other.
 *
 * No coloured rail on these cards: a rail would stamp "the good policy"/"the bad policy" in
 * furniture, and the fractions already carry the verdict in the only place a reader checks.
 */
function Policy({
  title,
  note,
  claim,
  claimName,
  baseline,
  baselineName,
  result,
}: {
  title: string;
  note: string;
  claim: WatcherScore | undefined;
  claimName: string;
  baseline?: WatcherScore | undefined;
  baselineName?: string | undefined;
  result: HeldOutReport['policies']['rolling'];
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-[0.9375rem]">{title}</CardTitle>
        <CardDescription>
          window {result.window} &middot; {result.scoredSteps} scored, {result.coldStartSteps} cold
          start
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3.5">
        <p className="text-muted-foreground text-xs">{note}</p>
        <ScoreLine label={`Breaks caught by ${claimName}`}>
          {claim === undefined ? (
            <span className="text-muted-foreground text-xs">not scored</span>
          ) : (
            <Fraction
              n={claim.caught}
              d={claim.totalBreaks}
              size="lg"
              verdict={
                claim.caught === 0 ? 'bad' : claim.caught === claim.totalBreaks ? 'good' : 'quiet'
              }
            />
          )}
        </ScoreLine>
        <ScoreLine label="False alarms on ordinary months">
          {claim === undefined ? (
            <span className="text-muted-foreground text-xs">not scored</span>
          ) : (
            <Fraction
              n={claim.falseAlarms}
              d={claim.totalOrdinary}
              verdict={claim.falseAlarms === 0 ? 'quiet' : 'bad'}
            />
          )}
        </ScoreLine>
        {baseline === undefined || baselineName === undefined ? null : (
          <ScoreLine label={`Breaks caught by ${baselineName}`}>
            <Fraction
              n={baseline.caught}
              d={baseline.totalBreaks}
              verdict={baseline.caught === 0 ? 'bad' : 'quiet'}
            />
          </ScoreLine>
        )}
      </CardContent>
      <CardFooter className="text-[0.6875rem]">
        first caught {monthName(result.firstDetection[claimName])}
      </CardFooter>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// The synthetic blocks
// ---------------------------------------------------------------------------

function Block({
  block,
  secondary,
  describes,
  warning,
}: {
  block: ProofBlock;
  secondary: boolean;
  /** True where this block is the first on the page to meet the condition. */
  describes: (mutationId: string) => boolean;
  warning?: React.ReactNode;
}) {
  return (
    <Band
      sourceKind={secondary ? 'Synthetic · computed by' : 'Computed by'}
      source={`replay(), seed ${block.report.seed}`}
      title={block.title}
      lede={block.lede}
      aside={
        <Badge variant={block.report.corpus === 'real' ? 'default' : 'destructive'}>
          {block.kicker}
        </Badge>
      }
    >
      {warning}
      <Scoreboard block={block} />
      <div className="mt-6">
        <ConditionTable block={block} describes={describes} />
      </div>
      <Footnote>{block.note}</Footnote>
    </Band>
  );
}

function ScoreLine({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-muted-foreground text-xs">{label}</span>
      {children}
    </div>
  );
}

/**
 * Every watcher's two halves, as one small table rather than a card per watcher: a card marks one
 * thing, and four of them holding the same two statistics are a table taken apart. The claim is
 * named in a badge, never a coloured rail, and the ink stays on the fractions.
 */
function Scoreboard({ block }: { block: ProofBlock }) {
  return (
    <Table
      caption={`Each watcher in this block, with breaks caught and false alarms`}
      className="plain-table tnum"
    >
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Watcher</TableHead>
          <TableHead scope="col" className="text-right">
            Breaks caught
          </TableHead>
          <TableHead scope="col" className="text-right">
            False alarms on ordinary days
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {block.report.watchers.map((score) => {
          const isClaim = score.watcher === block.claim;
          return (
            <TableRow key={score.watcher}>
              <TableRowHeader>
                <span className="flex flex-wrap items-baseline gap-2">
                  <code className={cn('text-[0.8125rem]', isClaim ? 'font-semibold' : '')}>
                    {score.watcher}
                  </code>
                  <Badge variant={isClaim ? 'repaired' : 'default'}>
                    {isClaim
                      ? 'this repo'
                      : score.watcher === 'status-polling'
                        ? 'the obvious baseline'
                        : 'for comparison'}
                  </Badge>
                </span>
              </TableRowHeader>
              <TableCell className="text-right">
                <Fraction
                  n={score.caught}
                  d={score.totalBreaks}
                  verdict={caughtVerdict(score, block.claim)}
                />
              </TableCell>
              <TableCell className="text-right">
                <Fraction
                  n={score.falseAlarms}
                  d={score.totalOrdinary}
                  verdict={score.falseAlarms === 0 ? 'quiet' : 'bad'}
                />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function caughtVerdict(score: WatcherScore, claim: string): Verdict {
  if (score.caught === 0) return 'bad';
  return score.watcher === claim ? 'good' : 'quiet';
}

/**
 * Every condition, with its score, and what it models tucked into a disclosure.
 *
 * The descriptions stay exact but sit one click down, so a thirteen-row table reads as a table.
 * There is no card around it either: a table already has edges.
 */
function ConditionTable({
  block,
  describes,
}: {
  block: ProofBlock;
  describes: (mutationId: string) => boolean;
}) {
  const watchers = block.report.watchers.map((score) => score.watcher);

  return (
    <Table
      caption="Each staged condition, whether a correct detector must fire on it, and how often each watcher did"
      className="plain-table min-w-[42rem]"
    >
      <TableHeader>
        <TableRow>
          <TableHead scope="col" className="min-w-[19rem]">
            Condition
          </TableHead>
          <TableHead scope="col">Must</TableHead>
          <TableHead scope="col" className="text-right">
            Trials
          </TableHead>
          {watchers.map((name) => (
            <TableHead key={name} scope="col" className="text-right">
              <code>{name}</code>
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {block.report.byMutation.map((breakdown) => (
          <ConditionRow
            key={breakdown.mutationId}
            breakdown={breakdown}
            watchers={watchers}
            describe={describes(breakdown.mutationId)}
          />
        ))}
        <TotalsRow
          label="Breaks caught"
          block={block}
          pick={(score) => [score.caught, score.totalBreaks]}
        />
        <TotalsRow
          label="False alarms"
          block={block}
          pick={(score) => [score.falseAlarms, score.totalOrdinary]}
          last
        />
      </TableBody>
    </Table>
  );
}

function ConditionRow({
  breakdown,
  watchers,
  describe,
}: {
  breakdown: MutationBreakdown;
  watchers: readonly string[];
  describe: boolean;
}) {
  return (
    <TableRow>
      <TableRowHeader className="min-w-[19rem]">
        {!describe ? (
          <code className="text-[0.8125rem] font-semibold">{breakdown.mutationId}</code>
        ) : (
        <Disclosure
          label={`What ${breakdown.mutationId} models`}
          summary={
            <span className="disc-price text-[0.8125rem] font-semibold">
              <code>{breakdown.mutationId}</code>{' '}
              <span className="disc-mark inline-block text-xs">⌄</span>
            </span>
          }
        >
          <p className="max-w-[52ch] font-sans text-xs">{breakdown.description}</p>
        </Disclosure>
        )}
      </TableRowHeader>
      <TableCell className="text-muted-foreground text-xs whitespace-nowrap">
        {breakdown.breaking ? 'fire' : 'stay quiet'}
      </TableCell>
      <TableCell className="tnum text-muted-foreground text-right text-xs">
        {breakdown.trials}
      </TableCell>
      {watchers.map((name) => {
        const fired = breakdown.firedByWatcher[name] ?? 0;
        return (
          <TableCell key={name} className="text-right">
            <Fraction
              n={fired}
              d={breakdown.trials}
              verdict={cellVerdict(fired, breakdown)}
              showPercent={false}
            />
          </TableCell>
        );
      })}
    </TableRow>
  );
}

function cellVerdict(fired: number, breakdown: MutationBreakdown): Verdict {
  if (breakdown.breaking) {
    if (fired === breakdown.trials) return 'good';
    return fired === 0 ? 'bad' : 'quiet';
  }
  return fired === 0 ? 'quiet' : 'bad';
}

function TotalsRow({
  label,
  block,
  pick,
  last,
}: {
  label: string;
  block: ProofBlock;
  pick: (score: WatcherScore) => [number, number];
  last?: boolean;
}) {
  return (
    <TableRow className="totals-row">
      <TableRowHeader className="text-[0.8125rem] font-semibold">{label}</TableRowHeader>
      <TableCell />
      <TableCell />
      {block.report.watchers.map((score) => {
        const [n, d] = pick(score);
        const verdict: Verdict =
          label === 'Breaks caught'
            ? caughtVerdict(score, block.claim)
            : n === 0
              ? 'quiet'
              : 'bad';
        return (
          <TableCell key={score.watcher} className="text-right">
            <Fraction n={n} d={d} verdict={verdict} />
          </TableCell>
        );
      })}
    </TableRow>
  );
}

// ---------------------------------------------------------------------------
// The other half of the number
// ---------------------------------------------------------------------------

/**
 * The misses, named, and read off the table rather than asserted beside it.
 *
 * The red on `0/N caught` is the datum; there is deliberately no card around it.
 */
function BlindSpots({ block }: { block: ProofBlock }) {
  const missed = block.report.byMutation.filter(
    (breakdown) => breakdown.breaking && (breakdown.firedByWatcher[block.claim] ?? 0) === 0,
  );
  if (missed.length === 0) return null;

  const trials = missed.reduce((sum, breakdown) => sum + breakdown.trials, 0);

  return (
    <Band
      sourceKind="Read off"
      source="the table above"
      title="What it does not catch"
      lede={`The ${trials} missed breaks are the ${missed.length} conditions this detector cannot see, both in the catalogue on purpose.`}
    >
      <dl className="grid gap-x-10 gap-y-5 md:grid-cols-2">
        {missed.map((breakdown) => (
          <div key={breakdown.mutationId}>
            <dt className="flex flex-wrap items-baseline gap-2">
              <code className="text-[0.78125rem] font-semibold">{breakdown.mutationId}</code>
              <span className="text-danger-ink tnum text-[0.6875rem] font-semibold">
                0/{breakdown.trials} caught
              </span>
            </dt>
            <dd className="text-muted-foreground mt-1 max-w-[52ch] text-[0.8125rem]">
              {BLIND_SPOTS[breakdown.mutationId] ?? breakdown.description}
            </dd>
          </div>
        ))}
      </dl>

      <Alert className="mt-6">
        <AlertTitle>The repeat is covered now; a partial repeat is not</AlertTitle>
        <AlertDescription>
          <p>
            <code>row-freshness</code> catches the byte-identical repeat in block 3, at a threshold
            of exactly zero movement. A cache serving <em>part</em> of the board slips under it, and
            no threshold above zero has been measured.
          </p>
          <p>
            <code>list-price-captured</code> was declared in writing before any collector existed.
            That evening a real capture returned nineteen complete rows, zero nulls, every price
            100&times; too large, and nothing fired. <a href="/heal">A human caught it.</a>
          </p>
        </AlertDescription>
      </Alert>
    </Band>
  );
}

// ---------------------------------------------------------------------------
// The decision history
// ---------------------------------------------------------------------------

/** How many ledger events a scan of recent decisions holds. A page, not an archive dump. */
const RECENT_DECISIONS = 6;

/**
 * The nights and repairs on record, newest first, read off the committed export.
 *
 * The detector decides things nightly and until now a visitor saw only today. This is not the
 * ledger rendered raw: one line per event, the date, what happened, and how it came out, the same
 * cut the repair page takes when it reduces its own events to a single number each.
 */
function RecentDecisions({ ledger }: { ledger: LedgerView }) {
  const recent = [...ledger.events]
    .sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt))
    .slice(0, RECENT_DECISIONS);

  return (
    <Band
      sourceKind="Committed export"
      source="fixtures/ledger/events.json"
      title="Recent decisions"
      lede={`The last ${recent.length} nights and repairs on record, out of ${ledger.nights} ${
        ledger.nights === 1 ? 'night' : 'nights'
      } and ${ledger.heals} ${ledger.heals === 1 ? 'heal' : 'heals'} in the archive.`}
    >
      <ol className="space-y-3">
        {recent.map((event) => (
          <li
            key={`${event.kind}:${event.collectorId}:${event.recordedAt}`}
            className="flex gap-4"
          >
            <span className="tnum text-muted-foreground w-20 flex-none pt-px font-mono text-xs">
              {event.night}
            </span>
            <p className="min-w-0 text-[0.8125rem]">{describeEvent(event)}</p>
          </li>
        ))}
      </ol>
      <Footnote>
        Exported {ledger.exportedAt}. Nights that land after this export sit in the archive until
        the next deploy carries them.
      </Footnote>
    </Band>
  );
}

/** One line: what the night or the heal did, and how it came out. */
function describeEvent(event: LedgerView['events'][number]): string {
  if (event.kind === 'night') {
    const rows = typeof event.rowCount === 'number' ? `, ${event.rowCount} rows read` : '';
    return event.classification === 'quiet'
      ? `Night watch ran; every check stayed quiet${rows}.`
      : `Night watch ran; classified ${event.classification ?? 'unrecorded'}${rows}.`;
  }
  const idNote =
    event.collectorIdChanged === true ? 'the collector id changed' : 'the collector id held';
  const loads =
    event.pageLoadsBasis === 'measured' && typeof event.pageLoads === 'number'
      ? `, billed ${event.pageLoads} page loads`
      : '';
  return `Heal ran on the ${event.trigger ?? 'unrecorded'} trigger, stopped at gate ${
    event.gate ?? 'unknown'
  }, outcome ${event.outcome ?? 'unrecorded'}${loads}, and ${idNote}.`;
}
