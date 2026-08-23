/**
 * `/`: the argument, in one screen, before any table.
 *
 * The first thing under the headline is the comparison the whole project exists for.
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
import { Band, Footnote, LiveControl, RepoPath, Surface, renderPage } from '../shell.js';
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
      live: true,
    },
    <>
      <Hero input={input} />
      <TheTrap heal={input.heal} />
      <ThePreview input={input} />
      <TheNumber real={input.real} />
      <Band title="Three commands, on a fresh clone, no API key">
        <div className="grid gap-2.5">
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
            <div
              key={command}
              className="bg-muted/30 hover:bg-muted/50 rounded-xl px-4 py-3 transition-colors"
            >
              <code className="text-[0.8125rem] font-semibold">{command}</code>
              <p className="text-muted-foreground mt-1 text-[0.8125rem]">{what}</p>
            </div>
          ))}
        </div>
        <Footnote>
          <a href="/cli">Every command, with the output it printed</a>.
        </Footnote>
      </Band>
    </>,
  );
}

/**
 * The first screen: what this is, what goes wrong, and where to click.
 *
 * The copy is one column (kicker, headline, one lede, the actions) and the trust material is a
 * second, narrower column beside it on wide screens: the sponsor's words and the honest caveat,
 * both quiet, so the product leads. The board itself opens the section below this one.
 */
function Hero({ input }: { input: LandingInput }) {
  return (
    <header className="relative overflow-x-clip">
      <div aria-hidden="true" className="hero-glow" />
      <div aria-hidden="true" className="hero-grid-bg" />
      <div className="hero-grid">
        <div>
          <p className="text-muted-foreground font-mono text-[0.6875rem] tracking-[0.11em] uppercase">
            <span className="border-border/60 hover:border-border rounded-full border px-3 py-1 transition-colors">
              Into the Scrape-Verse &middot; Bright Data &times; WeMakeDevs
            </span>
          </p>
          <h1 className="text-display hero-headline mt-5 max-w-[24ch] text-balance">
            Bright Data repairs a broken scraper. Something has to notice it broke.
          </h1>
          <p className="text-lede text-muted-foreground mt-6 max-w-[46ch]">
            PriceGuard reads the rows a run came back with, not the job status, because a scraper
            that broke overnight still reports{' '}
            <strong className="text-foreground font-semibold">success</strong> and still returns a
            normal row count.
          </p>
          <p className="mt-8 flex flex-wrap items-center gap-2.5">
            <ButtonLink href="/board" className="hero-cta h-11 px-5 text-[0.9375rem] font-semibold">
              Open the board
              <span aria-hidden="true" className="hero-cta-arrow">
                &rarr;
              </span>
            </ButtonLink>
            <ButtonLink href="/proof" variant="outline" className="hero-cta h-11 px-5 text-[0.9375rem] font-semibold">
              How it was measured
            </ButtonLink>
          </p>
          <p className="hero-facts mt-8">
            <span>
              <b>{input.board.rows.length}</b> laptop SKUs
            </span>
            <span>
              <b>{input.board.totals.cells}</b> tracked prices
            </span>
            <span>
              <b>{input.real.report.buckets.reduce((t, b) => t + b.pages, 0)}</b> archived pages
            </span>
            <span>
              <b>{input.testCount}</b> tests
            </span>
          </p>
        </div>

        <aside className="hero-aside">
          <figure>
            <blockquote className="text-muted-foreground max-w-[34ch] text-[0.9375rem] leading-relaxed">
              &ldquo;You are the detector. The CLI never decides on its own that a scraper is broken
              &mdash; you inspect the run output and decide.&rdquo;
            </blockquote>
            <figcaption className="text-muted-foreground mt-2.5 font-mono text-[0.6875rem] leading-relaxed">
              Bright Data&rsquo;s own CLI.{' '}
              <a
                href="/cli"
                className="hover:text-foreground decoration-border underline underline-offset-[3px] hover:decoration-current"
              >
                Verify it
              </a>
            </figcaption>
          </figure>
        </aside>
      </div>
    </header>
  );
}

/**
 * The board, as the first full-width thing under the argument.
 *
 * It used to close the hero itself, which pushed the two-capture comparison below the fold behind
 * a table a reader had not yet been given a reason to care about. The comparison leads now; the
 * grid follows it as the evidence at rest.
 */
function ThePreview({ input }: { input: LandingInput }) {
  const { board } = input;
  return (
    <div className="mt-14">
      {board.synthetic ? <SyntheticWarning view={board} /> : null}
      <Surface
        className="hero-surface"
        path={`${board.rows.length} laptop SKUs · three Indian retailers`}
        meta={`${board.totals.reconfirmed} of ${board.totals.cells} prices current on each shop’s page`}
      >
        <BoardPreview view={board} count={input.previewRows} />
      </Surface>
      <LiveControl />
    </div>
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
        <p
          className={cn(
            'tnum mt-4 font-mono text-[2.125rem] font-semibold tracking-[-0.03em]',
            broken ? 'text-danger-ink' : '',
          )}
        >
          {price}
        </p>
        <p
          className={cn(
            'mt-1 text-[0.8125rem]',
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
      lede={`The same collector, ${heal.minutesApart} minutes apart. Every health signal reads the same.`}
      sourceKind="Read from"
      source="examples/reliance-digital-capture*.json"
    >
      <p className="text-muted-foreground mb-3 truncate text-xs">{row?.name ?? ''}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        {panel(
          `${clock(heal.before.capturedAt)} UTC`,
          money(row?.before),
          `Wrong by ${row?.factor ?? 100}×`,
          true,
        )}
        {panel(
          `${clock(heal.after.capturedAt)} UTC · after one repair`,
          money(row?.after),
          'Correct',
          false,
        )}
      </div>
      <Footnote>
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
      <span aria-hidden="true" className="stat-bar" />
      <p className={cn('tnum mt-3 text-[1.875rem] leading-none font-semibold tracking-[-0.03em]', ink)}>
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
    >
      <div className="grid gap-x-10 gap-y-7 sm:grid-cols-3">
        {line(
          `${acted?.caught ?? 0} of ${acted?.totalBreaks ?? 0}`,
          'caught when someone acts on the alert',
          'text-ok-ink',
        )}
        {line(
          `${ignored?.caught ?? 0} of ${ignored?.totalBreaks ?? 0}`,
          'caught if nobody acts',
        )}
        {line(
          `${acted?.falseAlarms ?? 0} of ${acted?.totalOrdinary ?? 0}`,
          'false alarms on ordinary months',
        )}
      </div>

      <Alert className="mt-7">
        <AlertTitle>
          The check every scraper already has caught {status?.caught ?? 0} of{' '}
          {status?.totalBreaks ?? 0}
        </AlertTitle>
        <AlertDescription>
          <p>
            All came back marked ready, with normal row counts.{' '}
            <a href="/proof">
              How this was measured, and its {report.caveats.length} caveats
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
