/**
 * `/board`: the artifact the detector protects, and the page a buyer is supposed to act on.
 *
 * The grid used to be 63 prices in a wall, sorted by product name, with nothing ranked and
 * nothing marked. It is a comparison board, so it now answers the comparison directly:
 *
 * - **The cheapest retailer in every row is named and marked**, and the row carries the gap to the
 *   dearest one in rupees and percent. There is no "Yours" column because there is no committed
 *   price list to fill it with. `src/board/own-prices.ts` will generate one for the synthetic
 *   corpus and refuses point-blank to invent prices for a real collector, which is the correct
 *   behaviour and the reason this page compares retailers against each other instead.
 * - **The widest gaps are lifted above the grid**, ranked, so the page opens with the five rows
 *   worth a decision rather than with the alphabet.
 * - **The name is split at the bracket.** Twenty-one SKUs sorted by title put eight MacBook
 *   variants first whose names differ only in a tail that a two-line clamp then cut off. Model and
 *   variant are now separate lines, and the variant, the part that differs, is the loud one.
 * - **On a phone the table stops being a table.** Below 768px each SKU becomes a card with its
 *   three retailer prices side by side. A sticky name column left about 155px for competitors on a
 *   375px screen, which made the one comparison this page exists for impossible on a phone.
 *
 * Emphasis follows confidence throughout: on a confirmed cell the price is loud and its timestamp
 * is a whisper; on a stale cell that inverts, because "₹79,900, last seen on Saturday" is a
 * different fact from "₹79,900". A cell nobody tracks is left genuinely blank, there is no number
 * there to soften, and says so when a screen reader reaches it.
 */

import { Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Retailer } from '../../core/types.js';
import { formatMoney } from '../../board/money.js';
import type { BoardCell, BoardRow, BoardView } from '../../board/types.js';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Card,
  CardContent,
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
import { GapBars } from '../charts.js';
import type { GapBar } from '../charts.js';
import {
  Band,
  Disclosure,
  Footnote,
  PageHead,
  renderPage,
  LiveControl,
  StatStrip,
  Surface,
  type PageOptions,
  type StatOptions,
} from '../shell.js';
import type { Stylesheet } from '../styles.js';

/** Display names. The store speaks in ids; the buyer speaks in shop names. */
export const RETAILER_LABELS: Readonly<Record<Retailer, string>> = {
  croma: 'Croma',
  reliance_digital: 'Reliance Digital',
  vijay_sales: 'Vijay Sales',
};

/** Sentence case, because `ready` shouted in lower case reads like a log line, not a status. */
const STATUS_LABELS: Readonly<Record<string, string>> = {
  ready: 'Ready',
  running: 'Running',
  failed: 'Failed',
  expired: 'Expired',
  unknown: 'Unknown',
};

/** Rows shown in the ranked opener. Five is a decision list; twenty-one is the grid again. */
const RANKED_ROWS = 5;

/** Below this the gap is rounding, not a decision. Same threshold the delta column uses. */
const MEANINGFUL_GAP_PCT = 1;

// ---------------------------------------------------------------------------
// Derived comparison, for display only. Every input is a committed price.
// ---------------------------------------------------------------------------

interface RowComparison {
  row: BoardRow;
  /** Brand, for grouping. The first word of the committed display name. */
  brand: string;
  /** `Apple MacBook Air 13.6"`, everything before the bracket. */
  model: string;
  /** `M5 · 16GB · 512GB · Midnight`, the part that differs between neighbouring rows. */
  variant: string | null;
  cheapest: BoardCell | null;
  dearest: BoardCell | null;
  /** Dearest minus cheapest, in whole rupees. `null` unless two retailers priced the row. */
  gap: number | null;
  gapPct: number | null;
  /** How many retailers actually returned a price for this SKU. */
  priced: number;
  /** Price band of the cheapest offer: 0 under 80k, 1 to 120k, 2 above. `null` when unpriced. */
  band: 0 | 1 | 2 | null;
}

/** The band edges, in rupees. Also the labels the filter links print. */
const BAND_EDGES: ReadonlyArray<{ at: number; label: string }> = [
  { at: 80_000, label: 'Under ₹80,000' },
  { at: 120_000, label: '₹80,000 to ₹120,000' },
  { at: Number.POSITIVE_INFINITY, label: 'Over ₹120,000' },
];

function compare(row: BoardRow): RowComparison {
  const priced = row.cells.filter((cell) => cell.price !== null);
  const sorted = [...priced].sort((a, b) => (a.price ?? 0) - (b.price ?? 0));
  const cheapest = sorted[0] ?? null;
  const dearest = sorted[sorted.length - 1] ?? null;

  const low = cheapest?.price ?? null;
  const high = dearest?.price ?? null;
  const gap = low === null || high === null || sorted.length < 2 ? null : high - low;

  return {
    row,
    ...splitName(row.titleLabel),
    cheapest,
    dearest,
    gap,
    gapPct: gap === null || low === null || low === 0 ? null : Math.round((gap / low) * 100),
    priced: priced.length,
    band: bandOf(low),
  };
}

/** Which band the cheapest offer falls in. Unpriced rows sit in none of them. */
function bandOf(low: number | null): 0 | 1 | 2 | null {
  if (low === null) return null;
  if (low < BAND_EDGES[0]!.at) return 0;
  if (low < BAND_EDGES[1]!.at) return 1;
  return 2;
}

/**
 * `Apple MacBook Air 13.6" (M5, 16GB, 512GB, Midnight)` in, two lines out.
 *
 * The committed join table writes every name in this shape, and the bracket is where the SKUs stop
 * being different products and start being variants of one. Nothing is invented: a name with no
 * bracket keeps its whole self as the model and has no variant line.
 */
function splitName(label: string): { brand: string; model: string; variant: string | null } {
  const brand = label.split(/[\s(]/)[0] ?? label;
  const open = label.indexOf(' (');
  if (open === -1 || !label.endsWith(')')) return { brand, model: label, variant: null };

  const inside = label.slice(open + 2, -1);
  return {
    brand,
    model: label.slice(0, open),
    variant: inside
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '')
      .join(' · '),
  };
}

/** Consecutive runs of the same brand, in the order the projection sorted the rows. */
function byBrand(rows: readonly RowComparison[]): Array<{ brand: string; rows: RowComparison[] }> {
  const groups: Array<{ brand: string; rows: RowComparison[] }> = [];
  for (const entry of rows) {
    const last = groups[groups.length - 1];
    if (last !== undefined && last.brand === entry.brand) last.rows.push(entry);
    else groups.push({ brand: entry.brand, rows: [entry] });
  }
  return groups;
}

/** A brand as a fragment-safe id part. The filter's ids and classes are both built from it. */
function slug(brand: string): string {
  return brand.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'brand';
}

// ---------------------------------------------------------------------------
// The no-script filter
// ---------------------------------------------------------------------------

/**
 * Narrowing by brand or price band with no script on the page.
 *
 * The same technique /try uses: links set the URL fragment, and CSS generated at build time from
 * the very ids and brands the grid renders hides what does not match. Every rule is written out
 * per brand and per band because a selector cannot parameterise a class name. Nothing is
 * recomputed in the browser; the rows carry their own membership as classes.
 *
 * The reset link points at the scope itself, so it matches none of the generated rules and every
 * row shows again.
 */
function filterStyles(brands: readonly string[]): string {
  const rules: string[] = [
    '.filter-scope .filter-chip:active{transform:translateY(0.5px)}',
  ];
  for (const brand of brands) {
    const id = slug(brand);
    rules.push(
      `.filter-scope:has(#f-${id}:target) tr.sku-row:not(.fb-${id}),` +
        `.filter-scope:has(#f-${id}:target) tr.group-row:not(.gh-${id}){display:none}`,
      `.filter-scope:has(#f-${id}:target) .filter-chip[href="#f-${id}"]{` +
        'background:hsl(var(--foreground));color:hsl(var(--background));border-color:hsl(var(--foreground))}',
    );
  }
  for (const [index] of BAND_EDGES.entries()) {
    rules.push(
      `.filter-scope:has(#f-band-${index}:target) tr.sku-row:not(.bd-${index}),` +
        `.filter-scope:has(#f-band-${index}:target) tr.group-row{display:none}`,
      `.filter-scope:has(#f-band-${index}:target) .filter-chip[href="#f-band-${index}"]{` +
        'background:hsl(var(--foreground));color:hsl(var(--background));border-color:hsl(var(--foreground))}',
    );
  }
  // Joined by newlines: a stray semicolon between rules makes Chrome drop the next one.
  return rules.join('\n');
}

const FILTER_CHIP =
  'filter-chip rounded-full border border-border px-2.5 py-1 text-[0.75rem] leading-none text-muted-foreground hover:text-foreground';

/** One row of fragment links, and the hidden fragments they point at. */
function FilterBar({ brands }: { brands: readonly string[] }) {
  return (
    <nav
      className="mb-4 flex flex-wrap items-center gap-1.5"
      aria-label="Narrow the grid by brand or price"
    >
      {brands.map((brand) => (
        <Fragment key={brand}>
          <span id={`f-${slug(brand)}`} aria-hidden="true" className="hidden" />
          <a href={`#f-${slug(brand)}`} className={FILTER_CHIP}>
            {brand}
          </a>
        </Fragment>
      ))}
      {BAND_EDGES.map((band, index) => (
        <Fragment key={band.label}>
          <span id={`f-band-${index}`} aria-hidden="true" className="hidden" />
          <a href={`#f-band-${index}`} className={FILTER_CHIP}>
            {band.label}
          </a>
        </Fragment>
      ))}
      <a href="#board-filter" className={cn(FILTER_CHIP, 'border-transparent')}>
        Show everything
      </a>
    </nav>
  );
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

export interface BoardPageOptions {
  /** `npm run board` inlines the sheet; the deployed pages link it. */
  stylesheet?: Stylesheet | undefined;
  /**
   * The one real repair, attached to the retailer it happened to.
   *
   * Absent from `npm run board`, which has no reason to know about it, and supplied by the build.
   */
  repair?: RepairNote | undefined;
  /**
   * Load the live control.
   *
   * Off for `npm run board`, which serves from a local store and has no API behind it, and on for
   * the deployed page, where `/api/status` exists.
   */
  live?: boolean | undefined;
  ownPricesPath?: string | undefined;
  /** The Studio collectors behind this board, shown so Rule 5 compliance is unmissable. */
  collectors?: ReadonlyArray<{ label: string; id: string; viewUrl: string }> | undefined;
}

export function renderBoardPage(view: BoardView, options: BoardPageOptions = {}): string {
  const rows = view.rows.map(compare);
  const captured = new Date(view.latestCapturedAt);
  const uniqueBrands = [...new Set(rows.map((entry) => entry.brand))];
  const page: PageOptions = {
    title: view.synthetic ? 'SYNTHETIC · the board' : 'The board',
    description: `Competitor prices for ${view.rows.length} laptop SKUs across ${view.retailers.length} Indian retailers, each price carrying the capture that last confirmed it and the cheapest retailer named in every row.`,
    current: 'board',
    live: options.live ?? false,
    stylesheet: options.stylesheet,
  };

  return renderPage(
    page,
    <>
      <Masthead view={view} rows={rows} live={options.live === true} />
      {/*
       * Three ledes went from a sentence each to one or none. Each of them named what the block
       * under it already shows, and the third repeated the footnote three inches below it word for
       * word. A lede that restates the table is furniture.
       */}
      <Band title="What changed overnight">
        <TheFrame view={view} rows={rows} repair={options.repair} />
      </Band>
      <Band
        sourceKind="Computed from"
        source={`${view.totals.cells} committed prices`}
        title="Where the gaps are"
        lede="Ranked by the distance from the cheapest retailer to the dearest one stocking the SKU."
      >
        <RankedGaps rows={rows} />
      </Band>
      <Band
        sourceKind="Read from"
        source="fixtures/live"
        title={`All ${view.rows.length} SKUs, by brand`}
      >
        {view.synthetic ? <SyntheticWarning view={view} /> : null}
        <Surface
          path={`${view.rows.length} SKUs · ${view.retailers.length} retailers`}
          meta={`confirmed ${clock(captured)} UTC`}
          // Both halves of this bar are the board's own totals, so a recompute has to be able to
          // rewrite them. `POST /api/refresh` returns the two strings already formatted.
          live={options.live === true}
        >
          {options.live === true ? <SortBar retailers={view.retailers} /> : null}
          {/*
           * The filter's CSS is generated from the same brand list the rows carry their classes
           * by, so a brand that stops existing takes its rules with it on the next build.
           */}
          <div id="board-filter" className="filter-scope">
            <style dangerouslySetInnerHTML={{ __html: filterStyles(uniqueBrands) }} />
            <FilterBar brands={uniqueBrands} />
            <BoardGrid view={view} rows={rows} />
          </div>
        </Surface>
        <Footnote>
          The narrow links above work through the URL alone, so they work with JavaScript off. The
          price bands follow the cheapest current offer in a row.
        </Footnote>
        {options.ownPricesPath !== undefined && view.ownPriceSource === 'file' ? (
          <Footnote>
            The Yours column reads <code>{options.ownPricesPath}</code>, an illustrative book
            derived from the demo corpus. Point it at your real prices and every gap on this page
            is yours.
          </Footnote>
        ) : null}
        {options.collectors !== undefined && options.collectors.length > 0 ? (
          <Footnote>
            Read live through Bright Data Scraper Studio collectors:{' '}
            {options.collectors.map((collector, index) => (
              <span key={collector.id}>
                {index > 0 ? ' · ' : ''}
                <a
                  href={collector.viewUrl}
                  rel="noreferrer nofollow"
                  className="underline underline-offset-[3px]"
                >
                  {collector.label} <code>{collector.id}</code>
                </a>
              </span>
            ))}
            . A heal repairs the template in place; the collector id never changes.
          </Footnote>
        ) : null}
        <Footnote>
          A price stays current for {view.freshWithinHours}h after the run that confirmed it. Open
          any price for the capture behind it. All times UTC.
        </Footnote>
      </Band>
    </>,
  );
}

/**
 * The warning, on the grid it is about.
 *
 * It used to be pinned above the topbar, which put "not a real price board" above a masthead and a
 * ranked list it also covered but never named. `fixtures/live/` is real, so on the deployed page
 * this renders nothing at all; `npm run board` against the synthetic store is where it shows up,
 * and there it sits on the table whose every cell it disowns.
 */
function SyntheticWarning({ view }: { view: BoardView }) {
  return (
    <Alert variant="loud" className="mb-5">
      <AlertTitle>Synthetic data. This is not a real price board.</AlertTitle>
      <AlertDescription>
        <p>
          Every price, product and timestamp below was generated by seeded code (
          {view.collectorIds.length === 1 ? 'collector' : 'collectors'}{' '}
          <code>{view.collectorIds.join(', ')}</code>). No retailer page was loaded to produce it
          and no Bright Data credit was spent.
          {view.ownPriceSource === 'synthetic'
            ? ' The Yours column is generated too. There is no real price list behind it.'
            : ''}
        </p>
      </AlertDescription>
    </Alert>
  );
}

/** One heading, one status, one time. The only timestamp a buyer needs is the last confirmation. */
function Masthead({
  view,
  rows,
  live,
}: {
  view: BoardView;
  rows: readonly RowComparison[];
  live: boolean;
}) {
  const captured = new Date(view.latestCapturedAt);
  const status = STATUS_LABELS[view.latestStatus] ?? view.latestStatus;
  const actionable = rows.filter((entry) => (entry.gapPct ?? 0) >= MEANINGFUL_GAP_PCT);
  const widest = actionable.reduce<number>((most, entry) => Math.max(most, entry.gap ?? 0), 0);

  // `id` is the handle the live control patches the number by. The keys match the ones
  // `patchOf` in src/live/refresh.ts returns, which is the only pairing that matters here.
  const tiles: StatOptions[] = [
    {
      id: 'gap-rows',
      label: 'SKUs with a real gap',
      value: `${actionable.length}`,
      unit: `of ${view.rows.length}`,
      verdict: actionable.length > 0 ? 'bad' : undefined,
    },
    {
      id: 'widest-gap',
      label: 'Widest gap in the grid',
      value: formatMoney(widest === 0 ? null : widest, 'INR'),
      verdict: widest > 0 ? 'bad' : undefined,
    },
    {
      // `fresh` folds "the shop's current number" into "that number is young", and only the
      // second decays overnight. A one-day-old board would print 0 of 63 and tell every visitor
      // a healthy extraction had failed, so this tile reports the first fact on its own.
      id: 'confirmed',
      label: 'Current on each shop’s page',
      value: `${view.totals.reconfirmed}`,
      unit: `of ${view.totals.cells} prices`,
    },
    {
      id: 'moved',
      label: 'Moved since the night before',
      value: `${view.totals.moved}`,
      unit: 'prices',
    },
    {
      id: 'never-priced',
      label: 'Watched, never priced',
      value: `${view.totals.neverConfirmed}`,
      unit: 'pages',
      verdict: view.totals.neverConfirmed > 0 ? 'bad' : undefined,
    },
    {
      id: 'untracked',
      label: 'Not sold at that shop',
      value: `${view.totals.untracked}`,
      unit: 'gaps',
    },
  ];

  return (
    <>
      <PageHead
        kicker={<>Every laptop &middot; every competitor &middot; every night</>}
        title="Competitor price board"
        aside={
          <div className="mt-6 flex flex-wrap items-baseline gap-x-3 gap-y-2 text-[0.8125rem]">
            <span className="text-muted-foreground">Last run: {status}</span>
            <span className="text-muted-foreground/50" aria-hidden="true">
              &middot;
            </span>
            <span
              className={cn(
                'tnum text-xs',
                view.runIsStale ? 'text-warning-ink font-medium' : 'text-muted-foreground',
              )}
            >
              Prices last confirmed {clock(captured)} UTC, {dateline(captured)}
            </span>
          </div>
        }
      >
        {/*
         * The first thing a stranger reads on this page, and until now there wasn't one: somebody
         * landing on /board from a link got a table and this project's own vocabulary. Two
         * sentences, no jargon. What the board is, and what the small grey time under every price
         * means, which is the one thing on this page that needs explaining.
         */}
        <p>
          This is the artifact the detector protects. {view.retailers.length} Indian retailers,{' '}
          {view.rows.length} laptops, captured nightly by {view.collectorIds.length} Bright Data
          collectors. A buyer sets tomorrow&rsquo;s prices off it.
        </p>
        <p>
          Under every price is the moment that shop&rsquo;s own page last confirmed it, because the
          failure this project is about does not leave a blank. It leaves a confident wrong number.
          An old price is labelled old here instead of passing for current.
        </p>
      </PageHead>
      <div className="mt-8">
        <StatStrip stats={tiles} label="Board summary" />
      </div>
      {live ? <LiveControl capturedAt={`${clock(captured)} UTC, ${dateline(captured)}`} /> : null}
    </>
  );
}

/**
 * The five widest gaps, ranked.
 *
 * A board sorted by product name asks the reader to do the comparison. This does it: cheapest
 * retailer, dearest retailer, and the distance between them, largest first. Every figure is a
 * subtraction of two committed prices.
 */
function RankedGaps({ rows }: { rows: readonly RowComparison[] }) {
  const ranked = rows
    .filter((entry) => entry.gap !== null && (entry.gapPct ?? 0) >= MEANINGFUL_GAP_PCT)
    .sort((a, b) => (b.gap ?? 0) - (a.gap ?? 0))
    .slice(0, RANKED_ROWS);

  if (ranked.length === 0) {
    return (
      <Alert>
        <AlertTitle>Every SKU is within a percent across all three retailers</AlertTitle>
        <AlertDescription>
          <p>Nothing on this board is worth a repricing decision today.</p>
        </AlertDescription>
      </Alert>
    );
  }

  return <GapBars bars={ranked.map(toBar)} />;
}

/** Display only: every figure is a subtraction of two committed prices. */
function toBar(entry: RowComparison): GapBar {
  return {
    label: entry.variant === null ? entry.model : `${entry.model} · ${entry.variant}`,
    sublabel: `${entry.priced} of 3 retailers stock it`,
    gap: entry.gap ?? 0,
    pct: entry.gapPct ?? 0,
    cheapest: entry.cheapest === null ? 'nobody' : RETAILER_LABELS[entry.cheapest.retailer],
    dearest: entry.dearest === null ? 'nobody' : RETAILER_LABELS[entry.dearest.retailer],
    formatted: formatMoney(entry.gap, 'INR'),
  };
}

// ---------------------------------------------------------------------------
// The frame
// ---------------------------------------------------------------------------

/**
 * One SKU, its three competitor prices, and the one that moved overnight.
 *
 * This is the frame the whole submission was designed around and the last thing built. Every other
 * screen here argues that the detector works; this is the thing a buyer actually reads at 09:00,
 * and the repair shows up as one line explaining why a number is trustworthy rather than as a page
 * of its own.
 *
 * It needed two captures of the same collector to exist at all. Until 20 August there was one per
 * collector, so `changed` was false on all sixty-three cells and the honest version of this
 * component was an empty state. It lights up on its own now, and it picks the row rather than
 * having one chosen for it: the largest overnight drop, because a competitor going down is what a
 * buyer has to answer today, falling back to the largest move in either direction.
 */
function TheFrame({
  view,
  rows,
  repair,
}: {
  view: BoardView;
  rows: readonly RowComparison[];
  repair: RepairNote | undefined;
}) {
  const moved = rows
    .flatMap((entry) =>
      entry.row.cells
        .filter((cell) => cell.changed && cell.price !== null && cell.previousPrice !== null)
        .map((cell) => ({ entry, cell, delta: (cell.price ?? 0) - (cell.previousPrice ?? 0) })),
    )
    .sort((a, b) => {
      const drop = Number(a.delta < 0) - Number(b.delta < 0);
      if (drop !== 0) return -drop;
      return Math.abs(b.delta) - Math.abs(a.delta);
    });

  const headline = moved[0];
  if (headline === undefined) {
    return (
      <Alert>
        <AlertTitle>No overnight move to show</AlertTitle>
        <AlertDescription>
          <p>
            Every price matches the one confirmed before it. A move appears here the first time one
            happens.
          </p>
        </AlertDescription>
      </Alert>
    );
  }

  const { entry, cell, delta } = headline;
  const pct = Math.abs(Math.round((delta / (cell.previousPrice ?? 1)) * 100));

  return (
    // Names the SKU the frame narrates. The live control checks this before patching: a recompute
    // can crown a different mover, and it reports that as a reshape rather than rebuilding here.
    <div data-frame={entry.row.sku}>
      <p className="text-[0.9375rem] font-semibold">{entry.model}</p>
      {entry.variant === null ? null : (
        <p className="text-muted-foreground font-mono text-[0.75rem]">{entry.variant}</p>
      )}

      <div
        className={cn(
          'mt-5 grid gap-x-8 gap-y-5',
          entry.row.own === null ? 'sm:grid-cols-3' : 'sm:grid-cols-4',
        )}
      >
        {entry.row.own !== null ? (
          <div>
            <p className="text-muted-foreground text-[0.8125rem]">Yours</p>
            <p className="tnum mt-1 text-[1.5rem] leading-none font-semibold tracking-[-0.03em]">
              <span data-frame-own>{entry.row.ownPriceLabel}</span>
              {entry.row.undercut ? (
                <span
                  className="text-danger-ink ml-2 text-[0.9375rem] font-semibold"
                  data-frame-undercut
                >
                  ▼
                </span>
              ) : null}
            </p>
            <p
              className="text-muted-foreground mt-1.5 text-[0.6875rem]"
              data-frame-own-note
            >
              {entry.row.undercut ? (
                <span className="text-danger-ink font-medium">undercut on this SKU</span>
              ) : (
                'your price'
              )}
            </p>
          </div>
        ) : null}
        {entry.row.cells.map((each) => {
          const isMover = each === cell;
          const untracked = each.price === null;
          return (
            <div key={each.retailer} data-frame-retailer={each.retailer}>
              <p className="text-muted-foreground text-[0.8125rem]">
                {RETAILER_LABELS[each.retailer]}
              </p>
              <p
                className={cn(
                  'tnum mt-1 text-[1.5rem] leading-none font-semibold tracking-[-0.03em]',
                  untracked ? 'text-muted-foreground/60' : '',
                )}
              >
                <span data-frame-price>{each.priceLabel}</span>
                {isMover ? (
                  <span
                    className={cn(
                      'ml-2 text-[0.9375rem] font-semibold',
                      delta < 0 ? 'text-ok-ink' : 'text-danger-ink',
                    )}
                    data-frame-move
                  >
                    {delta < 0 ? '▼' : '▲'}
                    {pct}%
                  </span>
                ) : null}
              </p>
              <p
                className="text-muted-foreground mt-1.5 text-[0.6875rem]"
                data-frame-stamp
              >
                {untracked ? 'not sold here' : each.stampLabel}
              </p>
              {isMover ? (
                <p className="mt-1.5 text-[0.8125rem]" data-frame-sentence>
                  {delta < 0 ? 'Down' : 'Up'} {formatMoney(Math.abs(delta), 'INR')} from{' '}
                  {formatMoney(each.previousPrice, 'INR')} overnight.
                </p>
              ) : null}
              {repair !== undefined && repair.retailer === each.retailer && !untracked ? (
                <p className="text-muted-foreground mt-1.5 max-w-[34ch] text-[0.75rem]">
                  {repair.line}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The one repair that really happened, attached to the retailer it happened to. */
export interface RepairNote {
  retailer: Retailer;
  line: string;
}

// ---------------------------------------------------------------------------
// The grid
// ---------------------------------------------------------------------------

/**
 * Order chips for the grid.
 *
 * Rendered `hidden` on purpose: with the script blocked this is a dead control, so it stays out
 * of the markup a no-JS visitor sees until the script that operates it is also there. The keys
 * name facts the page already rendered (a price cell per retailer, the gap column), so the
 * browser sorts by reading cells rather than by recomputing anything.
 */
function SortBar({ retailers }: { retailers: readonly Retailer[] }) {
  return (
    <div className="sort-bar" data-sort-bar hidden>
      <span className="sort-label">Order by</span>
      <button type="button" className="sort-chip" data-sort-key="default" aria-pressed="true">
        Brand
      </button>
      {retailers.map((retailer) => (
        <button
          key={retailer}
          type="button"
          className="sort-chip"
          data-sort-key={`price:${retailer}`}
          aria-pressed="false"
        >
          {RETAILER_LABELS[retailer]}
        </button>
      ))}
      <button type="button" className="sort-chip" data-sort-key="gap" aria-pressed="false">
        Biggest gap
      </button>
    </div>
  );
}

/**
 * The grid itself, exported so the overview page can show a few rows of the real board without a
 * second copy of this markup existing to drift away from it.
 */
export function BoardGrid({
  view,
  rows,
}: {
  view: BoardView;
  rows: readonly RowComparison[];
}) {
  const showOwn = view.ownPriceSource !== 'none';
  const unreliable: ReadonlySet<string> = new Set(view.stockUnreliableRetailers);
  const groups = byBrand(rows);
  const columns = view.retailers.length + (showOwn ? 3 : 2);

  return (
    <Table
      caption={`Competitor prices for ${rows.length} laptop SKUs, by brand, cheapest retailer marked`}
      className="grid-table min-w-[48rem]"
    >
      <TableHeader>
        <TableRow>
          <TableHead scope="col" className="col-sku bg-background sticky left-0 z-3 min-w-[16rem]">
            Laptop
            {view.synthetic ? (
              <Badge variant="destructive" className="ml-2">
                synthetic
              </Badge>
            ) : null}
          </TableHead>
          {showOwn ? (
            <TableHead scope="col" className="text-right">
              Yours
            </TableHead>
          ) : null}
          {view.retailers.map((retailer) => (
            <TableHead
              key={retailer}
              scope="col"
              className="text-right"
              // The one place a retailer's display name is written. The live control reads it back
              // off this header when it renames a cheapest column, so there is no second copy of
              // RETAILER_LABELS in the browser to drift away from this one.
              data-retailer-head={retailer}
            >
              {RETAILER_LABELS[retailer]}
            </TableHead>
          ))}
          <TableHead scope="col" className="text-right">
            Cheapest &middot; gap to dearest
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody className="[&>tr:last-child>*]:border-b-0">
        {groups.map((group) => (
          <Fragment key={group.brand}>
            <TableRow className={cn('group-row', `gh-${slug(group.brand)}`)}>
              <th
                scope="colgroup"
                colSpan={columns}
                className="text-muted-foreground px-4 pt-6 pb-1.5 text-left font-mono text-[0.6875rem] font-medium tracking-[0.1em] uppercase"
              >
                {group.brand}
                <span className="text-muted-foreground/70 ml-2 tracking-normal normal-case">
                  {group.rows.length} {group.rows.length === 1 ? 'SKU' : 'SKUs'}
                </span>
              </th>
            </TableRow>
            {group.rows.map((entry) => (
              <Row key={entry.row.sku} entry={entry} showOwn={showOwn} unreliable={unreliable} />
            ))}
          </Fragment>
        ))}
      </TableBody>
    </Table>
  );
}

function Row({
  entry,
  showOwn,
  unreliable,
}: {
  entry: RowComparison;
  showOwn: boolean;
  unreliable: ReadonlySet<string>;
}) {
  const { row } = entry;
  const worthActing = (entry.gapPct ?? 0) >= MEANINGFUL_GAP_PCT;

  return (
    <TableRow
      className={cn(
        'sku-row',
        `fb-${slug(entry.brand)}`,
        ...(entry.band === null ? [] : [`bd-${entry.band}`]),
      )}
      id={`sku-${row.sku}`}
      data-sku={row.sku}
    >
      <TableRowHeader
        className="col-sku sticky left-0 z-2 min-w-[16rem] shadow-[1px_0_0_0_hsl(var(--border))]" 
      >
        {entry.variant === null ? (
          <span className="block text-[0.8125rem] leading-snug font-medium">{entry.model}</span>
        ) : (
          <>
            <span className="block text-[0.8125rem] leading-snug font-semibold tracking-[-0.005em]">
              {entry.variant}
            </span>
            <span className="text-muted-foreground mt-0.5 block truncate text-[0.6875rem]">
              {entry.model}
            </span>
          </>
        )}
      </TableRowHeader>

      {showOwn ? (
        <TableCell className="text-right">
          {/* The handle the live control patches the own price by, so a recompute rewrites the
              column with the same string the build printed rather than leaving it behind. */}
          <span className="tnum block text-[0.875rem] font-medium" data-own-price>
            {row.ownPriceLabel}
          </span>
          {row.own === null ? (
            <span className="text-muted-foreground mt-0.5 block text-[0.6875rem]">
              no price set
            </span>
          ) : null}
        </TableCell>
      ) : null}

      {row.cells.map((cell) => (
        <Cell
          key={cell.retailer}
          cell={cell}
          entry={entry}
          isCheapest={entry.cheapest === cell && entry.priced > 1}
          stockKnown={!unreliable.has(cell.retailer)}
        />
      ))}

      <TableCell className="col-verdict text-right" data-verdict>
        {entry.cheapest === null || entry.priced < 2 ? (
          <span className="text-muted-foreground text-[0.6875rem]" data-verdict-note>
            {entry.priced === 1 ? 'only one retailer stocks it' : 'no price anywhere'}
          </span>
        ) : (
          <>
            <span
              className="text-ok-ink block text-[0.8125rem] font-medium"
              data-verdict-cheapest
            >
              {RETAILER_LABELS[entry.cheapest.retailer]}
            </span>
            <span
              className={cn(
                'tnum mt-0.5 block text-[0.6875rem]',
                worthActing ? 'text-danger-ink font-medium' : 'text-muted-foreground',
              )}
              data-verdict-gap
              data-verdict-acting={worthActing ? 'true' : 'false'}
            >
              {entry.gap === 0
                ? `level at all ${entry.priced}`
                : `−${formatMoney(entry.gap, 'INR')} · ${entry.gapPct}%`}
            </span>
          </>
        )}
      </TableCell>
    </TableRow>
  );
}

/**
 * One price, or one honest blank.
 *
 * Four shapes a reader should tell apart from across the desk: a confirmed price with a quiet
 * timestamp; an unconfirmed price gone grey under an amber timestamp; a watched page that has
 * never returned a number, which says so in words; and a retailer that does not stock the SKU,
 * which is left empty because nothing is wrong. The empty one carries its meaning for a screen
 * reader, which cannot see that it is blank on purpose.
 */
function Cell({
  cell,
  entry,
  isCheapest,
  stockKnown,
}: {
  cell: BoardCell;
  entry: RowComparison;
  isCheapest: boolean;
  stockKnown: boolean;
}) {
  const retailerTag = (
    <span className="cell-retailer text-muted-foreground mb-1 hidden text-[0.6875rem]">
      {RETAILER_LABELS[cell.retailer]}
    </span>
  );

  if (cell.state === 'missing') {
    return (
      <TableCell
        className="cell text-right"
        data-cell
        data-retailer={cell.retailer}
        data-cell-state="missing"
        data-cell-tracked={cell.tracked ? 'true' : 'false'}
      >
        {retailerTag}
        {cell.tracked ? (
          <Disclosure
            label={`Why ${RETAILER_LABELS[cell.retailer]} has no price for ${entry.model}`}
            summary={
              <>
                <span className="disc-price text-danger-ink block text-[0.8125rem] font-medium">
                  <span data-cell-price>no price</span>
                </span>
                <span className="cell-confirmed text-muted-foreground mt-0.5 block text-[0.6875rem]">
                  <span data-cell-confirmed>{cell.stampLabel}</span>{' '}
                  <span className="disc-mark inline-block">⌄</span>
                </span>
              </>
            }
          >
            <Provenance cell={cell} entry={entry} stockKnown={stockKnown} />
          </Disclosure>
        ) : (
          <span className="text-muted-foreground/70 text-[0.6875rem]">
            <span className="sr-only">
              {RETAILER_LABELS[cell.retailer]} does not stock {entry.model}
            </span>
            <span aria-hidden="true">not sold here</span>
          </span>
        )}
      </TableCell>
    );
  }

  const stale = cell.state === 'stale';

  return (
    <TableCell
      className="cell text-right"
      // The handles the live control patches. Every one of them names a fact the projection
      // already decided, so the browser reads state and never computes it.
      data-cell
      data-retailer={cell.retailer}
      data-cell-state={cell.state}
      data-cell-tracked="true"
      data-cell-changed={cell.changed ? 'true' : 'false'}
      data-cheapest={isCheapest ? 'true' : 'false'}
    >
      {retailerTag}
      <Disclosure
        label={`The capture behind ${RETAILER_LABELS[cell.retailer]}'s price for ${entry.model}`}
        summary={
          <>
            <span
              className={cn(
                'disc-price tnum block text-[0.875rem] tracking-[-0.01em]',
                stale ? 'text-muted-foreground font-normal' : 'font-medium',
                isCheapest && !stale ? 'text-ok-ink font-semibold' : '',
              )}
            >
              <span data-cell-price>{cell.priceLabel}</span>
              <span data-cell-delta>
                <Delta cell={cell} />
              </span>
            </span>
            <span
              className={cn(
                'cell-confirmed mt-0.5 block text-[0.6875rem]',
                stale ? 'text-warning-ink font-medium' : 'text-muted-foreground',
              )}
            >
              <span data-cell-confirmed>{cell.stampLabel}</span>{' '}
              <span className="disc-mark inline-block">⌄</span>
            </span>
            {stockKnown && cell.inStock === false && isCheapest ? (
              <span className="text-muted-foreground mt-1 inline-block rounded-full border border-border px-2 py-px font-mono text-[0.625rem] tracking-[0.07em] uppercase">
                out of stock
              </span>
            ) : null}
          </>
        }
      >
        <Provenance cell={cell} entry={entry} stockKnown={stockKnown} />
      </Disclosure>
    </TableCell>
  );
}

/** `▼6%` on a retailer selling below you, and nothing at all otherwise. */
function Delta({ cell }: { cell: BoardCell }) {
  if (cell.delta === null || cell.delta.direction !== 'below') return null;
  return (
    <span className="text-danger-ink ml-1.5 text-xs font-semibold">▼{cell.delta.pct}%</span>
  );
}

/**
 * The audit trail: which capture, how old, and why the cell reads the way it does.
 *
 * This used to be a `title=` attribute, and it asserted "reported out of stock" for all 55 cells
 * whose `in_stock` came back false, including the 39 belonging to retailers whose stock boolean
 * the visible cell deliberately refuses to trust. `stockKnown` is the same judgement the price
 * cell makes, threaded through, so the note and the cell can no longer disagree.
 */
function Provenance({
  cell,
  entry,
  stockKnown,
}: {
  cell: BoardCell;
  entry: RowComparison;
  stockKnown: boolean;
}) {
  const facts: Array<[string, string]> = [['SKU', entry.row.sku]];

  if (cell.state === 'missing') {
    facts.push([
      'Status',
      cell.tracked
        ? 'captured every run, has never returned a price'
        : 'this retailer does not stock the SKU',
    ]);
  } else {
    facts.push(['Capture', cell.snapshotId ?? 'unknown']);
    facts.push([
      'Confirmed',
      cell.ageHours === null ? cell.confirmedLabel : `${cell.confirmedLabel} · ${cell.ageHours}h old`,
    ]);
    if (cell.previousPrice !== null) {
      facts.push(['Previously', formatMoney(cell.previousPrice, cell.currency)]);
    }
    if (cell.staleReason === 'unconfirmed-in-latest-run') {
      facts.push(['Stale because', 'the latest run did not confirm this cell']);
    }
    if (cell.staleReason === 'latest-run-too-old') {
      facts.push(['Stale because', 'the latest run itself is out of date']);
    }
    facts.push([
      'Stock',
      stockKnown
        ? cell.inStock === false
          ? 'reported out of stock'
          : cell.inStock === true
            ? 'reported in stock'
            : 'not reported'
        : 'not trusted, in_stock never once came back true',
    ]);
    if (cell.delta !== null && cell.delta.direction !== 'level') {
      facts.push(['Against yours', `${cell.delta.pct}% ${cell.delta.direction}`]);
    }
  }

  return (
    <>
      <dl>
        {facts.map(([term, value]) => (
          <div key={term}>
            <dt>{term}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {cell.url === null ? null : (
        <p className="mt-1.5">
          {/*
           * The shop's name, and an arrow. It read "Open this listing at Reliance Digital" until
           * now, which is seven words repeated once per price: 87 of the 270 words on the overview
           * page, and far more on this one. The sentence was doing no work the arrow and the
           * heading above it were not already doing. The full phrasing stays on the anchor for a
           * screen reader, which can reach this link out of the context that makes it obvious.
           */}
          <a
            href={cell.url}
            rel="noreferrer nofollow"
            aria-label={`Open this listing at ${RETAILER_LABELS[cell.retailer]}`}
            className="underline underline-offset-[3px]"
          >
            {RETAILER_LABELS[cell.retailer]}
            <span aria-hidden="true"> ↗</span>
          </a>
        </p>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// A few rows of the real board, for the overview page
// ---------------------------------------------------------------------------

/**
 * The same grid, cut to a sample spread across the board rather than the top of it.
 *
 * The rows are sorted by name, so the first few are variants of one laptop. A preview that makes
 * a 21-SKU catalogue look like a single MacBook. Even spacing is a rule rather than a choice about
 * which rows flatter the board.
 */
export function renderBoardGridMarkup(view: BoardView, rows?: readonly BoardRow[]): string {
  return renderToStaticMarkup(<BoardGrid view={view} rows={(rows ?? view.rows).map(compare)} />);
}

export function BoardPreview({ view, count }: { view: BoardView; count: number }) {
  const rows = evenlySpaced(view.rows, count).map(compare);
  return <BoardGrid view={view} rows={rows} />;
}

function evenlySpaced(rows: readonly BoardRow[], count: number): BoardRow[] {
  if (rows.length <= count) return [...rows];
  const step = (rows.length - 1) / (count - 1);
  return Array.from({ length: count }, (_, index) => rows[Math.round(index * step)]).filter(
    (row): row is BoardRow => row !== undefined,
  );
}

// ---------------------------------------------------------------------------
// Formatting, for display only. The view model already holds the facts
// ---------------------------------------------------------------------------

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

function clock(at: Date): string {
  return `${String(at.getUTCHours()).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')}`;
}

function dateline(at: Date): string {
  return `${WEEKDAYS[at.getUTCDay()] ?? ''} ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()] ?? ''} ${at.getUTCFullYear()}`;
}
