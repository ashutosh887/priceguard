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
import {
  Band,
  Disclosure,
  Footnote,
  PageHead,
  renderPage,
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
}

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
  };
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

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

export interface BoardPageOptions {
  /** `npm run board` inlines the sheet; the deployed pages link it. */
  stylesheet?: Stylesheet | undefined;
}

export function renderBoardPage(view: BoardView, options: BoardPageOptions = {}): string {
  const rows = view.rows.map(compare);
  const captured = new Date(view.latestCapturedAt);
  const page: PageOptions = {
    title: view.synthetic ? 'SYNTHETIC · the board' : 'The board',
    description: `Competitor prices for ${view.rows.length} laptop SKUs across ${view.retailers.length} Indian retailers, each price carrying the capture that last confirmed it and the cheapest retailer named in every row.`,
    current: 'board',
    stylesheet: options.stylesheet,
  };

  return renderPage(
    page,
    <>
      <Masthead view={view} rows={rows} />
      <Band
        sourceKind="Computed from"
        source={`${view.totals.cells} committed prices`}
        title="Where the gaps are"
        lede="Ranked by the distance between the cheapest and the dearest retailer stocking the SKU. This is the list to work down before the call."
      >
        <RankedGaps rows={rows} />
      </Band>
      <Band
        sourceKind="Read from"
        source={`fixtures/live/${view.collectorIds.length} collectors`}
        title={`All ${view.rows.length} SKUs, by brand`}
        lede="Cheapest retailer marked in every row. Open a price to see the capture behind it."
        aside={<Legend view={view} />}
      >
        {view.synthetic ? <SyntheticWarning view={view} /> : null}
        <Surface
          path="priceguard / board"
          meta={`confirmed ${clock(captured)} UTC`}
        >
          <BoardGrid view={view} rows={rows} />
        </Surface>
        <Footnote>
          Prices stay current for {view.freshWithinHours}h after the run that confirmed them; all
          times UTC. {view.collectorIds.length === 1 ? 'Collector' : 'Collectors'}{' '}
          <code>{view.collectorIds.join(' · ')}</code>.
        </Footnote>
      </Band>
      <Band
        sourceKind="Why"
        source="every price carries a time"
        title="A capture can fail with every health signal saying it worked"
      >
        <Alert>
          <AlertTitle>Status ready, row count on baseline, null rate 0%</AlertTitle>
          <AlertDescription>
            <p>
              And every price wrong by two orders of magnitude. That happened to this board on 18
              August. <a href="/heal">See the repair</a>, or{' '}
              <a href="/proof">how the detector was measured</a>.
            </p>
          </AlertDescription>
        </Alert>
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
function Masthead({ view, rows }: { view: BoardView; rows: readonly RowComparison[] }) {
  const captured = new Date(view.latestCapturedAt);
  const status = STATUS_LABELS[view.latestStatus] ?? view.latestStatus;
  const actionable = rows.filter((entry) => (entry.gapPct ?? 0) >= MEANINGFUL_GAP_PCT);
  const widest = actionable.reduce<number>((most, entry) => Math.max(most, entry.gap ?? 0), 0);

  const tiles: StatOptions[] = [
    {
      label: 'SKUs with a real gap',
      value: `${actionable.length}`,
      unit: `of ${view.rows.length}`,
      verdict: actionable.length > 0 ? 'bad' : undefined,
    },
    {
      label: 'Widest gap in the grid',
      value: formatMoney(widest === 0 ? null : widest, 'INR'),
      verdict: widest > 0 ? 'bad' : undefined,
    },
    {
      label: 'Confirmed by the last run',
      value: `${view.totals.fresh}`,
      unit: `of ${view.totals.cells} prices`,
    },
    {
      label: 'Older than the last run',
      value: `${view.totals.stale}`,
      unit: 'prices',
      verdict: view.totals.stale > 0 ? 'quiet' : undefined,
    },
    {
      label: 'Watched, never priced',
      value: `${view.totals.neverConfirmed}`,
      unit: 'pages',
      verdict: view.totals.neverConfirmed > 0 ? 'bad' : undefined,
    },
    {
      label: 'Not sold at that shop',
      value: `${view.totals.untracked}`,
      unit: 'gaps',
    },
  ];

  return (
    <>
      <PageHead
        kicker={
          <>
            {view.rows.length} SKUs &middot; {view.retailers.length} retailers &middot;{' '}
            {view.collectorIds.length} collectors
          </>
        }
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
        <p>
          Every price carries the capture that last confirmed it, so an old number is visibly old
          instead of quietly wrong. Every row names the retailer to beat.
        </p>
      </PageHead>
      <div className="mt-8">
        <StatStrip stats={tiles} label="Board summary" />
      </div>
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

  return (
    <Table
      caption="Laptop SKUs ranked by the price gap between the cheapest and dearest retailer"
      className="rank-table tnum"
    >
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Laptop</TableHead>
          <TableHead scope="col" className="text-right">
            Cheapest
          </TableHead>
          <TableHead scope="col" className="text-right">
            Dearest
          </TableHead>
          <TableHead scope="col" className="text-right">
            Gap
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {ranked.map((entry) => (
          <TableRow key={entry.row.sku} className="rank-row">
            <TableRowHeader>
              <span className="block text-[0.8125rem] font-semibold">{entry.model}</span>
              {entry.variant === null ? null : (
                <span className="text-muted-foreground mt-0.5 block font-mono text-[0.6875rem]">
                  {entry.variant}
                </span>
              )}
            </TableRowHeader>
            <TableCell className="text-right whitespace-nowrap">
              <span className="stack-label text-muted-foreground hidden text-[0.6875rem]">
                Cheapest
              </span>
              <span className="text-ok-ink block text-[0.8125rem] font-semibold">
                {formatMoney(entry.cheapest?.price ?? null, entry.cheapest?.currency ?? 'INR')}
              </span>
              <span className="text-muted-foreground mt-0.5 block text-[0.6875rem]">
                {entry.cheapest === null ? '' : RETAILER_LABELS[entry.cheapest.retailer]}
              </span>
            </TableCell>
            <TableCell className="text-right whitespace-nowrap">
              <span className="stack-label text-muted-foreground hidden text-[0.6875rem]">
                Dearest
              </span>
              <span className="text-muted-foreground block text-[0.8125rem]">
                {formatMoney(entry.dearest?.price ?? null, entry.dearest?.currency ?? 'INR')}
              </span>
              <span className="text-muted-foreground mt-0.5 block text-[0.6875rem]">
                {entry.dearest === null ? '' : RETAILER_LABELS[entry.dearest.retailer]}
              </span>
            </TableCell>
            <TableCell className="text-right whitespace-nowrap">
              <span className="stack-label text-muted-foreground hidden text-[0.6875rem]">
                Gap
              </span>
              <span className="text-danger-ink block text-[0.8125rem] font-semibold">
                {formatMoney(entry.gap, 'INR')}
              </span>
              <span className="text-muted-foreground mt-0.5 block text-[0.6875rem]">
                {entry.gapPct}% of the low
              </span>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function Legend({ view }: { view: BoardView }) {
  return (
    <ul className="text-muted-foreground flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[0.6875rem]">
      <li className="flex items-baseline gap-1.5">
        <Badge variant="repaired">cheapest</Badge>
        <span>lowest price in the row</span>
      </li>
      <li className="flex items-baseline gap-1.5">
        <span className="text-warning-ink font-medium">confirmed Sat 15 Aug</span>
        <span>amber: nothing since has confirmed it</span>
      </li>
      <li className="flex items-baseline gap-1.5">
        <span className="border-border inline-block h-3 w-6 translate-y-0.5 rounded-sm border border-dashed" />
        <span>blank: not sold there</span>
      </li>
      {view.ownPriceSource === 'none' ? null : (
        <li className="flex items-baseline gap-1.5">
          <span className="text-danger-ink font-semibold">▼6%</span>
          <span>below your price</span>
        </li>
      )}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// The grid
// ---------------------------------------------------------------------------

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
            <TableHead key={retailer} scope="col" className="text-right">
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
            <TableRow className="group-row">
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
    <TableRow className="sku-row">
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
        <TableCell className="cell-own text-right">
          <span className="tnum block text-[0.8125rem] font-medium">{row.ownPriceLabel}</span>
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

      <TableCell className="col-verdict text-right">
        {entry.cheapest === null || entry.priced < 2 ? (
          <span className="text-muted-foreground text-[0.6875rem]">
            {entry.priced === 1 ? 'only one retailer stocks it' : 'no price anywhere'}
          </span>
        ) : (
          <>
            <span className="text-ok-ink block text-[0.8125rem] font-medium">
              {RETAILER_LABELS[entry.cheapest.retailer]}
            </span>
            <span
              className={cn(
                'tnum mt-0.5 block text-[0.6875rem]',
                worthActing ? 'text-danger-ink font-medium' : 'text-muted-foreground',
              )}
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
      <TableCell className="cell text-right">
        {retailerTag}
        {cell.tracked ? (
          <Disclosure
            label={`Why ${RETAILER_LABELS[cell.retailer]} has no price for ${entry.model}`}
            summary={
              <>
                <span className="disc-price text-danger-ink block text-[0.8125rem] font-medium">
                  no price
                </span>
                <span className="text-muted-foreground mt-0.5 block text-[0.6875rem]">
                  {cell.confirmedLabel} <span className="disc-mark inline-block">⌄</span>
                </span>
              </>
            }
          >
            <Provenance cell={cell} entry={entry} stockKnown={stockKnown} />
          </Disclosure>
        ) : (
          <span className="text-muted-foreground text-[0.6875rem]">
            <span className="sr-only">
              {RETAILER_LABELS[cell.retailer]} does not stock {entry.model}
            </span>
            <span aria-hidden="true">&nbsp;</span>
          </span>
        )}
      </TableCell>
    );
  }

  const stale = cell.state === 'stale';

  return (
    <TableCell
      className="cell text-right" 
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
              {cell.priceLabel}
              <Delta cell={cell} />
            </span>
            <span
              className={cn(
                'mt-0.5 block text-[0.6875rem]',
                stale ? 'text-warning-ink font-medium' : 'text-muted-foreground',
              )}
            >
              {cell.confirmedLabel} <span className="disc-mark inline-block">⌄</span>
            </span>
            {stockKnown && cell.inStock === false && isCheapest ? (
              <span className="text-muted-foreground mt-0.5 block text-[0.6875rem]">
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
        : "not trusted; this retailer's in_stock never once came back true",
    ]);
    if (cell.delta !== null && cell.delta.direction !== 'level') {
      facts.push(['Against yours', `${cell.delta.pct}% ${cell.delta.direction}`]);
    }
  }

  return (
    <dl>
      {facts.map(([term, value]) => (
        <div key={term}>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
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
