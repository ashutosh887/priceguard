/**
 * The shell every page of the site is poured into — head, tokens, nav, footer.
 *
 * Five pages, one document skeleton, one stylesheet. The pages differ only in their body, so
 * they cannot drift into looking like five different products: a token added here reaches all
 * of them, and a page that wants its own rule passes it in as `styles` and keeps it local.
 *
 * The visual language is shadcn/ui's, rebuilt by hand — the same zinc token names
 * (`--background`, `--foreground`, `--muted`, `--border`, `--radius`), the same HSL-triplet
 * convention so a colour can be tinted where it is used, the same 0.5rem radius, the same
 * border-first surfaces with no shadows, and the system font stack. Nothing is installed to get
 * it and nothing is fetched at runtime: no framework, no CDN, no web font. A page that needs a
 * package manager to open is not evidence anyone can check.
 *
 * Two devices carry the whole site, and both encode something true rather than decorating:
 *
 * - **The rail.** A 2px inset rule on the leading edge of a row or a column, coloured by
 *   verdict. Red where something is broken or missed, green where it was caught or repaired,
 *   plain border where nothing is wrong. It started on the board (a retailer undercutting you)
 *   and it means the same thing on every page.
 * - **The fraction.** `60/80 75%` set with the numerator loud, the denominator quiet and the
 *   rate quieter still. Every claim this project makes is a fraction, and a catch rate printed
 *   without its denominator is exactly the number that should get a submission thrown out — so
 *   the component cannot render one without the other.
 */

import { escapeHtml, joinBlocks } from './html.js';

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

/**
 * The file each page is written to, keyed by the same id the nav uses.
 *
 * `cleanUrls` in `vercel.json` serves `board.html` at `/board`, so these two facts have to agree:
 * a nav link with no file behind it is a dead link on the deployed site. Keeping the filename
 * beside the href is what lets one test check that they still match.
 */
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

export interface PageOptions {
  /** Goes in `<title>`. The site name is appended unless it is already the title. */
  title: string;
  description: string;
  current: PageId;
  /** Pinned above the nav, full-bleed. Only ever the synthetic-data warning. */
  banner?: string | undefined;
  /** Page-local CSS, appended after the shared sheet so it can override it. */
  styles?: string | undefined;
}

export function renderPage(options: PageOptions, body: string): string {
  const title = options.title === 'PriceGuard' ? 'PriceGuard' : `${options.title} — PriceGuard`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(options.description)}">
<style>${STYLES}${options.styles ?? ''}</style>
</head>
<body>
${options.banner ?? ''}
${topbar(options.current)}
<main class="page">
${body}
</main>
${siteFooter()}
</body>
</html>
`;
}

function topbar(current: PageId): string {
  const links = NAV.map((item) => {
    const mark = item.id === current ? ' aria-current="page"' : '';
    return `<a href="${item.href}"${mark}>${escapeHtml(item.label)}</a>`;
  }).join('\n      ');

  return `<header class="topbar">
  <div class="topbar-inner">
    <a class="brand" href="/">PriceGuard</a>
    <p class="brand-tag">Drift detection for scrapers that break silently</p>
    <nav class="nav" aria-label="Pages">
      ${links}
    </nav>
  </div>
</header>`;
}

function siteFooter(): string {
  return `<footer class="sitefoot">
  <div class="sitefoot-inner">
    <p>PriceGuard — built for Into the Scrape-Verse, Bright Data &times; WeMakeDevs. Three Bright Data
    Scraper Studio collectors; nothing here parses HTML.</p>
    <p>Every page is rendered at build time from captures and transcripts committed in the
    repository, so the site and the evidence cannot disagree. Zero runtime dependencies.</p>
  </div>
</footer>`;
}

// ---------------------------------------------------------------------------
// Shared components
// ---------------------------------------------------------------------------

/**
 * The honesty banner.
 *
 * Pinned to the top of the viewport rather than scrolled with the page, so there is no scroll
 * position — and no cropped screenshot — where a reader sees a number without the warning in
 * frame. It is the one loud element on the site, and it is loud on purpose.
 */
export function banner(title: string, bodyHtml: string): string {
  return `<div class="banner" role="alert">
  <div class="banner-inner">
    <p class="banner-title">${escapeHtml(title)}</p>
    <p class="banner-body">${bodyHtml}</p>
  </div>
</div>`;
}

export type Verdict = 'good' | 'bad' | 'quiet';

export interface FractionOptions {
  verdict?: Verdict | undefined;
  /** `lg` for a scorecard, `md` inside a table. */
  size?: 'lg' | 'md' | undefined;
  /** Suppressed where the rate would repeat what the row already says. */
  showPercent?: boolean | undefined;
}

/** `60/80 75%`. The numerator is never rendered without the denominator beside it. */
export function fraction(
  numerator: number,
  denominator: number,
  options: FractionOptions = {},
): string {
  const verdict = options.verdict === undefined ? '' : ` is-${options.verdict}`;
  const size = options.size === 'lg' ? ' frac-lg' : '';
  const percent =
    options.showPercent === false || denominator === 0
      ? ''
      : `<span class="frac-pct">${Math.round((numerator / denominator) * 100)}%</span>`;

  return `<span class="frac${size}${verdict}"><span class="frac-n">${numerator}</span><span class="frac-d">/${denominator}</span>${percent}</span>`;
}

export interface SectionOptions {
  id?: string | undefined;
  kicker?: string | undefined;
  title: string;
  /** One sentence. Anything longer belongs in the body. */
  lede?: string | undefined;
}

export function section(options: SectionOptions, body: string): string {
  return `<section class="block"${options.id === undefined ? '' : ` id="${options.id}"`}>
${joinBlocks([
  '  <div class="block-head">',
  options.kicker === undefined ? '' : `    <p class="kicker">${escapeHtml(options.kicker)}</p>`,
  `    <h2>${escapeHtml(options.title)}</h2>`,
  options.lede === undefined ? '' : `    <p class="lede">${options.lede}</p>`,
  '  </div>',
])}
${body}
</section>`;
}

/** A bordered surface. Everything tabular or terminal-shaped on the site sits in one. */
export function card(body: string, modifier = ''): string {
  return `<div class="card${modifier === '' ? '' : ` ${modifier}`}">\n${body}\n</div>`;
}

/** Wide content scrolls inside its own box; the page never scrolls sideways. */
export function tableWrap(table: string): string {
  return `<div class="table-wrap">\n${table}\n</div>`;
}

export interface StatOptions {
  label: string;
  value: string;
  unit?: string | undefined;
  verdict?: Verdict | undefined;
}

/**
 * The counter strip.
 *
 * Each tile draws its own top and left rule and then pulls back over it, so the strip divides
 * cleanly however many tiles wrap and never leaves a lit empty cell behind. Colour means "act
 * on me", so a tile reading zero stays grey.
 */
export function statStrip(stats: readonly StatOptions[], label: string): string {
  const tiles = stats
    .map((stat) => {
      const verdict = stat.verdict === undefined ? '' : ` is-${stat.verdict}`;
      const unit = stat.unit === undefined ? '' : ` <span class="stat-unit">${escapeHtml(stat.unit)}</span>`;
      return `  <div class="stat${verdict}">
    <span class="stat-label">${escapeHtml(stat.label)}</span>
    <span class="stat-value">${escapeHtml(stat.value)}${unit}</span>
  </div>`;
    })
    .join('\n');

  return `<div class="stats" aria-label="${escapeHtml(label)}">\n${tiles}\n</div>`;
}

/**
 * One command, and the bytes it actually printed.
 *
 * The transcripts are captured output, escape codes and all — see `src/site/ansi.ts`. Long
 * output scrolls inside the box, and the box is focusable so it scrolls from the keyboard too.
 */
export function terminal(command: string, note: string, bodyHtml: string): string {
  return `<div class="term">
  <div class="term-head">
    <span class="term-prompt" aria-hidden="true">$</span><code class="term-cmd">${escapeHtml(command)}</code>
    <span class="term-note">${escapeHtml(note)}</span>
  </div>
  <pre class="term-body" tabindex="0"><code>${bodyHtml}</code></pre>
</div>`;
}

/** A quiet bordered aside. Used for the caveats, which are load-bearing here. */
export function callout(title: string, bodyHtml: string, modifier = ''): string {
  return `<aside class="callout${modifier === '' ? '' : ` ${modifier}`}">
  <p class="callout-title">${escapeHtml(title)}</p>
  <div class="callout-body">${bodyHtml}</div>
</aside>`;
}

// ---------------------------------------------------------------------------
// Styles
//
// Tokens on `:root`, redefined only inside the dark media query. Surfaces are drawn with
// borders rather than shadows, radii all come from `--radius`, and every size is on the same
// 4px step. Four inks and no more: foreground, muted, amber for "getting old", red for "act on
// this", green for "this held". Green and red only ever appear on a verdict.
// ---------------------------------------------------------------------------

const STYLES = `
:root {
  --background: 0 0% 100%;
  --foreground: 240 10% 3.9%;
  --card: 0 0% 100%;
  --muted: 240 4.8% 95.9%;
  --muted-foreground: 240 3.8% 46.1%;
  --border: 240 5.9% 90%;
  --ring: 240 5.9% 10%;
  --danger: 0 72% 51%;
  --danger-ink: 0 72% 44%;
  --danger-foreground: 0 0% 100%;
  --warning-ink: 32 90% 34%;
  --ok-ink: 158 72% 26%;
  --radius: 0.5rem;
  --page-max: 1200px;
  --sans: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
    "Helvetica Neue", Arial, "Noto Sans", sans-serif;
  --mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
}

@media (prefers-color-scheme: dark) {
  :root {
    --background: 240 10% 3.9%;
    --foreground: 0 0% 98%;
    --card: 240 6% 7%;
    --muted: 240 3.7% 15.9%;
    --muted-foreground: 240 5% 64.9%;
    --border: 240 3.7% 15.9%;
    --ring: 240 4.9% 83.9%;
    --danger: 0 63% 31%;
    --danger-ink: 0 91% 71%;
    --danger-foreground: 0 0% 98%;
    --warning-ink: 43 96% 62%;
    --ok-ink: 152 60% 58%;
  }
}

*, *::before, *::after { box-sizing: border-box; }

html { -webkit-text-size-adjust: 100%; }

body {
  margin: 0;
  background: hsl(var(--background));
  color: hsl(var(--foreground));
  font-family: var(--sans);
  font-size: 14px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

code, kbd { font-family: var(--mono); font-size: .92em; }

h1, h2, h3 { margin: 0; letter-spacing: -.02em; line-height: 1.2; font-weight: 600; }
h1 { font-size: 26px; }
h2 { font-size: 18px; letter-spacing: -.015em; }
h3 { font-size: 14px; letter-spacing: -.01em; }
p { margin: 0; }

/* The utility face doing structural work: a label the CLI itself prints. */
.kicker {
  font-family: var(--mono);
  font-size: 11px;
  letter-spacing: .09em;
  text-transform: uppercase;
  color: hsl(var(--muted-foreground));
  margin-bottom: 8px;
}

.lede {
  font-size: 15px;
  color: hsl(var(--muted-foreground));
  max-width: 74ch;
}
.prose p, .prose li { font-size: 14px; color: hsl(var(--muted-foreground)); max-width: 82ch; }
.prose p + p { margin-top: 10px; }
.prose strong { color: hsl(var(--foreground)); font-weight: 600; }

a { color: inherit; }
.prose a, .callout a, .lede a, .sitefoot a, .inline-link {
  color: hsl(var(--foreground));
  text-decoration: underline;
  text-decoration-color: hsl(var(--border));
  text-underline-offset: 3px;
}
.prose a:hover, .callout a:hover, .lede a:hover, .inline-link:hover {
  text-decoration-color: hsl(var(--foreground));
}

/* --- nav ------------------------------------------------------------------ */
.topbar {
  border-bottom: 1px solid hsl(var(--border));
  background: hsl(var(--background));
}
.topbar-inner {
  max-width: var(--page-max);
  margin: 0 auto;
  padding: 14px 24px;
  display: flex;
  align-items: baseline;
  gap: 4px 16px;
  flex-wrap: wrap;
}
.brand {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -.01em;
  text-decoration: none;
}
.brand-tag {
  font-size: 12px;
  color: hsl(var(--muted-foreground));
  padding-left: 12px;
  border-left: 1px solid hsl(var(--border));
}
.nav { display: flex; gap: 2px 4px; margin-left: auto; flex-wrap: wrap; }
.nav a {
  font-size: 13px;
  padding: 4px 2px;
  margin: 0 8px;
  color: hsl(var(--muted-foreground));
  text-decoration: none;
  border-bottom: 2px solid transparent;
}
.nav a:hover { color: hsl(var(--foreground)); }
/* The rail again: the current page is the one with the rule under it. */
.nav a[aria-current="page"] {
  color: hsl(var(--foreground));
  font-weight: 500;
  border-bottom-color: hsl(var(--foreground));
}

/* --- page ----------------------------------------------------------------- */
.page {
  display: block;
  max-width: var(--page-max);
  margin: 0 auto;
  padding: 36px 24px 64px;
}
.block { margin-top: 44px; }
.block:first-child { margin-top: 0; }
.block-head { margin-bottom: 16px; }
.block-head h2 + .lede { margin-top: 6px; }

/* --- the honesty banner --------------------------------------------------- */
.banner {
  position: sticky;
  top: 0;
  z-index: 30;
  background: hsl(var(--danger));
  color: hsl(var(--danger-foreground));
  border-bottom: 1px solid hsl(var(--danger) / .6);
}
.banner-inner { max-width: var(--page-max); margin: 0 auto; padding: 12px 24px; }
.banner-title { font-size: 13px; font-weight: 600; letter-spacing: -.005em; }
.banner-body { font-size: 13px; max-width: 96ch; opacity: .92; margin-top: 2px; }
.banner code { font-weight: 600; }
.banner em { font-style: italic; }

/* --- badge ---------------------------------------------------------------- */
.badge {
  display: inline-flex;
  align-items: center;
  border: 1px solid hsl(var(--border));
  background: hsl(var(--muted));
  color: hsl(var(--muted-foreground));
  border-radius: 9999px;
  padding: 2px 10px;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: .01em;
  white-space: nowrap;
}
.badge-danger {
  background: hsl(var(--danger));
  border-color: hsl(var(--danger));
  color: hsl(var(--danger-foreground));
  font-weight: 600;
}
.badge-inline { margin-left: 10px; letter-spacing: .02em; }

/* --- counter strip -------------------------------------------------------- */
.stats {
  display: flex;
  flex-wrap: wrap;
  background: hsl(var(--card));
  border: 1px solid hsl(var(--border));
  border-radius: var(--radius);
  overflow: hidden;
}
.stat {
  flex: 1 1 170px;
  padding: 14px 16px;
  border-left: 1px solid hsl(var(--border));
  border-top: 1px solid hsl(var(--border));
  margin: -1px 0 0 -1px;
}
.stat-label { display: block; font-size: 12px; color: hsl(var(--muted-foreground)); }
.stat-value {
  display: block;
  margin-top: 2px;
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -.02em;
  font-variant-numeric: tabular-nums;
}
.stat-unit { font-size: 12px; font-weight: 400; letter-spacing: 0; color: hsl(var(--muted-foreground)); }
.stat.is-quiet .stat-value { color: hsl(var(--warning-ink)); }
.stat.is-bad .stat-value { color: hsl(var(--danger-ink)); }
.stat.is-good .stat-value { color: hsl(var(--ok-ink)); }

/* --- the fraction --------------------------------------------------------- */
.frac { display: inline-flex; align-items: baseline; gap: 1px; font-variant-numeric: tabular-nums; }
.frac-n { font-size: 15px; font-weight: 600; letter-spacing: -.01em; }
.frac-d { font-size: 12px; color: hsl(var(--muted-foreground)); }
.frac-pct { font-size: 11px; color: hsl(var(--muted-foreground)); margin-left: 6px; }
.frac-lg .frac-n { font-size: 30px; letter-spacing: -.03em; }
.frac-lg .frac-d { font-size: 15px; }
.frac-lg .frac-pct { font-size: 12px; }
.frac.is-good .frac-n { color: hsl(var(--ok-ink)); }
.frac.is-bad .frac-n { color: hsl(var(--danger-ink)); }
.frac.is-quiet .frac-n { color: hsl(var(--muted-foreground)); font-weight: 500; }

/* --- cards and tables ----------------------------------------------------- */
.card {
  border: 1px solid hsl(var(--border));
  border-radius: var(--radius);
  background: hsl(var(--card));
  overflow: hidden;
}
.card + .card, .card + .callout, .callout + .card { margin-top: 16px; }
.card-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px 20px;
  flex-wrap: wrap;
  padding: 12px 16px;
  border-bottom: 1px solid hsl(var(--border));
}
.card-head h3 { font-size: 13px; }
.card-head .card-note { font-size: 12px; color: hsl(var(--muted-foreground)); }

.table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; }
table { width: 100%; border-collapse: separate; border-spacing: 0; }
thead th {
  background: hsl(var(--muted) / .55);
  border-bottom: 1px solid hsl(var(--border));
  color: hsl(var(--muted-foreground));
  font-size: 12px;
  font-weight: 500;
  text-align: left;
  padding: 10px 16px;
  white-space: nowrap;
}
thead th.num { text-align: right; }

/* Every cell paints the row's own background, so a sticky column keeps its fill (and its
   hover) instead of letting the cells beside it slide under it. */
tbody tr { --row: var(--card); }
tbody tr:hover { --row: 240 4.8% 95.9%; }
@media (prefers-color-scheme: dark) { tbody tr:hover { --row: 240 4% 11%; } }
tbody th, tbody td {
  background: hsl(var(--row));
  border-bottom: 1px solid hsl(var(--border));
  padding: 12px 16px;
  vertical-align: top;
  text-align: left;
  font-weight: 400;
}
tbody tr:last-child th, tbody tr:last-child td { border-bottom: 0; }
tbody tr.is-total th, tbody tr.is-total td {
  background-image: linear-gradient(hsl(var(--muted) / .55), hsl(var(--muted) / .55));
  font-weight: 500;
}
.num { text-align: right; white-space: nowrap; }
td.num, th.num { text-align: right; }

/* --- terminal ------------------------------------------------------------- */
.term {
  border: 1px solid hsl(var(--border));
  border-radius: var(--radius);
  background: hsl(var(--card));
  overflow: hidden;
}
.term + .term { margin-top: 16px; }
.term-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px 20px;
  flex-wrap: wrap;
  padding: 10px 14px;
  border-bottom: 1px solid hsl(var(--border));
  background: hsl(var(--muted) / .5);
}
.term-cmd { font-size: 12.5px; font-weight: 600; margin-right: auto; }
.term-note { font-size: 11px; color: hsl(var(--muted-foreground)); }
.term-body {
  margin: 0;
  padding: 14px;
  max-height: 420px;
  overflow: auto;
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1.5;
  tab-size: 2;
}
.term-body code { font-size: inherit; }
.a-b { font-weight: 700; }
.a-d { color: hsl(var(--muted-foreground)); }
.a-red { color: hsl(var(--danger-ink)); }
.a-green { color: hsl(var(--ok-ink)); }
.a-amber { color: hsl(var(--warning-ink)); }
.a-cyan { color: hsl(var(--muted-foreground)); }

/* --- callout -------------------------------------------------------------- */
.callout {
  border: 1px solid hsl(var(--border));
  border-radius: var(--radius);
  background: hsl(var(--muted) / .4);
  padding: 14px 16px;
}
.callout-title { font-size: 13px; font-weight: 600; }
.callout-body { margin-top: 4px; font-size: 13px; color: hsl(var(--muted-foreground)); max-width: 90ch; }
.callout-body p + p { margin-top: 8px; }
/* The rail, on a box: red means this is a limit, not a feature. */
.callout.is-limit { box-shadow: inset 2px 0 0 0 hsl(var(--danger-ink)); }

blockquote.quote {
  margin: 0;
  padding: 0 0 0 18px;
  box-shadow: inset 2px 0 0 0 hsl(var(--border));
  max-width: 78ch;
}
blockquote.quote p { font-size: 16px; letter-spacing: -.01em; }
blockquote.quote .quote-source { margin-top: 8px; font-size: 12px; color: hsl(var(--muted-foreground)); }

/* --- footnote and footer -------------------------------------------------- */
.footnote { margin-top: 12px; font-size: 12px; color: hsl(var(--muted-foreground)); max-width: 90ch; }
.footnote code { font-size: 11.5px; }

.sitefoot { border-top: 1px solid hsl(var(--border)); background: hsl(var(--muted) / .3); }
.sitefoot-inner {
  max-width: var(--page-max);
  margin: 0 auto;
  padding: 20px 24px 28px;
  font-size: 12px;
  color: hsl(var(--muted-foreground));
}
.sitefoot p { max-width: 92ch; }
.sitefoot p + p { margin-top: 6px; }

:focus-visible { outline: 2px solid hsl(var(--ring)); outline-offset: 2px; }

@media (max-width: 720px) {
  .page { padding: 24px 16px 48px; }
  .banner-inner, .topbar-inner, .sitefoot-inner { padding-left: 16px; padding-right: 16px; }
  .brand-tag { padding-left: 0; border-left: 0; flex-basis: 100%; }
  .nav { margin-left: 0; margin-top: 8px; flex-basis: 100%; }
  .nav a { margin: 0 14px 0 0; }
  h1 { font-size: 22px; }
  .block { margin-top: 36px; }
  tbody th, tbody td { padding: 10px 12px; }
  thead th { padding: 9px 12px; }
}
`;
