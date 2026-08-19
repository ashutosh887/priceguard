/**
 * The shell every page is poured into, and the handful of components that carry the argument.
 *
 * Five pages, one document, one stylesheet. The visual language is shadcn/ui's — its components
 * are vendored under `src/site/ui/`, its token names are in `app.css` — and the three ideas that
 * are this site's own are here:
 *
 * - **The rail.** A 2px rule on the leading edge of a card, a row or a column, coloured by
 *   verdict. Red is the broken side or a limit of this project; green is the repaired side or the
 *   claim it makes; cyan is something a reader can act on. It means the same thing on every page.
 * - **The fraction.** `60/80 75%`, numerator loud, denominator quiet, rate quieter still. Every
 *   claim here is a fraction, and a catch rate printed without its denominator is the number that
 *   should get a submission thrown out — so the component cannot render one without the other.
 * - **The provenance gutter.** Every band on the site names, in its left margin, the committed
 *   file or the function its numbers came from. It is the project's one claim made visible: the
 *   deployed page and the repository cannot disagree, and the page says where to check.
 *
 * There is no JavaScript. The two interactions — the capture switch on `/heal`, the per-cell
 * provenance on `/board` — are a `:checked` radio and a `<details>`, styled in `app.css`.
 */

import type * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { cn } from './ui/index.js';
import { STYLESHEET_FILE, type Stylesheet } from './styles.js';

export type PageId = 'overview' | 'board' | 'proof' | 'heal' | 'cli';

interface NavItem {
  id: PageId;
  href: string;
  label: string;
}

/**
 * The five pages, in reading order.
 *
 * `cleanUrls` is on in `vercel.json`, so `/board` serves `board.html` — the hrefs here and the
 * filenames `src/cli/site.ts` writes are the same list, which is why both come from this array.
 */
export const NAV: readonly NavItem[] = [
  { id: 'overview', href: '/', label: 'Overview' },
  { id: 'board', href: '/board', label: 'Board' },
  { id: 'proof', href: '/proof', label: 'Measurement' },
  { id: 'heal', href: '/heal', label: 'The repair' },
  { id: 'cli', href: '/cli', label: 'Run it' },
];

/** The file each page is written to, keyed by the id the nav uses. */
export const PAGE_FILES: Readonly<Record<PageId, string>> = {
  overview: 'index.html',
  board: 'board.html',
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
  /** Pinned above the nav, full-bleed. Only ever the synthetic-data warning. */
  banner?: React.ReactNode;
  /**
   * Where the CSS comes from. A relative file for the deployed pages; the bytes themselves for
   * `npm run board`, which serves one self-contained document and has no directory behind it.
   */
  stylesheet?: Stylesheet | undefined;
}

export function renderPage(options: PageOptions, body: React.ReactNode): string {
  const sheet: Stylesheet = options.stylesheet ?? { href: STYLESHEET_FILE };
  const title = options.title === 'PriceGuard' ? 'PriceGuard' : `${options.title} — PriceGuard`;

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
        {options.banner}
        <Topbar current={options.current} />
        <main id="main" className="mx-auto w-full max-w-[76rem] px-5 pt-9 pb-20 sm:px-8">
          {body}
        </main>
        <SiteFooter />
      </body>
    </html>,
  );

  return `<!doctype html>\n${html}\n`;
}

function Topbar({ current }: { current: PageId }) {
  return (
    <header className="bg-background/95 border-b">
      <div className="mx-auto flex w-full max-w-[76rem] flex-wrap items-baseline gap-x-6 gap-y-1 px-5 py-3.5 sm:px-8">
        <a href="/" className="font-mono text-[0.9375rem] font-semibold tracking-tight">
          PriceGuard
        </a>
        <p className="text-muted-foreground border-border hidden border-l pl-3 text-xs sm:block">
          Drift detection for scrapers that break silently
        </p>
        <nav className="-mb-3.5 ml-auto flex flex-wrap gap-x-5" aria-label="Pages">
          {NAV.map((item) => (
            <a
              key={item.id}
              href={item.href}
              aria-current={item.id === current ? 'page' : undefined}
              className={cn(
                'border-b-2 border-transparent pb-3 text-[0.8125rem]',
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
    <footer className="bg-muted/30 border-t">
      <div className="text-muted-foreground mx-auto grid w-full max-w-[76rem] gap-x-10 gap-y-3 px-5 py-6 text-xs sm:px-8 md:grid-cols-[13rem_minmax(0,1fr)]">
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
// The honesty banner
// ---------------------------------------------------------------------------

/**
 * Pinned to the top of the viewport rather than scrolled with the page, so there is no scroll
 * position — and no cropped screenshot — where a reader sees a number without the warning in
 * frame. It is the one loud element on the site, and it is loud on purpose.
 */
export function Banner({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div
      role="alert"
      className="bg-destructive text-destructive-foreground sticky top-0 z-30 border-b border-black/10"
    >
      <div className="mx-auto w-full max-w-[76rem] px-5 py-2.5 sm:px-8">
        <p className="text-[0.8125rem] font-semibold">{title}</p>
        <div className="rich mt-0.5 max-w-[96ch] text-[0.8125rem] opacity-92">{children}</div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The provenance gutter
// ---------------------------------------------------------------------------

export interface BandProps {
  id?: string | undefined;
  /** What kind of thing the gutter names: `read from`, `computed by`, `captured`. */
  sourceKind: string;
  /** The file or the call. Set in mono; this is the thing a reader can go and check. */
  source: string;
  title: React.ReactNode;
  /** One sentence. If it restates the table underneath, it does not belong here. */
  lede?: React.ReactNode;
  /** Sits opposite the title — a badge, a count, a switch. */
  aside?: React.ReactNode;
  children: React.ReactNode;
  className?: string | undefined;
}

/**
 * One band of the page: a hairline, a provenance label in the left margin, and the content.
 *
 * The gutter is the site's structural device and it encodes the one property the whole project
 * rests on. It is not numbering and it is not decoration: every number on screen came out of a
 * committed file, and the margin says which one.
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
    <section
      id={id}
      className={cn(
        'mt-12 grid gap-x-10 gap-y-4 border-t pt-6 md:grid-cols-[13rem_minmax(0,1fr)]',
        className,
      )}
    >
      <div className="md:pt-px">
        <p className="text-muted-foreground font-mono text-[0.6875rem] tracking-[0.11em] uppercase">
          {sourceKind}
        </p>
        <p className="text-muted-foreground/85 mt-0.5 font-mono text-[0.6875rem] break-words">
          {source}
        </p>
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <h2 className="text-[1.0625rem] leading-snug font-semibold tracking-[-0.015em]">
              {title}
            </h2>
            {lede === undefined ? null : (
              <p className="text-muted-foreground rich mt-1.5 max-w-[74ch] text-[0.8125rem]">
                {lede}
              </p>
            )}
          </div>
          {aside}
        </div>
        <div className="mt-4">{children}</div>
      </div>
    </section>
  );
}

/** The page's one display heading, plus its lede. Mono, because every headline here is a reading. */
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
    <header className="grid gap-x-10 gap-y-5 md:grid-cols-[13rem_minmax(0,1fr)]">
      <p className="text-muted-foreground font-mono text-[0.6875rem] tracking-[0.11em] uppercase md:pt-2">
        {kicker}
      </p>
      <div className="min-w-0">
        <h1 className="font-mono text-display max-w-[30ch] text-balance">{title}</h1>
        {children === undefined ? null : (
          <div className="text-muted-foreground rich mt-4 max-w-[68ch] text-[0.9375rem] leading-relaxed">
            {children}
          </div>
        )}
        {aside}
      </div>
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
 * Colour means "act on me", so a tile reading zero stays grey. It is a `<dl>` inside a labelled
 * `<section>` because an `aria-label` on a bare `div` is ignored by screen readers.
 */
export function StatStrip({ stats, label }: { stats: readonly StatOptions[]; label: string }) {
  return (
    <section aria-label={label} className="bg-card overflow-hidden rounded-lg border">
      <dl className="flex flex-wrap">
        {stats.map((stat) => (
          <div
            key={stat.label}
            className="-mt-px -ml-px flex-1 basis-[10.5rem] border-t border-l px-4 py-3"
          >
            <dt className="text-muted-foreground text-xs">{stat.label}</dt>
            <dd
              className={cn(
                'tnum mt-0.5 text-[1.25rem] font-semibold tracking-[-0.02em]',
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
// Terminal
// ---------------------------------------------------------------------------

/**
 * One command, and the bytes it actually printed.
 *
 * The transcripts are captured output, escape codes and all — see `src/site/ansi.ts`. The `$`
 * sits in its own element and is unselectable, so a reader can drag the line and paste it
 * without editing out a prompt they never typed. Long output scrolls inside the box, and the box
 * is focusable so it scrolls from the keyboard too.
 */
export function Terminal({
  command,
  note,
  html,
}: {
  command: string;
  note: string;
  html: string;
}) {
  return (
    <div className="bg-card overflow-hidden rounded-lg border">
      <div className="bg-muted/50 flex flex-wrap items-baseline justify-between gap-x-5 gap-y-1 border-b px-3.5 py-2.5">
        <p className="min-w-0">
          <span aria-hidden="true" className="text-muted-foreground mr-1.5 select-none">
            $
          </span>
          <code className="text-[0.78125rem] font-semibold break-words">{command}</code>
        </p>
        <span className="text-muted-foreground text-[0.6875rem]">{note}</span>
      </div>
      <pre
        tabIndex={0}
        className="m-0 max-h-[26rem] overflow-auto p-3.5 text-[0.71875rem] leading-[1.55]"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Disclosure
// ---------------------------------------------------------------------------

/**
 * A `<details>` in the shadcn idiom, and the reason `title=` is gone from the board.
 *
 * A tooltip attribute is invisible on a touch screen, unreachable from a keyboard and read
 * inconsistently by screen readers — so the 63 provenance notes on the board were, in practice,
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
