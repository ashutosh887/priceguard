/**
 * `/proof` — the measurement, rendered from the harness rather than transcribed from it.
 *
 * Every number is the return value of `replay()`, computed during the build by `src/cli/site.ts`
 * with the same watchers, catalogue and seed that `npm run replay` uses. The synthetic warning is
 * drawn from `report.corpus`, so it cannot be forgotten either.
 *
 * The page is ordered by how much a number is worth. A held-out corpus of real archived pages is
 * the headline; the 130-trial synthetic catalogue is a clearly labelled second block that shows the
 * harness works and nothing more. Blocks are never merged: a signal registered later must not
 * quietly improve an earlier claim, so each carries its own denominators.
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
import {
  Band,
  Banner,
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
 * denominator is small and honestly small — but a real number over ten breaks outranks a synthetic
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
}

/**
 * What a missed break means, keyed by the condition that models it.
 *
 * Only rendered for conditions the claimed watcher actually scored zero on, read off the report. A
 * blind spot that stopped being one would disappear from this list by itself.
 */
const BLIND_SPOTS: Readonly<Record<string, string>> = {
  'list-price-captured':
    'Wrong but plausible values and no nulls to count — nothing for a null-rate rule to measure. Catching it needs a value-plausibility statistic, which is block 2.',
  'stale-repeat':
    'Rows byte-identical to last night, served with HTTP 200 — indistinguishable from a quiet night to a watcher that only sees (snapshot, baseline statistics). Catching it needs the prior rows, not a summary of them: block 3 does, and catches every one. The number above is unchanged because block 1 is frozen.',
};

export function renderProof(input: ProofPageInput): string {
  const synthetic = input.blocks.some((block) => block.report.corpus !== 'real');
  const first = input.blocks[0];

  return renderPage(
    {
      title: synthetic ? 'SYNTHETIC — the measurement' : 'The measurement',
      description:
        'Row-drift detection measured against status polling over staged breaks: breaks caught and false alarms, always reported together.',
      current: 'proof',
      banner: synthetic ? <SyntheticBanner blocks={input.blocks} /> : undefined,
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
          Real archived pages first, staged breaks second. Both halves of every score are always on
          screen together.
        </p>
      </PageHead>

      {input.real === undefined ? null : <RealBlock real={input.real} />}

      {input.blocks.map((block) => (
        <Block key={block.kicker} block={block} secondary={input.real !== undefined} />
      ))}

      {first === undefined ? null : <BlindSpots block={first} />}

      <Band
        sourceKind="Enforced by"
        source={input.command}
        title="The measurement is a build gate"
        lede="Not a screenshot: every block above fails the build if its signal stops beating the watchers that came before it, or exceeds a 10% false-alarm ceiling."
      >
        <Alert>
          <AlertTitle>One command, about a second, no API key and no network</AlertTitle>
          <AlertDescription>
            <p>
              The fixtures it replays are committed.{' '}
              <a href="/cli">Every command in the repo, with the output it printed</a>.
            </p>
          </AlertDescription>
        </Alert>
      </Band>
    </>,
  );
}

function SyntheticBanner({ blocks }: { blocks: readonly ProofBlock[] }) {
  const collectors = [...new Set(blocks.flatMap((block) => block.report.baseCollectorIds))].join(', ');
  const bases = blocks[0]?.report.baseSnapshotIds.length ?? 0;

  return (
    <Banner title="Synthetic corpus — these numbers are not measured evidence">
      All {bases} base captures under the tables below were generated by seeded code (collector{' '}
      <code>{collectors}</code>). <strong>No web page was loaded to produce any of it.</strong> They
      show the harness runs and is reproducible; they say nothing about real pages and must not be
      quoted as a result. Four real captures exist — <a href="/heal">see the repair</a> — but four
      nights is not a baseline.
    </Banner>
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
      lede="The only evidence on this page that is about the web. Small denominator, honestly small."
      aside={<Badge variant="repaired">real corpus</Badge>}
    >
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Policy
          title="Rolling baseline"
          note="What ships today: the last few captures, whatever they contain."
          claim={rolling}
          claimName={real.claim}
          baseline={statusRolling}
          baselineName={real.baseline}
          result={report.policies.rolling}
          variant="limit"
        />
        <Policy
          title="Quarantine baseline"
          note="Suspect captures are kept out of the baseline they would otherwise poison."
          claim={quarantine}
          claimName={real.claim}
          result={report.policies.quarantine}
          variant="claim"
        />
      </div>

      <Alert variant="limit" className="mt-4">
        <AlertTitle>The gap between those two columns is the finding</AlertTitle>
        <AlertDescription>
          <p>
            Same pages, same detector, same threshold. Only the baseline differs: under the rolling
            window the broken months walk into it, its own null rate rises to match them, and the
            detector goes quiet part way through. A catch rate quoted without naming its policy
            describes a configuration, not a detector.
          </p>
          <p>
            <code>{real.baseline}</code> caught {statusRolling?.caught ?? 0} of{' '}
            {statusRolling?.totalBreaks ?? 0}: every one of these captures returned HTTP 200,
            status <code>ready</code>.
          </p>
        </AlertDescription>
      </Alert>

      <div className="mt-4">
        <Card className="overflow-hidden">
          <CardHeader>
            <CardTitle>
              Every caveat this number is quoted with ({report.caveats.length})
            </CardTitle>
            <CardDescription>
              Reproduce it: <code>{real.command}</code> &middot; gate {report.gate.status}
            </CardDescription>
          </CardHeader>
          <ul>
            {report.caveats.map((caveat, index) => (
              <li key={caveat.id} className={cn('px-4 py-2.5', index === 0 ? '' : 'border-t')}>
                <Disclosure
                  label={`Caveat ${caveat.id}: ${caveat.label}`}
                  summary={
                    <span className="disc-price flex flex-wrap items-baseline gap-2 text-[0.8125rem]">
                      <code className="text-muted-foreground text-[0.6875rem] uppercase">
                        {caveat.id}
                      </code>
                      <span className="font-medium">{caveat.label}</span>
                      <span className="disc-mark inline-block text-xs">⌄</span>
                    </span>
                  }
                >
                  <p className="max-w-[86ch] font-sans text-xs">{caveat.text}</p>
                </Disclosure>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </Band>
  );
}

/** One baseline policy's score, with the two facts that make it comparable to the other. */
function Policy({
  title,
  note,
  claim,
  claimName,
  baseline,
  baselineName,
  result,
  variant,
}: {
  title: string;
  note: string;
  claim: WatcherScore | undefined;
  claimName: string;
  baseline?: WatcherScore | undefined;
  baselineName?: string | undefined;
  result: HeldOutReport['policies']['rolling'];
  variant: 'limit' | 'claim';
}) {
  return (
    <Card className={variant === 'claim' ? 'rail-ok-ink' : 'rail-danger-ink'}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>
          window {result.window} &middot; {result.scoredSteps} scored, {result.coldStartSteps} cold
          start
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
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
      <CardFooter className="font-mono text-[0.6875rem]">
        first detection {result.firstDetection[claimName] ?? 'never'}
      </CardFooter>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// The synthetic blocks
// ---------------------------------------------------------------------------

function Block({ block, secondary }: { block: ProofBlock; secondary: boolean }) {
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
      <Scoreboard block={block} />
      <div className="mt-4">
        <ConditionTable block={block} />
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

/** One card per watcher: the claim, and the cost of the claim, in that order. */
function Scoreboard({ block }: { block: ProofBlock }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {block.report.watchers.map((score) => {
        const isClaim = score.watcher === block.claim;
        return (
          <Card key={score.watcher} className={isClaim ? 'rail-ok-ink' : ''}>
            <CardHeader>
              <CardTitle>
                <code>{score.watcher}</code>
              </CardTitle>
              <Badge variant={isClaim ? 'repaired' : 'default'}>
                {isClaim
                  ? 'this repo'
                  : score.watcher === 'status-polling'
                    ? 'the obvious baseline'
                    : 'for comparison'}
              </Badge>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <ScoreLine label="Breaks caught">
                <Fraction
                  n={score.caught}
                  d={score.totalBreaks}
                  size="lg"
                  verdict={caughtVerdict(score, block.claim)}
                />
              </ScoreLine>
              <ScoreLine label="False alarms on ordinary days">
                <Fraction
                  n={score.falseAlarms}
                  d={score.totalOrdinary}
                  verdict={score.falseAlarms === 0 ? 'quiet' : 'bad'}
                />
              </ScoreLine>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

function caughtVerdict(score: WatcherScore, claim: string): Verdict {
  if (score.caught === 0) return 'bad';
  return score.watcher === claim ? 'good' : 'quiet';
}

/**
 * Every condition, with its score — and what it models tucked into a disclosure.
 *
 * The description used to sit on the row and made a thirteen-row table read like a page of prose.
 * It is still there, still exact, one keystroke away, and the table is now scannable.
 */
function ConditionTable({ block }: { block: ProofBlock }) {
  const watchers = block.report.watchers.map((score) => score.watcher);

  return (
    <Card className="overflow-hidden">
      <Table
        caption={`Each staged condition, whether a correct detector must fire on it, and how often each watcher did`}
        className="min-w-[42rem]"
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
            <ConditionRow key={breakdown.mutationId} breakdown={breakdown} watchers={watchers} />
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
    </Card>
  );
}

function ConditionRow({
  breakdown,
  watchers,
}: {
  breakdown: MutationBreakdown;
  watchers: readonly string[];
}) {
  return (
    <TableRow>
      <TableRowHeader
        className={cn('min-w-[19rem]', breakdown.breaking ? 'rail-danger-ink' : 'rail-border')}
      >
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
    <TableRow className={cn('bg-muted/55', last ? '[&>*]:border-b-0' : '')}>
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

/** The misses, named — and read off the table rather than asserted beside it. */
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
      lede={`The ${trials} missed breaks are not scattered: they are the ${missed.length} conditions this detector structurally cannot see, both in the catalogue on purpose.`}
    >
      <div className="grid gap-4 md:grid-cols-2">
        {missed.map((breakdown) => (
          <Card key={breakdown.mutationId} className="rail-danger-ink px-4 py-3.5">
            <p className="flex flex-wrap items-baseline gap-2">
              <code className="text-[0.78125rem] font-semibold">{breakdown.mutationId}</code>
              <span className="text-danger-ink text-[0.6875rem] font-semibold">
                0/{breakdown.trials} caught
              </span>
            </p>
            <p className="text-muted-foreground mt-1.5 text-[0.8125rem]">
              {BLIND_SPOTS[breakdown.mutationId] ?? breakdown.description}
            </p>
          </Card>
        ))}
      </div>
      <Alert variant="limit" className="mt-4">
        <AlertTitle>The repeat is covered now; a partial repeat is not</AlertTitle>
        <AlertDescription>
          <p>
            <code>row-freshness</code> catches the byte-identical repeat in block 3, on a threshold
            of exactly zero movement. A cache serving <em>part</em> of the board moves enough to slip
            under it. Declared limit, not solved problem: no threshold above zero has been measured
            against a false-alarm rate, so none is claimed.
          </p>
        </AlertDescription>
      </Alert>

      <Alert variant="limit" className="mt-4">
        <AlertTitle>The blind spot showed up in real data the evening it was declared</AlertTitle>
        <AlertDescription>
          <p>
            <code>list-price-captured</code> was declared in writing before any collector existed.
            That evening a real capture returned nineteen complete rows, zero nulls, every price
            100&times; too large, and nothing fired — a human caught it by comparison.{' '}
            <a href="/heal">That is the repair page.</a> A declared blind spot buys you minutes of
            recognition, not detection.
          </p>
        </AlertDescription>
      </Alert>
    </Band>
  );
}
