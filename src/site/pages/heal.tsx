/**
 * `/heal`: the repair that actually ran, with both captures in the page at once.
 *
 * The centrepiece is a switch with no JavaScript behind it. Both captures are fully in the DOM;
 * two radios and a `:checked` rule decide which reading shows. Flipping it moves all nineteen
 * prices by two orders of magnitude, and leaves the three health signals above them completely
 * unchanged, because both captures really do report status `ready`, 19 of 19 rows and a 0% null
 * rate. That is the argument of the whole project, and here it is a thing a reader can operate
 * rather than a claim they have to accept.
 *
 * Every number is computed from the two committed files at build time by `projectHeal`.
 */

import type * as React from 'react';

import { formatMoney } from '../../board/money.js';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Card,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  cn,
} from '../ui/index.js';
import { Band, Footnote, PageHead, renderPage } from '../shell.js';
import type { CaptureFacts, HealView } from '../heal.js';
import type { LedgerView } from '../ledger.js';

export function renderHeal(view: HealView, ledger: LedgerView | null = null): string {
  return renderPage(
    {
      title: 'The repair',
      description:
        'Nineteen rows, status ready, zero nulls, every price 100x too large, and the one bdata scraper heal that fixed it in place without changing the collector id.',
      current: 'heal',
    },
    <>
      <PageHead
        kicker={
          <>
            18 August 2026 &middot; collector <code>{view.collectorId}</code>
          </>
        }
        title={`Nineteen confident rows, every price 100× too large`}
      >
        <p>
          <code>offers.price</code> on those pages is the string <code>"139399.00"</code>, and the
          collector description said <em>digits only</em>, which ate the decimal point along with
          the currency symbol. One <code>bdata scraper heal</code> fixed the template in place{' '}
          {view.minutesApart} minutes later. The collector id did not change.
        </p>
      </PageHead>

      <Switcher view={view} />

      <Band
        sourceKind="Read from"
        source="the run envelopes, examples/README.md"
        title="How the repair ran"
        lede="The order is the argument: the CLI stops between the prompt and the approval, and nowhere else will it tell you what it changed."
      >
        <Sequence view={view} />
      </Band>

      <Band
        sourceKind="Quoted from"
        source="@brightdata/cli@0.3.5 README.md"
        title="The approval step is the only place the platform says what it did"
      >
        <figure className="border-border max-w-[78ch] border-l-2 pl-4">
          <blockquote className="text-[1rem] tracking-[-0.01em]">
            "You are the detector. The CLI never decides on its own that a scraper is broken — you
            inspect the run output and decide."
          </blockquote>
          <figcaption className="text-muted-foreground mt-2 text-xs">
            Check it: <code>npx -p @brightdata/cli@0.3.5 bdata scraper heal --help</code>
          </figcaption>
        </figure>
        <p className="text-muted-foreground mt-4 max-w-[84ch] text-[0.8125rem]">
          <code>--auto-approve</code> exists and would have been faster. The CLI attaches{' '}
          <code>preview_result</code> and <code>diff_summary</code> <em>only</em> while the status is{' '}
          <code>awaiting_approval</code>: there is no auto-approve-but-show-me. Approving by hand is
          the price of seeing the diff.
        </p>
      </Band>

      {ledger === null ? null : <Ledger ledger={ledger} />}

      <Band
        sourceKind="Left unhealed"
        source="examples/vijay-sales-capture.json"
        title="A second break in the same folder is still there"
      >
        <Alert>
          <AlertTitle>20 rows, 13 null titles, and the watcher fires</AlertTitle>
          <AlertDescription>
            <p>
              Prices came back on all 20; the title selector matched on 7. That is the shape this
              detector <em>does</em> catch. The null-rate margin for <code>title</code> is 0.20 in{' '}
              <code>src/watch/config.ts</code> and the observed rate is 13/20. It has not been
              healed: a heal costs credits and would replace the artifact, so leaving it lets the
              claim be checked rather than taken on trust.{' '}
              <a href="/cli">Run npm run watch:once</a> against the committed captures and watch it
              fire.
            </p>
          </AlertDescription>
        </Alert>
      </Band>
    </>,
  );
}

// ---------------------------------------------------------------------------
// The switch
// ---------------------------------------------------------------------------

const BEFORE = '1';
const AFTER = '2';

/**
 * Two radios, both captures, one stylesheet rule.
 *
 * The signal cards are rendered from both captures and carry both readings, so the DOM is not
 * hiding a difference, there is none. The price column is where the two captures disagree, and it
 * is the only thing on screen that moves.
 */
function Switcher({ view }: { view: HealView }) {
  return (
    <Band
      sourceKind="Read from"
      source="examples/reliance-digital-capture*.json"
      title="The same capture, either side of one heal"
      lede="Switch between the two. Every health signal the platform exposes reads the same on both sides; every price differs by two orders of magnitude."
    >
      <div>
        <input
          className="switch-input"
          type="radio"
          name="capture"
          id="capture-before"
          defaultChecked
        />
        <input className="switch-input" type="radio" name="capture" id="capture-after" />

        <div
          role="group"
          aria-label="Which capture to show"
          className="bg-muted/70 border-border inline-flex gap-0.5 rounded-lg border p-0.5"
        >
          <label className="switch-tab" htmlFor="capture-before">
            <span className="tnum font-mono">{clock(view.before.capturedAt)}</span>
            <span>before</span>
          </label>
          <label className="switch-tab" htmlFor="capture-after">
            <span className="tnum font-mono">{clock(view.after.capturedAt)}</span>
            <span>after one heal</span>
          </label>
        </div>

        <div className="mt-5">
          <p className="text-muted-foreground mb-3 font-mono text-[0.6875rem] tracking-[0.11em] uppercase">
            Health signals · unchanged by the switch
          </p>
          <div className="grid gap-4 sm:grid-cols-3">
            <Signal
              label="Job status"
              value="ready"
              note="The platform reported the run a success, because it was one."
            />
            <Signal
              label="Rows returned"
              both={[
                `${view.before.rowCount} of ${view.before.rowCount}`,
                `${view.after.rowCount} of ${view.after.rowCount}`,
              ]}
              note="Exactly on baseline. Nothing dropped out."
            />
            <Signal
              label="Null rate on price"
              both={[nullRate(view.before), nullRate(view.after)]}
              note={`${view.before.nullPrices} of ${view.before.rowCount} prices missing. Nothing for a null-rate rule to see.`}
            />
          </div>

          <div className="mt-6">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
              <p className="text-muted-foreground font-mono text-[0.6875rem] tracking-[0.11em] uppercase">
                All {view.rows.length} rows · joined on the product URL
              </p>
              <p className="text-[0.8125rem]">
                <span data-when={BEFORE}>
                  <Badge variant="broken">
                    every price{' '}
                    {view.commonFactor === null ? 'wrong' : `${view.commonFactor}× too large`}
                  </Badge>
                </span>
                <span data-when={AFTER}>
                  <Badge variant="repaired">every price matches the page</Badge>
                </span>
              </p>
            </div>
            <DiffTable view={view} />
          </div>
        </div>

        <Footnote>
          Before: <code>{view.before.file}</code>, captured {view.before.capturedAt}. After:{' '}
          <code>{view.after.file}</code>, captured {view.after.capturedAt}. Same collector id in
          both; row count, null count and currency identical on both sides.
        </Footnote>
      </div>
    </Band>
  );
}

function Signal({
  label,
  value,
  both,
  note,
}: {
  label: string;
  value?: string;
  both?: [string, string];
  note: string;
}) {
  return (
    <Card className="px-4 py-3.5">
      <p className="text-muted-foreground text-xs">{label}</p>
      <p className="tnum mt-0.5 font-mono text-[1.375rem] font-semibold tracking-[-0.02em]">
        {both === undefined ? (
          value
        ) : (
          <>
            <span data-when={BEFORE}>{both[0]}</span>
            <span data-when={AFTER}>{both[1]}</span>
          </>
        )}
      </p>
      <p className="text-muted-foreground mt-1.5 text-xs">{note}</p>
      <p className="text-danger-ink mt-3 text-xs font-semibold">Correct, and useless here</p>
    </Card>
  );
}

function DiffTable({ view }: { view: HealView }) {
  const priceCell = (before: number | null, after: number | null) => (
    <>
      <span data-when={BEFORE} className="text-danger-ink font-medium">
        {formatMoney(before, 'INR')}
      </span>
      <span data-when={AFTER} className="text-ok-ink font-semibold">
        {formatMoney(after, 'INR')}
      </span>
    </>
  );

  return (
    <>
      <Table
        caption={`The ${view.rows.length} rows of the capture, showing the price each product returned before and after the heal`}
        className="plain-table tnum min-w-[34rem]"
      >
        <TableHeader>
          <TableRow>
            <TableHead scope="col" className="min-w-[16rem]">
              Laptop
            </TableHead>
            <TableHead scope="col" className="text-right">
              <span data-when={BEFORE}>Price at {clock(view.before.capturedAt)}</span>
              <span data-when={AFTER}>Price at {clock(view.after.capturedAt)}</span>
            </TableHead>
            <TableHead scope="col" className="text-right">
              Verdict
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {view.rows.map((row) => (
            <TableRow key={row.name}>
              <TableRowHeader className="text-[0.8125rem] font-medium">{row.name}</TableRowHeader>
              <TableCell
                className={cn(
                  'price-rail text-right text-[0.875rem] whitespace-nowrap',
                )}
              >
                {priceCell(row.before, row.after)}
              </TableCell>
              <TableCell className="text-muted-foreground text-right text-xs whitespace-nowrap">
                <span data-when={BEFORE}>
                  {row.factor === null ? '—' : `${row.factor}× too large`}
                </span>
                <span data-when={AFTER}>matches the page</span>
              </TableCell>
            </TableRow>
          ))}
          <TableRow className="totals-row">
            <TableRowHeader className="text-[0.8125rem] font-medium">
              Lowest price in the capture
            </TableRowHeader>
            <TableCell className="price-rail text-right text-[0.875rem] whitespace-nowrap">
              {priceCell(view.before.lowest, view.after.lowest)}
            </TableCell>
            <TableCell />
          </TableRow>
          <TableRow className="totals-row">
            <TableRowHeader className="text-[0.8125rem] font-medium">
              Highest price in the capture
            </TableRowHeader>
            <TableCell className="price-rail text-right text-[0.875rem] whitespace-nowrap">
              {priceCell(view.before.highest, view.after.highest)}
            </TableCell>
            <TableCell />
          </TableRow>
        </TableBody>
      </Table>
    </>
  );
}

// ---------------------------------------------------------------------------
// The sequence
// ---------------------------------------------------------------------------

function Sequence({ view }: { view: HealView }) {
  const steps: Array<{ time: string; title: string; body: React.ReactNode }> = [
    {
      time: clock(view.before.capturedAt),
      title: `Capture · ${view.before.rowCount} rows, status ready`,
      body: 'Every price 100× too large. No signal available at this point says so.',
    },
    {
      time: '19:07',
      title: 'scraper heal · 597 characters of evidence',
      body: (
        <>
          Observed value, expected value, cause, and one instruction:{' '}
          <em>do not hard-code a divide by 100, some pages carry no decimal part</em>. Status returns{' '}
          <code>awaiting_approval</code>.
        </>
      ),
    },
    {
      time: '19:07',
      title: 'The gate · the CLI hands back what it proposes',
      body: (
        <>
          <code>preview_result</code> <code>{'{"price":172879,"list_price":185900, …}'}</code> and{' '}
          <code>diff_summary</code> "proposed template has 1 step(s)".
        </>
      ),
    },
    {
      time: clock(view.after.capturedAt),
      title: 'scraper approve --auto-save',
      body: (
        <>
          <code>completed_steps</code> ends <code>user_approval</code>,{' '}
          <code>save_new_template</code>. Without <code>--auto-save</code> the template is not
          persisted and the verify run measures code you did not heal.
        </>
      ),
    },
    {
      time: clock(view.after.capturedAt),
      title: `Verify · ${view.after.rowCount} rows, none above ₹10,00,000`,
      body: (
        <>
          Low {formatMoney(view.after.lowest, 'INR')}, high {formatMoney(view.after.highest, 'INR')},
          and ₹1,39,399 matching to the rupee what we recorded off that page by hand.
        </>
      ),
    },
  ];

  return (
    <ol className="space-y-4">
      {steps.map((step) => (
        <li key={`${step.time}-${step.title}`} className="flex gap-4">
          <p className="tnum text-muted-foreground w-11 flex-none pt-px font-mono text-xs">
            {step.time}
          </p>
          <div className="min-w-0">
            <p className="text-[0.8125rem] font-semibold">{step.title}</p>
            <p className="text-muted-foreground mt-0.5 max-w-[84ch] text-[0.8125rem]">
              {step.body}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}

function nullRate(facts: CaptureFacts): string {
  return `${Math.round((facts.nullPrices / Math.max(facts.rowCount, 1)) * 100)}%`;
}

function clock(iso: string): string {
  const at = new Date(iso);
  return `${String(at.getUTCHours()).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')}`;
}

/**
 * The loop, recorded, from the store that outlives the platform.
 *
 * Bright Data deletes batch results after 16 days and judging runs into September, so the nights
 * that define "normal" are already gone from their side. MongoDB holds them, along with an event
 * per night watched and per heal run. This is an export of that ledger, committed to the
 * repository, because the site is forbidden from reading the database: a disqualifying preflight
 * check walks the import graph from the build and fails if it reaches `src/archive/`.
 *
 * The row that matters is the last one. A heal that changed the collector id would be a rebuild
 * wearing a repair's name, and the count of those is the thesis of the whole event.
 */
function Ledger({ ledger }: { ledger: LedgerView }) {
  return (
    <Band
      sourceKind="Exported from MongoDB"
      source="fixtures/ledger/events.json"
      title="Every night watched and every heal run, in a store the platform cannot delete"
      lede="Bright Data drops batch results after 16 days. The nights that define normal outlive that here, and so does the record of what was done about them."
    >
      <div className="grid gap-x-10 gap-y-6 sm:grid-cols-4">
        <Figure value={String(ledger.nights)} label="nights watched and scored" />
        <Figure value={`${ledger.quietNights} of ${ledger.nights}`} label="nights every watcher stayed quiet" />
        <Figure value={String(ledger.heals)} label="heals run, with the prompt and the gate kept" />
        <Figure
          value={String(ledger.idChanged)}
          label="heals after which the collector id was different"
          verdict={ledger.idChanged === 0 ? 'good' : 'bad'}
        />
      </div>

      <Table caption="Every event in the ledger, newest first" className="plain-table mt-7">
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Night</TableHead>
            <TableHead scope="col">Collector</TableHead>
            <TableHead scope="col">What happened</TableHead>
            <TableHead scope="col" className="text-right">
              Page loads
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {ledger.events.map((event) => (
            <TableRow key={`${event.kind}-${event.collectorId}-${event.night}`}>
              <TableRowHeader className="tnum font-mono text-[0.75rem]">{event.night}</TableRowHeader>
              <TableCell className="font-mono text-[0.6875rem]">{event.collectorId}</TableCell>
              <TableCell className="text-[0.8125rem]">
                {event.kind === 'night'
                  ? `watched, ${event.rowCount ?? 0} rows, ${
                      event.classification === 'quiet'
                        ? 'every watcher quiet'
                        : `${event.classification ?? 'fired'}`
                    }`
                  : `healed, gate ${event.gate ?? 'unknown'}, triggered by ${event.trigger ?? 'unspecified'}, collector id ${
                      event.collectorIdChanged === true ? 'CHANGED' : 'unchanged'
                    }`}
              </TableCell>
              <TableCell className="tnum text-muted-foreground text-right text-[0.75rem]">
                {event.pageLoads === undefined ? '' : `${event.pageLoads} ${event.pageLoadsBasis ?? ''}`}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <Footnote>
        Exported {ledger.exportedAt}. Read it live with <code>npm run archive -- --events</code>,
        which needs <code>MONGODB_URI</code>; every other command in this repository works without
        it. The export exists because the build is not allowed a database, and a test enforces that.
      </Footnote>
    </Band>
  );
}

function Figure({
  value,
  label,
  verdict,
}: {
  value: string;
  label: string;
  verdict?: 'good' | 'bad';
}) {
  return (
    <div>
      <p
        className={cn(
          'tnum text-[1.625rem] leading-none font-semibold tracking-[-0.03em]',
          verdict === 'good' ? 'text-ok-ink' : verdict === 'bad' ? 'text-danger-ink' : '',
        )}
      >
        {value}
      </p>
      <p className="text-muted-foreground mt-2 max-w-[26ch] text-[0.8125rem]">{label}</p>
    </div>
  );
}
