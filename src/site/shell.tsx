/**
 * The shell every page is poured into, and the handful of components that carry the argument.
 *
 * Seven pages, one document, one stylesheet. The visual language is shadcn/ui's, its components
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
 * There is one script, on the pages that carry the live control, and a page renders and reads
 * completely with it blocked. The zero-script interactions, the capture switch on `/heal`, the
 * per-cell provenance on `/board`, are a `:checked` radio and a `<details>`, styled in `app.css`.
 */

import type * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { cn, Icon } from './ui/index.js';
import { CLIENT_FILE } from './client.js';
import { STYLESHEET_FILE, type Stylesheet } from './styles.js';

/** The repository, linked from every page. A submission with no route to its own source is worse. */
export const REPO_URL = 'https://github.com/ashutosh887/priceguard';

/**
 * The deployed origin, and the social card every page points at.
 *
 * Scrapers resolve `og:image` and `og:url` only when they are absolute, which is why these are
 * built here rather than left relative like every other reference on the site.
 */
export const SITE_URL = 'https://trypriceguard.vercel.app';
const SOCIAL_IMAGE_PATH = '/og.png';
const SOCIAL_IMAGE_ALT =
  'PriceGuard. It watches the rows a scraper returns, not the job status.';

export type PageId = 'overview' | 'board' | 'jobs' | 'try' | 'proof' | 'heal' | 'cli';

interface NavItem {
  id: PageId;
  href: string;
  label: string;
}

/**
 * The seven pages, in reading order.
 *
 * `cleanUrls` is on in `vercel.json`, so `/board` serves `board.html`, the hrefs here and the
 * filenames `src/cli/site.ts` writes are the same list, which is why both come from this array.
 */
export const NAV: readonly NavItem[] = [
  { id: 'overview', href: '/', label: 'Overview' },
  { id: 'board', href: '/board', label: 'Board' },
  { id: 'jobs', href: '/jobs', label: 'Jobs' },
  { id: 'try', href: '/try', label: 'Try a break' },
  { id: 'proof', href: '/proof', label: 'Measurement' },
  { id: 'heal', href: '/heal', label: 'The repair' },
  { id: 'cli', href: '/cli', label: 'Run it' },
];

/**
 * A path in this repository, as a link to it.
 *
 * The provenance line's whole claim is that a reader can go and check the file. It was printing
 * `fixtures/heldout/WAYBACK-CROMA` as inert grey text, which asks for trust and offers no way to
 * verify, which is the opposite of the point. A glob or a directory links to the directory, because
 * GitHub cannot resolve a wildcard.
 */
export function repoHref(path: string): string {
  const clean = path.replace(/\/+$/, '');
  const glob = clean.indexOf('*');
  const target = glob === -1 ? clean : clean.slice(0, clean.lastIndexOf('/', glob));
  const kind = glob === -1 && /\.[a-z]+$/.test(clean) ? 'blob' : 'tree';
  return `${REPO_URL}/${kind}/main/${target}`;
}

/** A linked path, set in mono. `↗` because it leaves the site. */
export function RepoPath({ path, className }: { path: string; className?: string | undefined }) {
  return (
    <a
      href={repoHref(path)}
      rel="noreferrer"
      className={cn('hover:text-foreground decoration-border underline underline-offset-[3px] hover:decoration-current', className)}
    >
      {path}
      <span aria-hidden="true" className="ml-0.5 opacity-60">
        ↗
      </span>
    </a>
  );
}

/** The file each page is written to, keyed by the id the nav uses. */
export const PAGE_FILES: Readonly<Record<PageId, string>> = {
  overview: 'index.html',
  board: 'board.html',
  jobs: 'jobs.html',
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
   * Load the one script this site has.
   *
   * Only the pages carrying the live control ask for it, and they render and read completely
   * without it. The default is off, so a page has to opt in rather than inherit a script it does
   * not use.
   */
  live?: boolean | undefined;
  /**
   * Where the CSS comes from. A relative file for the deployed pages; the bytes themselves for
   * `npm run board`, which serves one self-contained document and has no directory behind it.
   */
  stylesheet?: Stylesheet | undefined;
}

/**
 * The favicon, as bytes in the document.
 *
 * The mark, inverted so it reads at 16px: a dark tile, two full-width rows, and the middle row
 * short and in the accent. Same meaning as the wordmark's mark, which is the point of a favicon.
 *
 * A data URI rather than a file because the site loads nothing from another origin and there is no
 * asset pipeline. `xmlns` is not optional here: a browser will not render an SVG favicon without
 * it.
 */
const FAVICON =
  `data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
      '<rect width="32" height="32" rx="7.5" fill="#0f1115"/>' +
      '<rect x="7" y="8.25" width="18" height="3.5" rx="1.75" fill="#f2f4f7"/>' +
      '<rect x="7" y="14.25" width="8.5" height="3.5" rx="1.75" fill="#22b8e0"/>' +
      '<rect x="7" y="20.25" width="18" height="3.5" rx="1.75" fill="#f2f4f7"/>' +
      '</svg>',
  )}`;

export function renderPage(options: PageOptions, body: React.ReactNode): string {
  const sheet: Stylesheet = options.stylesheet ?? { href: STYLESHEET_FILE };
  const title = options.title === 'PriceGuard' ? 'PriceGuard' : `${options.title} · PriceGuard`;
  const builtFile = PAGE_FILES[options.current];
  const pagePath = builtFile === 'index.html' ? '/' : `/${builtFile.replace(/\.html$/, '')}`;
  const socialImage = `${SITE_URL}${SOCIAL_IMAGE_PATH}`;

  const html = renderToStaticMarkup(
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <title>{title}</title>
        <meta name="description" content={options.description} />
        <link rel="icon" href={FAVICON} />
        <link rel="apple-touch-icon" href={FAVICON} />
        <meta name="theme-color" content="#0f1115" />
        {/* What a pasted link unfurls into. Absolute URLs: scrapers do not resolve relative ones. */}
        <meta property="og:type" content="website" />
        <meta property="og:site_name" content="PriceGuard" />
        <meta property="og:title" content={title} />
        <meta property="og:description" content={options.description} />
        <meta property="og:url" content={`${SITE_URL}${pagePath}`} />
        <meta property="og:image" content={socialImage} />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta property="og:image:alt" content={SOCIAL_IMAGE_ALT} />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={title} />
        <meta name="twitter:description" content={options.description} />
        <meta name="twitter:image" content={socialImage} />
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
        {options.live === true ? <script src={CLIENT_FILE} defer /> : null}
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
    <header className="topbar">
      <div className="mx-auto flex w-full max-w-[68rem] flex-wrap items-center gap-x-7 gap-y-2 px-5 py-3.5 sm:px-8">
        <a
          href="/"
          className="flex items-center gap-2 text-[1.0625rem] font-bold tracking-[-0.03em]"
        >
          <Mark />
          PriceGuard
        </a>
        <nav className="ml-auto flex flex-wrap items-center gap-x-5" aria-label="Pages">
          {NAV.map((item) => (
            <a
              key={item.id}
              href={item.href}
              aria-current={item.id === current ? 'page' : undefined}
              className={cn(
                'nav-link text-[0.875rem]',
                item.id === current
                  ? 'text-foreground font-medium'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {item.label}
            </a>
          ))}
          <a
            href={REPO_URL}
            rel="noreferrer"
            aria-label="This project on GitHub"
            className="text-muted-foreground hover:text-foreground text-[1.0625rem]"
          >
            <Icon name="github" />
          </a>
        </nav>
      </div>
    </header>
  );
}

/**
 * The footer: where to go next, and who to check with.
 *
 * It used to be two paragraphs restating the architecture, which is a thing the pages above have
 * already proved and a thing nobody reads at the bottom of a page. A footer's job is navigation and
 * attribution.
 */
function SiteFooter() {
  return (
    <footer className="bg-muted/35 mt-24">
      <div className="mx-auto w-full max-w-[68rem] px-5 py-12 sm:px-8">
        <div className="flex flex-wrap items-start justify-between gap-x-12 gap-y-8">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-[1.0625rem] font-bold tracking-[-0.03em]">
              <Mark />
              PriceGuard
            </p>
            {/*
             * Nine words, down from eighteen, on all six pages. The rest of the sentence, that the
             * repair keeps the collector id, is the whole of `/heal` and does not need saying in a
             * footer as well.
             */}
            <p className="text-muted-foreground mt-2 max-w-[36ch] text-[0.8125rem]">
              Notices the scraper that reports success and returns nothing.
            </p>
            <a
              href={REPO_URL}
              rel="noreferrer"
              className="text-signal mt-4 inline-flex items-center gap-1.5 text-[0.8125rem] font-medium"
            >
              <Icon name="github" />
              Source on GitHub
            </a>
          </div>

          <nav aria-label="Site pages" className="min-w-0">
            <p className="text-muted-foreground font-mono text-[0.625rem] tracking-[0.11em] uppercase">
              Pages
            </p>
            <ul className="mt-3 grid gap-x-10 gap-y-1.5 sm:grid-cols-2">
              {NAV.map((item) => (
                <li key={item.id}>
                  <a
                    href={item.href}
                    className="text-muted-foreground hover:text-foreground text-[0.8125rem]"
                  >
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </div>

        <p className="text-muted-foreground/75 mt-10 text-xs">
          Bright Data &times; WeMakeDevs, Into the Scrape-Verse.
        </p>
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
          {sourceKind === undefined ? null : (
            <span className="uppercase tracking-[0.09em]">{sourceKind} </span>
          )}
          {source === undefined ? null : looksLikeRepoPath(source) ? (
            <RepoPath path={source} />
          ) : (
            source
          )}
        </p>
      )}
    </section>
  );
}

/** A bare repository path, as opposed to a sentence like "a fresh clone, no API key". */
function looksLikeRepoPath(source: string): boolean {
  return /^(fixtures|examples|src|schemas|seeds|tests|scripts|public)\/[A-Za-z0-9_./*-]+$/.test(source);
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
  /**
   * A stable handle for a tile whose number can change after the page has loaded.
   *
   * Only the board's strip sets it. It becomes `data-stat`, which is what the live control looks
   * the tile up by when a refresh recomputes the totals; without it a counter would keep showing
   * the number the deploy rendered while the grid below it showed a newer one.
   */
  id?: string | undefined;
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
            {...(stat.id === undefined ? {} : { 'data-stat': stat.id })}
          >
            <dt className="text-muted-foreground text-xs">{stat.label}</dt>
            <dd
              className={cn(
                'tnum mt-1 text-[1.375rem] font-semibold tracking-[-0.02em]',
                stat.verdict === undefined ? '' : VERDICT_INK[stat.verdict],
              )}
              data-stat-verdict={stat.verdict ?? 'none'}
            >
              <span data-stat-value>{stat.value}</span>
              {stat.unit === undefined ? null : (
                <span
                  className="text-muted-foreground ml-1 text-xs font-normal tracking-normal"
                  data-stat-unit
                >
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
// The live control
// ---------------------------------------------------------------------------

/**
 * "This is what the page is showing. Recompute it."
 *
 * The honest framing of a static site with two stores behind it. Every page here is rendered at
 * deploy time from the captures committed in the repository, so between deploys it cannot show a
 * night that landed afterwards and it cannot show a price ageing past its freshness window either.
 * This control closes both gaps without putting a database on the render path: it recomputes the
 * board from whichever store answered and repaints the cells on screen.
 *
 * Self-contained on purpose. It takes no required props and reads no page state, so any page that
 * carries a board or a slice of one can drop in `<LiveControl />` and set `live: true` on its
 * `renderPage` options, and the script finds whatever cells that page happens to have rendered.
 *
 * Server-rendered in its correct no-script state, which is now the *visible* state: the button is
 * there, the sentences say what the page is showing, and the script's only job is to make the button
 * work and to keep those sentences current. It used to be hidden until `/api/status` answered, and
 * when the Atlas access list refused the connection the endpoint answered 503, the script took its
 * failure branch, and every visitor got a hidden control and an error toast about a database they
 * have never heard of. A control a visitor cannot see is worse than one that reports a limitation.
 *
 * The hour-long limit, when there is one, is enforced in MongoDB and not here. A limit a client can
 * decide is not a limit. There is deliberately no limit on the committed-captures path: it reads
 * files that ship with the function, loads no retailer page and spends no Bright Data credit, so
 * there is nothing for a limit to protect.
 */
export function LiveControl({ capturedAt }: { capturedAt?: string | undefined } = {}) {
  return (
    <div data-live className="bg-muted/40 mt-6 rounded-xl px-4 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div className="min-w-0">
          {/*
           * True as rendered, on every page load, whatever the archive holds: the page was built
           * from the committed captures. It stops being true the moment a refresh pulls the
           * archive, so the script rewrites it then and not before.
           */}
          <p className="text-[0.8125rem] font-medium" data-live-showing>
            Showing the captures committed in this repository
          </p>
          <p className="text-muted-foreground mt-0.5 text-[0.8125rem]" data-live-since>
            {capturedAt === undefined
              ? 'Every price on this page carries the capture that confirmed it.'
              : `Newest committed capture ${capturedAt}.`}
          </p>
          {/*
           * True on every load whatever the store later answers: the page was rendered from the
           * captures committed with it, so that is what a visitor is reading. Saying so here makes
           * the fixtures path a described design rather than a grey absence, and it cannot go
           * stale: even after a refresh pulls the archive, the build fact stands.
           */}
          <p className="text-muted-foreground mt-0.5 text-[0.8125rem]" data-live-built>
            Built from the captures committed with this page (<code>fixtures/live</code>), so what
            you read is exactly what shipped.
          </p>
        </div>
        {/*
         * Hidden in the markup and revealed by the script the moment it runs, before any request is
         * made. A button that needs JavaScript to do anything should not be painted on a page that
         * has none, and revealing it is now unconditional: whether the archive answers has nothing
         * to do with whether a visitor gets a control.
         */}
        <button
          type="button"
          data-live-trigger
          hidden
          className="bg-signal hover:opacity-90 inline-flex h-9 flex-none items-center rounded-lg px-3.5 text-[0.875rem] font-medium text-white disabled:cursor-not-allowed disabled:opacity-55"
        >
          Refresh the board
        </button>
      </div>
      {/*
       * What a refresh reads, and what it costs. Filled in by the script once the endpoint has said
       * which store is answering; the server-rendered sentence is the one that is true either way,
       * so a reader with the script blocked is told something correct rather than something hedged.
       */}
      <p className="text-muted-foreground mt-2 text-[0.8125rem]" data-live-archive>
        A refresh re-runs the projection over a store of captures. It never runs the scraper, so it
        spends no Bright Data credits.
      </p>
      <p className="text-muted-foreground mt-2 text-[0.8125rem]" data-live-detail hidden />

      <dialog data-live-dialog className="live-dialog">
        <p className="text-[0.9375rem] font-semibold">Recompute the board?</p>
        {/*
         * Two facts, nineteen words. What it reads, and what it costs. The script replaces this
         * with the version for whichever store answered, which names the store and, on the archive
         * path, the hour.
         */}
        <p
          className="text-muted-foreground mt-2 max-w-[52ch] text-[0.8125rem]"
          data-live-dialog-body
        >
          Recomputes the board from the store. It never runs the scraper, so it spends no Bright
          Data credits.
        </p>
        <div className="mt-5 flex flex-wrap justify-end gap-2.5">
          <button
            type="button"
            data-live-cancel
            className="text-foreground bg-muted/60 hover:bg-muted inline-flex h-9 items-center rounded-lg px-3.5 text-[0.875rem] font-medium"
          >
            Cancel
          </button>
          <button
            type="button"
            data-live-confirm
            className="bg-signal hover:opacity-90 inline-flex h-9 items-center rounded-lg px-3.5 text-[0.875rem] font-medium text-white"
          >
            Recompute
          </button>
        </div>
      </dialog>
    </div>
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
  live,
}: {
  /** The route this surface is showing, e.g. `priceguard / board`. */
  path: string;
  /** Sits at the right of the bar. The capture time, not a decoration. */
  meta?: React.ReactNode;
  children: React.ReactNode;
  className?: string | undefined;
  /**
   * Let the live control rewrite this bar after a refresh.
   *
   * Off by default, and deliberately opt-in rather than automatic: every surface on the site has
   * its own sentence in the bar, and a control that overwrote all of them with the board's phrasing
   * would replace an accurate line with a wrong one. The board's own bar asks for it, because the
   * two numbers in it are the board's totals and a refresh changes them.
   */
  live?: boolean | undefined;
}) {
  return (
    <div className={cn('surface', className)}>
      <div className="surface-bar">
        <span className="surface-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="truncate" {...(live === true ? { 'data-surface-path': '' } : {})}>
          {path}
        </span>
        {meta === undefined ? null : (
          <span
            className="ml-auto flex-none"
            {...(live === true ? { 'data-surface-meta': '' } : {})}
          >
            {meta}
          </span>
        )}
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
