/**
 * The shell every page is poured into, and the handful of components that carry the argument.
 *
 * Five pages, one document, one stylesheet. The visual language is shadcn/ui's, its components
 * are vendored under `src/site/ui/`, its token names are in `app.css`, and the three ideas that
 * are this site's own are here:
 *
 * - **The rail.** A 2px rule on the leading edge of a row, a cell or a column, coloured by
 *   verdict. Red is the broken side; green is the repaired one; cyan is something a reader can
 *   act on. It marks a *datum*, this price, this condition, this reading, and never a container
 *   holding a sentence, which is the one rule that keeps the two verdict colours meaning anything.
 * - **The fraction.** `60/80 75%`, numerator loud, denominator quiet, rate quieter still. Every
 *   claim here is a fraction, and the component cannot render a numerator without its denominator.
 * - **The provenance gutter.** Every band on the site names, in its left margin, the committed
 *   file or the function its numbers came from. It is the project's one claim made visible: the
 *   deployed page and the repository cannot disagree, and the page says where to check.
 *
 * There is no JavaScript. The two interactions, the capture switch on `/heal`, the per-cell
 * provenance on `/board`. Are a `:checked` radio and a `<details>`, styled in `app.css`.
 */

import type * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { cn } from './ui/index.js';
import { STYLESHEET_FILE, type Stylesheet } from './styles.js';

export type PageId = 'overview' | 'board' | 'try' | 'proof' | 'heal' | 'cli';

interface NavItem {
  id: PageId;
  href: string;
  label: string;
}

/**
 * The five pages, in reading order.
 *
 * `cleanUrls` is on in `vercel.json`, so `/board` serves `board.html`, the hrefs here and the
 * filenames `src/cli/site.ts` writes are the same list, which is why both come from this array.
 */
export const NAV: readonly NavItem[] = [
  { id: 'overview', href: '/', label: 'Overview' },
  { id: 'board', href: '/board', label: 'Board' },
  { id: 'try', href: '/try', label: 'Try a break' },
  { id: 'proof', href: '/proof', label: 'Measurement' },
  { id: 'heal', href: '/heal', label: 'The repair' },
  { id: 'cli', href: '/cli', label: 'Run it' },
];

/** The file each page is written to, keyed by the id the nav uses. */
export const PAGE_FILES: Readonly<Record<PageId, string>> = {
  overview: 'index.html',
  board: 'board.html',
  try: 'try.html',
  proof: 'proof.html',
  heal: 'heal.html',
  cli: 'cli.html',
};

/** The file a nav href resolves to on the deployed site. */
export function fileForHref(href: string): string {
  return href === '/' ? 'index.html' : `${href.replace(/^\//, '')}.html`;
}

// ---------------------------------------------------------------------------
// The document
// ---------------------------------------------------------------------------

export interface PageOptions {
  /** Goes in `<title>`. The site name is appended unless it is already the title. */
  title: string;
  description: string;
  current: PageId;
  /**
   * Where the CSS comes from. A relative file for the deployed pages; the bytes themselves for
   * `npm run board`, which serves one self-contained document and has no directory behind it.
   */
  stylesheet?: Stylesheet | undefined;
}

export function renderPage(options: PageOptions, body: React.ReactNode): string {
  const sheet: Stylesheet = options.stylesheet ?? { href: STYLESHEET_FILE };
  const title = options.title === 'PriceGuard' ? 'PriceGuard' : `${options.title} · PriceGuard`;

  const html = renderToStaticMarkup(
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <title>{title}</title>
        <meta name="description" content={options.description} />
        {'href' in sheet ? (
          <link rel="stylesheet" href={sheet.href} />
        ) : (
          <style dangerouslySetInnerHTML={{ __html: sheet.css }} />
        )}
      </head>
      <body>
        <a
          href="#main"
          className="focus-visible:bg-background focus-visible:ring-signal sr-only focus-visible:fixed focus-visible:top-2 focus-visible:left-2 focus-visible:z-50 focus-visible:h-auto focus-visible:w-auto focus-visible:rounded-md focus-visible:px-3 focus-visible:py-2 focus-visible:text-xs focus-visible:font-medium focus-visible:not-sr-only focus-visible:ring-2"
        >
          Skip to content
        </a>
        <Topbar current={options.current} />
        <main id="main" className="mx-auto w-full max-w-[68rem] px-5 pt-14 pb-24 sm:px-8">
          {body}
        </main>
        <SiteFooter />
      </body>
    </html>,
  );

  return `<!doctype html>\n${html}\n`;
}

/**
 * The mark: three rows, and one of them short and in the accent.
 *
 * Not an abstract glyph. It is what this product does, drawn: a board of rows where one row came
 * back wrong and everything else looks fine. Inline SVG because no asset is loaded from another
 * origin, `currentColor` on the two good rows so it inherits the wordmark, and 14px so it sits on
 * the cap height of the name beside it.
 */
function Mark() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      aria-hidden="true"
      className="mt-px flex-none"
      focusable="false"
    >
      <rect x="0" y="1.5" width="14" height="2.5" rx="1.25" fill="currentColor" />
      <rect x="0" y="5.75" width="6" height="2.5" rx="1.25" className="fill-signal" />
      <rect x="0" y="10" width="14" height="2.5" rx="1.25" fill="currentColor" />
    </svg>
  );
}

function Topbar({ current }: { current: PageId }) {
  return (
    <header className="bg-background/95 border-b">
      <div className="mx-auto flex w-full max-w-[68rem] flex-wrap items-baseline gap-x-6 gap-y-1 px-5 py-4 sm:px-8">
        <a
          href="/"
          className="flex items-center gap-2 text-[1.0625rem] font-bold tracking-[-0.03em]"
        >
          <Mark />
          PriceGuard
        </a>
        <p className="text-muted-foreground hidden text-[0.8125rem] sm:block">
          Finds the scraper that reported success and returned nothing
        </p>
        <nav className="-mb-3.5 ml-auto flex flex-wrap gap-x-5" aria-label="Pages">
          {NAV.map((item) => (
            <a
              key={item.id}
              href={item.href}
              aria-current={item.id === current ? 'page' : undefined}
              className={cn(
                'border-b-2 border-transparent pb-3.5 text-[0.875rem]',
                item.id === current
                  ? 'border-foreground text-foreground font-medium'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {item.label}
            </a>
          ))}
        </nav>
      </div>
    </header>
  );
}

function SiteFooter() {
  return (
    <footer className="bg-muted/30 mt-8">
      <div className="text-muted-foreground mx-auto grid w-full max-w-[68rem] gap-x-10 gap-y-3 px-5 py-8 text-xs sm:px-8 md:grid-cols-[minmax(0,1fr)_auto]">
        <p className="font-mono text-[0.6875rem] tracking-[0.1em] uppercase">Into the Scrape-Verse</p>
        <div className="max-w-[86ch] space-y-1.5">
          <p>
            Three Bright Data Scraper Studio collectors. Nothing here parses HTML. Built for Bright
            Data &times; WeMakeDevs.
          </p>
          <p>
            Every page is rendered at build time from captures committed in this repository, so the
            site and the evidence cannot disagree. Zero runtime dependencies, no JavaScript.
          </p>
        </div>
      </div>
    </footer>
  );
}

// ---------------------------------------------------------------------------
// The provenance gutter
// ---------------------------------------------------------------------------

export interface BandProps {
  id?: string | undefined;
  /**
   * What kind of thing the provenance names: `read from`, `computed by`, `measured on`.
   *
   * Optional, with `source`. Five of these down one page stopped being a claim and became a
   * device, and holding a 13rem column open for two lines of 11px mono made every page read as a
   * spec with margin notes rather than as a product.
   */
  sourceKind?: string | undefined;
  /** The file or the call. Set in mono; this is the thing a reader can go and check. */
  source?: string | undefined;
  title: React.ReactNode;
  /** One sentence. If it restates the table underneath, it does not belong here. */
  lede?: React.ReactNode;
  /** Sits opposite the title: a badge, a count, a switch. */
  aside?: React.ReactNode;
  children: React.ReactNode;
  className?: string | undefined;
}

/**
 * One band of the page: a heading, the content, and a line saying where the content came from.
 *
 * The provenance survives, because it is the one property this whole project rests on. What
 * changed is where it sits. It used to own a fixed left column on every section, which pushed the
 * content into two thirds of the page and left a tall empty margin down the side of all five
 * pages. It is now one quiet line beneath the block it describes, which is also where a reader
 * looks once they want to check something rather than before they have read it.
 */
export function Band({
  id,
  sourceKind,
  source,
  title,
  lede,
  aside,
  children,
  className,
}: BandProps) {
  return (
    <section id={id} className={cn('mt-20 first:mt-0', className)}>
      <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
        <div className="min-w-0">
          <h2 className="text-title max-w-[34ch] text-balance">{title}</h2>
          {lede === undefined ? null : (
            <p className="text-muted-foreground rich mt-2.5 max-w-[68ch] text-[0.9375rem]">
              {lede}
            </p>
          )}
        </div>
        <div className="shrink-0 pt-1.5">{aside}</div>
      </div>
      <div className="mt-7">{children}</div>
      {sourceKind === undefined && source === undefined ? null : (
        <p className="text-muted-foreground/80 mt-4 font-mono text-[0.6875rem]">
          {sourceKind === undefined ? null : <span className="uppercase tracking-[0.09em]">{sourceKind} </span>}
          {source}
        </p>
      )}
    </section>
  );
}

export function PageHead({
  kicker,
  title,
  children,
  aside,
}: {
  kicker: React.ReactNode;
  title: React.ReactNode;
  children?: React.ReactNode;
  aside?: React.ReactNode;
}) {
  return (
    <header className="mb-4">
      <p className="text-muted-foreground font-mono text-[0.6875rem] tracking-[0.11em] uppercase">
        {kicker}
      </p>
      <h1 className="text-display mt-5 max-w-[26ch] text-balance">{title}</h1>
      {children === undefined ? null : (
        <div className="text-muted-foreground rich text-lede mt-6 max-w-[58ch]">{children}</div>
      )}
      {aside}
    </header>
  );
}

/** A quiet caption under a card or a table. The place for a caveat, not for an argument. */
export function Footnote({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <p className={cn('text-muted-foreground rich mt-2.5 max-w-[92ch] text-xs', className)}>
      {children}
    </p>
  );
}

// ---------------------------------------------------------------------------
// The fraction
// ---------------------------------------------------------------------------

export type Verdict = 'good' | 'bad' | 'quiet';

const VERDICT_INK: Readonly<Record<Verdict, string>> = {
  good: 'text-ok-ink',
  bad: 'text-danger-ink',
  quiet: 'text-muted-foreground',
};

export interface FractionProps {
  n: number;
  d: number;
  verdict?: Verdict | undefined;
  /** `lg` for a scorecard, `md` inside a table. */
  size?: 'lg' | 'md' | undefined;
  /** Suppressed where the rate would repeat what the row already says. */
  showPercent?: boolean | undefined;
}

/** `60/80 75%`. The numerator is never rendered without the denominator beside it. */
export function Fraction({ n, d, verdict, size = 'md', showPercent = true }: FractionProps) {
  const large = size === 'lg';
  return (
    <span className="tnum inline-flex items-baseline gap-px">
      <span
        className={cn(
          'font-semibold',
          large ? 'text-[1.875rem] tracking-[-0.03em]' : 'text-[0.9375rem] tracking-[-0.01em]',
          verdict === undefined ? '' : VERDICT_INK[verdict],
          verdict === 'quiet' ? 'font-medium' : '',
        )}
      >
        {n}
      </span>
      <span className={cn('text-muted-foreground', large ? 'text-[0.9375rem]' : 'text-xs')}>
        /{d}
      </span>
      {showPercent && d !== 0 ? (
        <span className={cn('text-muted-foreground ml-1.5', large ? 'text-xs' : 'text-[0.6875rem]')}>
          {Math.round((n / d) * 100)}%
        </span>
      ) : null}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Counters
// ---------------------------------------------------------------------------

export interface StatOptions {
  label: string;
  value: string;
  unit?: string | undefined;
  verdict?: Verdict | undefined;
}

/**
 * The counter strip: a labelled list, not a decorated `div`.
 *
 * Six tiles used to be drawn as a grid of hairlines: an outer border, a rule above every tile and
 * a rule down its left side, which on a wrapping row came to thirteen lines for six numbers. Space
 * separates them now. No rules at all, in either direction.
 *
 * Colour means "act on me", so a tile reading zero stays grey. It is a `<dl>` inside a labelled
 * `<section>` because an `aria-label` on a bare `div` is ignored by screen readers.
 */
export function StatStrip({ stats, label }: { stats: readonly StatOptions[]; label: string }) {
  return (
    <section aria-label={label}>
      <dl className="flex flex-wrap gap-y-5">
        {stats.map((stat) => (
          <div
            key={stat.label}
            className={cn(
              'flex-1 basis-[10.5rem] pr-6',
            )}
          >
            <dt className="text-muted-foreground text-xs">{stat.label}</dt>
            <dd
              className={cn(
                'tnum mt-1 text-[1.375rem] font-semibold tracking-[-0.02em]',
                stat.verdict === undefined ? '' : VERDICT_INK[stat.verdict],
              )}
            >
              {stat.value}
              {stat.unit === undefined ? null : (
                <span className="text-muted-foreground ml-1 text-xs font-normal tracking-normal">
                  {stat.unit}
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

// ---------------------------------------------------------------------------
// The product surface
// ---------------------------------------------------------------------------

/**
 * The board, shown as a product rather than as a table in a paragraph.
 *
 * A title bar carrying the route and the moment the prices were last confirmed, then the grid, on
 * its own ground and lifted off the page. The bar is honest: the path is the page this really is
 * and the time is read off the capture, so the chrome is not a costume.
 */
export function Surface({
  path,
  meta,
  children,
  className,
}: {
  /** The route this surface is showing, e.g. `priceguard / board`. */
  path: string;
  /** Sits at the right of the bar. The capture time, not a decoration. */
  meta?: React.ReactNode;
  children: React.ReactNode;
  className?: string | undefined;
}) {
  return (
    <div className={cn('surface', className)}>
      <div className="surface-bar">
        <span className="surface-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="truncate">{path}</span>
        {meta === undefined ? null : <span className="ml-auto flex-none">{meta}</span>}
      </div>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Terminal
// ---------------------------------------------------------------------------

/**
 * One command, and the bytes it actually printed.
 *
 * The transcripts are captured output, escape codes and all, by
 * `scripts/capture-transcripts.sh`. See `src/site/ansi.ts`.
 *
 * **Nothing scrolls inside this.** Every block used to be a fixed-height box with its own
 * scrollbar, so a page of ten commands was ten independent scrollers and a reader had to fight
 * each one to see the output they came for. It is a `<details>` now: ten command lines you can
 * scan, and the one you care about opens in flow and takes whatever height it needs. The most
 * useful command on the page is open to begin with; the rest are one click.
 *
 * The `$` sits in its own element and is unselectable, so a reader can drag the line and paste it
 * without editing out a prompt they never typed.
 */
export function Terminal({
  command,
  note,
  html,
  open,
}: {
  command: string;
  note: string;
  html: string;
  /** Open on load. Reserved for the one command a first-time reader should see running. */
  open?: boolean | undefined;
}) {
  const lines = html.split('\n').length;
  return (
    <details className="tx surface" open={open}>
      <summary className="surface-bar">
        <span className="surface-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <code className="truncate text-[0.75rem] font-semibold">
          <span aria-hidden="true" className="text-muted-foreground mr-1.5 select-none">
            $
          </span>
          {command}
        </code>
        <span className="ml-auto flex flex-none items-center gap-2">
          <span className="hidden sm:inline">{note}</span>
          <span className="tx-mark" aria-hidden="true">
            ⌄
          </span>
          <span className="sr-only">
            {lines} lines of output
          </span>
        </span>
      </summary>
      <pre
        className="m-0 overflow-x-auto p-4 text-[0.71875rem] leading-[1.55]"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </details>
  );
}

// ---------------------------------------------------------------------------
// Disclosure
// ---------------------------------------------------------------------------

/**
 * A `<details>` in the shadcn idiom, and the reason `title=` is gone from the board.
 *
 * A tooltip attribute is invisible on a touch screen, unreachable from a keyboard and read
 * inconsistently by screen readers, so the 63 provenance notes on the board were, in practice,
 * available to a mouse on a desktop and to nobody else. This opens in flow, which also means the
 * grid's own horizontal scroller cannot clip it.
 */
export function Disclosure({
  summary,
  label,
  children,
  className,
}: {
  summary: React.ReactNode;
  /** What opening it reveals, for a screen reader. */
  label: string;
  children: React.ReactNode;
  className?: string | undefined;
}) {
  return (
    <details className={cn('disclosure', className)}>
      <summary aria-label={label}>{summary}</summary>
      <div className="disclosure-panel">{children}</div>
    </details>
  );
}

/** Rich copy that arrives as markup because it carries a link or an inline code span. */
export function Rich({
  html,
  className,
  as = 'div',
}: {
  html: string;
  className?: string | undefined;
  as?: 'div' | 'p' | 'span';
}) {
  const Tag = as;
  return <Tag className={cn('rich', className)} dangerouslySetInnerHTML={{ __html: html }} />;
}
