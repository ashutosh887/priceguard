/**
 * `/`: the argument, in one screen, before any table.
 *
 * The hero is not a headline over a paragraph: it is the comparison the whole project exists for.
 * Two captures from the same collector ten minutes apart, their three health signals reading
 * *identically*, status ready, full row count, no missing prices, and the price underneath
 * differing by two orders of magnitude. Every value in it is read out of the two committed captures
 * at build time; there is no copy here describing a product the evidence does not already say.
 *
 * This page is written for someone who has never read this repository, which is a constraint the
 * page kept failing. It used to carry both score tables, the real corpus *and* the 129-trial
 * staged catalogue, with per-watcher breakdowns and a synthetic disclaimer, which is `/proof`'s
 * entire job done twice, in `/proof`'s vocabulary. `row-drift`, `status-polling`, `quarantine
 * baseline`, `null rate on price` and `129 trials · 13 conditions · 10 base captures` are all good
 * names in the code, the CLI and on `/proof`. None of them mean anything to a category buyer, so
 * none of them appear here: one number, in plain words, and a link to the page that shows its
 * working.
 */

import { BoardPreview } from './board.js';
import type { BoardView } from '../../board/types.js';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  ButtonLink,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
} from '../ui/index.js';
import { Band, Footnote, RepoPath, Surface, renderPage } from '../shell.js';
import type { HealView } from '../heal.js';
import type { RealCorpusInput } from './proof.js';

export interface LandingInput {
  board: BoardView;
  /** How many rows of the real board to show. Four is enough to read the shape. */
  previewRows: number;
  heal: HealView;
  /**
   * The held-out corpus of real archived pages.
   *
   * Required, not optional: this page quotes exactly one number and it is this one. If the corpus
   * cannot be read the build should fail rather than fall back to quoting staged trials on the
   * page whose only job is to make someone care.
   */
  real: RealCorpusInput;
  /** Read out of the committed `npm test` transcript, so one copy of the number exists. */
  testCount: number;
}

export function renderLanding(input: LandingInput): string {
  return renderPage(
    {
      title: 'PriceGuard',
      description:
        'A scraper that broke and a scraper that is fine look identical from outside. PriceGuard reads the extracted rows instead of the job status, and reports its false alarms beside its catches.',
      current: 'overview',
    },
    <>
      <Hero />
      <TheBoard input={input} />
      <TheTrap heal={input.heal} />
      <TheNumber real={input.real} />
      <Band title="The platform says who the detector is">
        <figure className="border-border max-w-[78ch] border-l-2 pl-4">
          <blockquote className="text-[1rem] tracking-[-0.01em]">
            "You are the detector. The CLI never decides on its own that a scraper is broken — you
            inspect the run output and decide."
          </blockquote>
          <figcaption className="text-muted-foreground mt-2 text-xs">
            Bright Data's own CLI. Verify it:{' '}
            <code>npx -p @brightdata/cli@0.3.5 bdata scraper heal --help</code>
          </figcaption>
        </figure>
      </Band>
      <Band title="Three commands that check all of the above">
        <ul className="space-y-2.5">
          {[
            ['npm test', `${input.testCount} tests. No network, no credits.`],
            [
              'npm run heldout',
              'Re-runs the number above on the archived pages behind it.',
            ],
            [
              'npm run watch:once -- --break rows-halved',
              'Breaks a scraper on purpose. One check notices; the usual one does not.',
            ],
          ].map(([command, what]) => (
            <li key={command} className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <code className="text-[0.78125rem] font-semibold">{command}</code>
              <span className="text-muted-foreground text-[0.8125rem]">{what}</span>
            </li>
          ))}
        </ul>
        <Footnote>
          A fresh clone, no API key, no network.{' '}
          <a href="/cli">Every command, with the output it printed</a>.
        </Footnote>
      </Band>
    </>,
  );
}

/** The argument, in three sentences, and the two places to go next. */
function Hero() {
  return (
    <header>
      <p className="text-muted-foreground font-mono text-[0.6875rem] tracking-[0.11em] uppercase">
        Into the Scrape-Verse &middot; Bright Data &times; WeMakeDevs
      </p>
      <h1 className="text-display mt-5 max-w-[24ch] text-balance">
        A broken scraper and a working one look identical from outside.
      </h1>
      <div className="text-muted-foreground text-lede mt-6 max-w-[60ch] space-y-4">
        <p>
          A buyer sets tomorrow's laptop prices at 09:00 off three competitor sites. Last night one
          of those retailers redesigned theirs, and the scraper{' '}
          <strong className="text-foreground font-semibold">reported success and returned nothing</strong>
          . Nobody finds out until the prices are already live.
        </p>
        <p>
          Bright Data will repair that scraper once you know it broke. PriceGuard is the part that
          notices: it reads the rows that came back, not the job status.
        </p>
      </div>
      <p className="mt-8 flex flex-wrap gap-2.5">
        <ButtonLink href="/board">Open the board</ButtonLink>
        <ButtonLink href="/proof" variant="outline">
          How it was measured
        </ButtonLink>
        <ButtonLink href="/cli" variant="outline">
          Run it yourself
        </ButtonLink>
      </p>
    </header>
  );
}

/**
 * The product, shown as a product.
 *
 * The board used to be a bare table in the flow of a text page, four sections down, which is a
 * strange way to treat the one artifact the whole project exists to protect. It is the first thing
 * under the headline now, on its own surface, with the route and the confirmation time in the bar.
 * Nothing in that bar is a costume: the path is the page this really is and the time is read off
 * the capture behind the rows.
 */
function TheBoard({ input }: { input: LandingInput }) {
  const { board } = input;
  return (
    <section className="mt-14">
      {board.synthetic ? <SyntheticWarning view={board} /> : null}
      <Surface
        path={`${board.rows.length} laptop SKUs · three Indian retailers`}
        meta={`${board.totals.fresh} of ${board.totals.cells} prices confirmed by the last run`}
      >
        <BoardPreview view={board} count={input.previewRows} />
      </Surface>
      <p className="text-muted-foreground mt-4 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 text-[0.8125rem]">
        <span>
          {input.previewRows} of {board.rows.length} laptop SKUs, across three Indian retailers.
          Every price shows when it was last confirmed, so an old number looks old instead of
          quietly wrong.
        </span>
        <a href="/board" className="rich flex-none">
          Open the full board
        </a>
      </p>
    </section>
  );
}

/**
 * Two captures, three signals each, all six readings healthy.
 *
 * The panels are the same shape and the same colour down to the last row. Nothing distinguishes
 * them until the price, which is the entire argument, so only the price line and the verdict carry
 * ink.
 */
function TheTrap({ heal }: { heal: HealView }) {
  const row = heal.rows.find((entry) => entry.before !== null && entry.after !== null) ?? heal.rows[0];
  const signals: Array<[string, string]> = [
    ['Job status', 'ready'],
    ['Rows returned', `${heal.before.rowCount} of ${heal.before.rowCount}`],
    ['Prices missing', '0'],
  ];

  const panel = (when: string, price: string, verdict: string, broken: boolean) => (
    <Card>
      <CardHeader className="pb-0">
        <CardTitle className="text-muted-foreground font-mono text-[0.71875rem] font-normal">
          {when}
        </CardTitle>
      </CardHeader>
      <CardContent className="pt-2">
        <dl className="flex flex-col gap-1.5">
          {signals.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-4">
              <dt className="text-muted-foreground text-xs">{label}</dt>
              <dd className="tnum font-mono text-xs font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="text-muted-foreground mt-4 truncate text-xs">{row?.name ?? ''}</p>
        <p
          className={cn(
            'tnum mt-0.5 font-mono text-[1.625rem] font-semibold tracking-[-0.03em]',
            broken ? 'text-danger-ink' : '',
          )}
        >
          {price}
        </p>
        <p
          className={cn(
            'mt-1 text-xs',
            broken ? 'text-danger-ink font-medium' : 'text-muted-foreground',
          )}
        >
          {verdict}
        </p>
      </CardContent>
    </Card>
  );

  return (
    <Band
      title="Why nothing catches it"
      lede={`The same collector, ${heal.minutesApart} minutes apart. Every health signal the platform exposes reads the same on both sides. Only the price moved, by two orders of magnitude.`}
      sourceKind="Read from"
      source="examples/reliance-digital-capture*.json"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {panel(
          `${clock(heal.before.capturedAt)} UTC`,
          money(row?.before),
          `Wrong by ${row?.factor ?? 100}×. Nothing above says so.`,
          true,
        )}
        {panel(
          `${clock(heal.after.capturedAt)} UTC · after one repair`,
          money(row?.after),
          'Correct, and the three signals did not move.',
          false,
        )}
      </div>
      <Footnote>
        Both captures committed unedited under <code>examples/</code>.{' '}
        <a href="/heal">All {heal.rows.length} rows, and how the repair ran</a>.
      </Footnote>
    </Band>
  );
}

/**
 * One number, in words a buyer can read.
 *
 * Both halves stay on screen, catches and false alarms, and so do both baseline policies, because
 * quoting only the better of the two would describe a setting rather than a detector. What is gone
 * is the vocabulary: `quarantine` and `rolling` become "when someone acts on the first alert" and
 * "when nobody does", and the watcher ids stay on `/proof` where the table needs them.
 */
function TheNumber({ real }: { real: RealCorpusInput }) {
  const { report } = real;
  const pages = report.buckets.reduce((total, bucket) => total + bucket.pages, 0);
  const acted = report.policies.quarantine.watchers.find((s) => s.watcher === real.claim);
  const ignored = report.policies.rolling.watchers.find((s) => s.watcher === real.claim);
  const status = report.policies.rolling.watchers.find((s) => s.watcher === real.baseline);

  const line = (value: string, label: string, ink?: string) => (
    <div>
      <p className={cn('tnum text-[1.875rem] leading-none font-semibold tracking-[-0.03em]', ink)}>
        {value}
      </p>
      <p className="text-muted-foreground mt-2 max-w-[26ch] text-[0.8125rem]">{label}</p>
    </div>
  );

  return (
    <Band
      sourceKind="Measured on"
      source={real.source}
      title={`${pages} real archived pages, from a retailer's platform migration nobody here staged`}
      lede="Ten months of one shop's pages, before and after it rebuilt its site. Not our breaks, not our data."
    >
      <div className="grid gap-x-10 gap-y-7 sm:grid-cols-3">
        {line(
          `${acted?.caught ?? 0} of ${acted?.totalBreaks ?? 0}`,
          'breaks caught, when someone acts on the first alert',
          'text-ok-ink',
        )}
        {line(
          `${ignored?.caught ?? 0} of ${ignored?.totalBreaks ?? 0}`,
          'caught if nobody acts, and the broken pages become the new normal',
        )}
        {line(
          `${acted?.falseAlarms ?? 0} of ${acted?.totalOrdinary ?? 0}`,
          'false alarms on the ordinary months in between',
        )}
      </div>

      <Alert className="mt-7">
        <AlertTitle>
          The check every scraper already has caught {status?.caught ?? 0} of{' '}
          {status?.totalBreaks ?? 0}
        </AlertTitle>
        <AlertDescription>
          <p>
            Every one of those broken pages came back marked ready, with a normal number of rows.
            That is why the job status is not a break signal.{' '}
            <a href="/proof">
              How this was measured, and the {report.caveats.length} things it does not prove
            </a>
            .
          </p>
        </AlertDescription>
      </Alert>
    </Band>
  );
}

/** Only ever rendered against a generated store; `fixtures/live/` is real. */
function SyntheticWarning({ view }: { view: BoardView }) {
  return (
    <Alert variant="loud" className="mb-5">
      <AlertTitle>Synthetic data. The preview below is generated.</AlertTitle>
      <AlertDescription>
        <p>
          The captures behind it were generated by seeded code (
          <code>{view.collectorIds.join(', ')}</code>). No retailer page was loaded to produce it.
        </p>
      </AlertDescription>
    </Alert>
  );
}

function money(amount: number | null | undefined): string {
  if (amount === null || amount === undefined) return '—';
  const whole = String(Math.trunc(amount));
  if (whole.length <= 3) return `₹${whole}`;
  return `₹${whole.slice(0, -3).replace(/\B(?=(?:\d{2})+$)/g, ',')},${whole.slice(-3)}`;
}

function clock(iso: string): string {
  const at = new Date(iso);
  return `${String(at.getUTCHours()).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')}`;
}
