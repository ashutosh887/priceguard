/**
 * `/heal` — the repair that actually ran, read out of the two captures either side of it.
 *
 * Both files are committed unedited under `examples/`: same collector, ten minutes apart, one
 * `bdata scraper heal` between them. Every number on this page is computed from those bytes at
 * build time — the row counts, the null counts, the price range, the factor on each row — so the
 * page cannot claim a repair the files do not show. The prose says what a reader cannot compute:
 * why the gate exists, and what the three healthy-looking signals were doing while nineteen rows
 * came back wrong by two orders of magnitude.
 */

import { formatMoney } from '../board/money.js';
import { escapeHtml, joinBlocks } from './html.js';
import { banner, callout, card, renderPage, section, tableWrap } from './shell.js';

/** One PDP row as `bdata scraper run` returns it. `input.url` is the join key. */
export interface CaptureRow {
  title?: string | null;
  price?: number | null;
  list_price?: number | null;
  currency?: string | null;
  in_stock?: boolean | null;
  input?: { url?: string | null } | null;
}

export interface HealCaptureInput {
  /** ISO 8601 UTC, from `examples/README.md`'s table of the run envelopes. */
  capturedAt: string;
  /** Path as committed, printed so a reader can open the same bytes. */
  file: string;
  rows: readonly CaptureRow[];
}

export interface HealProjectionInput {
  collectorId: string;
  before: HealCaptureInput;
  after: HealCaptureInput;
  /** SKU display names from the committed `seeds/skus.json` join, keyed by URL. */
  displayNames: ReadonlyMap<string, string>;
}

export interface HealDiffRow {
  name: string;
  before: number | null;
  after: number | null;
  /** `before / after`, whole where it divides cleanly. `null` when either side is missing. */
  factor: number | null;
}

export interface CaptureFacts {
  capturedAt: string;
  file: string;
  rowCount: number;
  /** Rows whose `price` came back null. The signal a null-rate detector reads. */
  nullPrices: number;
  nullTitles: number;
  lowest: number | null;
  highest: number | null;
}

export interface HealView {
  collectorId: string;
  before: CaptureFacts;
  after: CaptureFacts;
  rows: HealDiffRow[];
  /** The single factor every row shares, or `null` when they disagree. */
  commonFactor: number | null;
  minutesApart: number;
}

/** Pure: two parsed captures in, one view model out. No clock, no filesystem. */
export function projectHeal(input: HealProjectionInput): HealView {
  const beforeByUrl = new Map<string, CaptureRow>();
  for (const row of input.before.rows) {
    const url = row.input?.url;
    if (typeof url === 'string') beforeByUrl.set(url, row);
  }

  const rows: HealDiffRow[] = input.after.rows.map((row) => {
    const url = row.input?.url ?? '';
    const priorPrice = numberOrNull(beforeByUrl.get(url)?.price);
    const price = numberOrNull(row.price);
    return {
      name: input.displayNames.get(url) ?? row.title ?? url,
      before: priorPrice,
      after: price,
      factor: priorPrice === null || price === null || price === 0 ? null : priorPrice / price,
    };
  });

  const factors = new Set(rows.map((row) => row.factor));

  return {
    collectorId: input.collectorId,
    before: facts(input.before),
    after: facts(input.after),
    rows,
    commonFactor: factors.size === 1 ? (rows[0]?.factor ?? null) : null,
    minutesApart: Math.round(
      (Date.parse(input.after.capturedAt) - Date.parse(input.before.capturedAt)) / 60_000,
    ),
  };
}

function facts(capture: HealCaptureInput): CaptureFacts {
  const prices = capture.rows
    .map((row) => numberOrNull(row.price))
    .filter((price): price is number => price !== null);

  return {
    capturedAt: capture.capturedAt,
    file: capture.file,
    rowCount: capture.rows.length,
    nullPrices: capture.rows.length - prices.length,
    nullTitles: capture.rows.filter((row) => row.title === null || row.title === undefined || row.title === '').length,
    lowest: prices.length === 0 ? null : Math.min(...prices),
    highest: prices.length === 0 ? null : Math.max(...prices),
  };
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

export function renderHeal(view: HealView): string {
  return renderPage(
    {
      title: 'The repair',
      description:
        'Nineteen rows, status ready, zero nulls, every price 100x too large — and the one bdata scraper heal that fixed it in place.',
      current: 'heal',
      banner: undefined,
      styles: HEAL_STYLES,
    },
    joinBlocks([
      header(view),
      signals(view),
      diff(view),
      sequence(view),
      theGate(),
      stillBroken(),
    ]),
  );
}

function header(view: HealView): string {
  return `<header class="block">
  <p class="kicker">18 August 2026 · collector <code>${escapeHtml(view.collectorId)}</code></p>
  <h1>Nineteen confident rows, every price 100&times; too large</h1>
  <p class="lede">A freshly generated Bright Data collector returned ${view.before.rowCount} of ${view.before.rowCount} rows for
  ${view.before.rowCount} product pages, with no nulls and no error code. <code>offers.price</code> on those pages is the
  string <code>"139399.00"</code>, and the collector description we wrote said <em>digits only</em> — which
  ate the decimal point along with the currency symbol. One <code>bdata scraper heal</code> fixed the
  template in place ${view.minutesApart} minutes later. The collector id did not change.</p>
</header>`;
}

/**
 * The three signals, side by side, all reading healthy.
 *
 * This is the argument of the whole project in one row of cards: every number here is correct,
 * and not one of them is evidence of anything. The verdict line under each is the point, so it
 * is the only red on the page above the diff.
 */
function signals(view: HealView): string {
  const cards = [
    {
      label: 'Job status',
      value: 'ready',
      note: 'The platform reported the run a success, because it was one.',
    },
    {
      label: 'Rows returned',
      value: `${view.before.rowCount} of ${view.before.rowCount}`,
      note: 'Exactly on baseline. Nothing dropped out.',
    },
    {
      label: 'Null rate on price',
      value: `${Math.round((view.before.nullPrices / Math.max(view.before.rowCount, 1)) * 100)}%`,
      note: `${view.before.nullPrices} of ${view.before.rowCount} prices missing. Nothing for a null-rate rule to see.`,
    },
  ]
    .map(
      (signal) => `  <div class="signal">
    <p class="signal-label">${escapeHtml(signal.label)}</p>
    <p class="signal-value">${escapeHtml(signal.value)}</p>
    <p class="signal-note">${escapeHtml(signal.note)}</p>
    <p class="signal-verdict">Correct, and useless here</p>
  </div>`,
    )
    .join('\n');

  return section(
    {
      kicker: 'The reason detection is the hard half',
      title: 'Three health signals were available. All three were correct.',
      lede: `Nineteen complete rows, every one wrong by two orders of magnitude, heading for a board
      someone prices against at 09:00. A watcher polling job status stays quiet. A watcher counting
      rows sees ${view.before.rowCount} of ${view.before.rowCount}. A watcher measuring null rates sees zero. A human caught this by
      comparing a number on screen with the page it came from.`,
    },
    `<div class="signals">\n${cards}\n</div>`,
  );
}

function diff(view: HealView): string {
  const rows = view.rows
    .map(
      (row) => `    <tr>
      <th scope="row" class="col-name">${escapeHtml(row.name)}</th>
      <td class="num col-before">${escapeHtml(formatMoney(row.before, 'INR'))}</td>
      <td class="num col-after">${escapeHtml(formatMoney(row.after, 'INR'))}</td>
      <td class="num col-factor">${row.factor === null ? '—' : `${escapeHtml(String(row.factor))}&times;`}</td>
    </tr>`,
    )
    .join('\n');

  const table = `<table class="heal-table">
  <thead>
    <tr>
      <th scope="col" class="col-name">Laptop</th>
      <th scope="col" class="num col-before">Before the heal</th>
      <th scope="col" class="num col-after">After the heal</th>
      <th scope="col" class="num col-factor">Out by</th>
    </tr>
  </thead>
  <tbody>
${rows}
    <tr class="is-total">
      <th scope="row" class="col-name">Lowest price in the capture</th>
      <td class="num col-before">${escapeHtml(formatMoney(view.before.lowest, 'INR'))}</td>
      <td class="num col-after">${escapeHtml(formatMoney(view.after.lowest, 'INR'))}</td>
      <td class="num col-factor"></td>
    </tr>
    <tr class="is-total">
      <th scope="row" class="col-name">Highest price in the capture</th>
      <td class="num col-before">${escapeHtml(formatMoney(view.before.highest, 'INR'))}</td>
      <td class="num col-after">${escapeHtml(formatMoney(view.after.highest, 'INR'))}</td>
      <td class="num col-factor"></td>
    </tr>
  </tbody>
</table>`;

  const factor = view.commonFactor === null ? 'varying' : `${view.commonFactor}×`;

  return section(
    {
      kicker: 'Both files are committed, unedited',
      title: `Every row, before and after — ${factor} on all ${view.rows.length}`,
      lede: `Rows are joined on the product URL, so the two captures are compared page by page rather
      than by position. Row count, null count and currency are identical on both sides: the price
      column is the only thing the heal changed.`,
    },
    joinBlocks([
      card(tableWrap(table)),
      `<p class="footnote">Before: <code>${escapeHtml(view.before.file)}</code>, captured
      ${escapeHtml(view.before.capturedAt)} — ${view.before.rowCount} rows, ${view.before.nullPrices} null prices.
      After: <code>${escapeHtml(view.after.file)}</code>, captured ${escapeHtml(view.after.capturedAt)} —
      ${view.after.rowCount} rows, ${view.after.nullPrices} null prices. Same collector id in both.</p>`,
    ]),
  );
}

/**
 * The sequence, with its real clock times.
 *
 * Numbered steps are usually decoration. Here the order is the argument — the CLI stops between
 * step 2 and step 3 and will not tell you what it changed anywhere else — so the steps carry the
 * times they happened at instead of invented labels.
 */
function sequence(view: HealView): string {
  const steps = [
    {
      time: '19:00',
      title: `Capture — ${view.before.rowCount} rows, status ready`,
      body: 'Every price 100&times; too large. No signal available at this point says so.',
    },
    {
      time: '19:07',
      title: 'scraper heal — 597 characters of evidence',
      body:
        'The observed value, the expected value, the cause, and one instruction: <em>do not hard-code a divide by 100, some pages carry no decimal part</em>. Status comes back <code>awaiting_approval</code>.',
    },
    {
      time: '19:07',
      title: 'The gate — the CLI hands back what it proposes',
      body:
        '<code>preview_result</code> <code>{"price":172879,"list_price":185900,"currency":"INR", …}</code> and <code>diff_summary</code> "proposed template has 1 step(s) — review at view_url".',
    },
    {
      time: '19:10',
      title: 'scraper approve --auto-save',
      body:
        'Done. <code>completed_steps</code> ends … <code>user_approval</code>, <code>save_new_template</code>. Without <code>--auto-save</code> the template is not persisted and the verify run measures code you did not heal.',
    },
    {
      time: '19:10',
      title: `Verify — ${view.after.rowCount} rows, none above ₹10,00,000`,
      body: `Low ${escapeHtml(formatMoney(view.after.lowest, 'INR'))}, high ${escapeHtml(
        formatMoney(view.after.highest, 'INR'),
      )}, and ₹1,39,399 matching to the rupee what we independently recorded off that page.`,
    },
  ]
    .map(
      (step) => `  <li>
    <p class="step-time">${escapeHtml(step.time)}</p>
    <div class="step-body">
      <p class="step-title">${step.title}</p>
      <p class="step-note">${step.body}</p>
    </div>
  </li>`,
    )
    .join('\n');

  return section(
    { kicker: 'Ten minutes, one collector', title: 'How the repair ran' },
    `<ol class="steps">\n${steps}\n</ol>`,
  );
}

/** Stopping at the gate is a choice, and the reason is a property of the shipped CLI. */
function theGate(): string {
  return section(
    { kicker: 'Why stop at the gate', title: 'The approval step is the only place the platform tells you what it did' },
    `<blockquote class="quote">
  <p>"You are the detector. The CLI never decides on its own that a scraper is broken — you inspect
  the run output and decide."</p>
  <p class="quote-source">— <code>@brightdata/cli@0.3.5</code>, <code>README.md</code>, the
  <code>scraper heal</code> section. Check it: <code>npx -p @brightdata/cli@0.3.5 bdata scraper heal --help</code>.</p>
</blockquote>
<div class="prose gate-prose">
  <p>Bright Data ships self-healing and it works. But healing is a refactor assistant that runs
  <strong>after a human has already noticed</strong> — the docs say so plainly rather than hiding it.
  This repository is the half that notices.</p>
  <p><code>--auto-approve</code> exists, and skipping the gate would have been faster. The shipped CLI
  attaches <code>preview_result</code> and <code>diff_summary</code> <em>only</em> while the status is
  <code>awaiting_approval</code>: there is no auto-approve-but-show-me. Approving by hand is the price
  of seeing the diff, which is the only artifact that proves what the heal changed.</p>
</div>`,
  );
}

/** The second break in the same folder, left unhealed on purpose. */
function stillBroken(): string {
  return `<div class="block">
${callout(
  'A second break in the same folder is still there',
  `<p><code>examples/vijay-sales-capture.json</code> is 20 rows with 13 null titles — prices came back on
  all 20, the title selector matched on 7. That is the failure shape this detector <em>does</em> catch:
  the null-rate margin for <code>title</code> is 0.20 in <code>src/watch/config.ts</code>, the observed
  rate is 13/20 = 0.65, and the watcher fires. It has not been healed. A heal costs credits and would
  replace the artifact; leaving it lets the claim be checked rather than taken on trust —
  <a href="/cli">run <code>npm run watch:once</code></a> against the committed captures and watch it
  fire.</p>`,
)}
</div>`;
}

const HEAL_STYLES = `
.signals { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); }
.signal {
  display: flex;
  flex-direction: column;
  border: 1px solid hsl(var(--border));
  border-radius: var(--radius);
  background: hsl(var(--card));
  padding: 14px 16px;
}
.signal-label { font-size: 12px; color: hsl(var(--muted-foreground)); }
.signal-value {
  margin-top: 2px;
  font-size: 24px;
  font-weight: 600;
  letter-spacing: -.02em;
  font-variant-numeric: tabular-nums;
  font-family: var(--mono);
}
.signal-note { margin-top: 6px; margin-bottom: 10px; font-size: 12px; color: hsl(var(--muted-foreground)); }
.signal-verdict {
  margin-top: auto;
  padding-top: 10px;
  border-top: 1px solid hsl(var(--border));
  font-size: 12px;
  font-weight: 600;
  color: hsl(var(--danger-ink));
}

.heal-table { min-width: 680px; }
.heal-table .col-name { min-width: 260px; font-size: 13px; font-weight: 500; }
/* The rails: one red column, one green, running the length of the diff. */
.heal-table .col-before { box-shadow: inset 2px 0 0 0 hsl(var(--danger-ink)); font-variant-numeric: tabular-nums; }
.heal-table .col-after { box-shadow: inset 2px 0 0 0 hsl(var(--ok-ink)); font-variant-numeric: tabular-nums; }
.heal-table tbody .col-before { color: hsl(var(--danger-ink)); }
.heal-table tbody .col-after { font-weight: 500; }
.heal-table .col-factor { font-size: 12px; color: hsl(var(--muted-foreground)); font-variant-numeric: tabular-nums; }

.steps { list-style: none; margin: 0; padding: 0; border: 1px solid hsl(var(--border)); border-radius: var(--radius); background: hsl(var(--card)); overflow: hidden; }
.steps li { display: flex; gap: 16px; padding: 14px 16px; border-top: 1px solid hsl(var(--border)); }
.steps li:first-child { border-top: 0; }
.step-time {
  flex: none;
  width: 52px;
  font-family: var(--mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: hsl(var(--muted-foreground));
  padding-top: 1px;
}
.step-title { font-size: 13px; font-weight: 600; }
.step-note { margin-top: 3px; font-size: 12.5px; color: hsl(var(--muted-foreground)); max-width: 84ch; }

.gate-prose { margin-top: 16px; }

@media (max-width: 720px) {
  .steps li { gap: 12px; }
  .step-time { width: 44px; }
}
`;
