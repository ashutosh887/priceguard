/**
 * `/cli` — what a visitor can actually run, and what it printed when we ran it.
 *
 * Every block on this page is a committed transcript under `src/site/transcripts/`, captured by
 * running the command in this repository and keeping the bytes, escape codes included. Nothing
 * is retyped or tidied: if the output has a blank line in an odd place, so does the page. Two
 * commands can spend Bright Data credits, and both are dry by default — for those, the
 * transcript is their `--help`, because printing a real capture here would mean spending
 * somebody's credits to decorate a web page.
 */

import { ansiToHtml } from './ansi.js';
import { escapeHtml, joinBlocks } from './html.js';
import { callout, renderPage, section, terminal } from './shell.js';

export interface CommandDoc {
  /** Exactly what to paste. The `$` is not part of it. */
  command: string;
  /** What it is for, in the imperative. */
  title: string;
  /** One or two sentences. What it does, and what it needs. */
  what: string;
  /** Raw captured output, escape sequences intact. */
  transcript: string;
  /** What the transcript is — "captured output" or "the built-in help". */
  note: string;
  /** Exit-code contract, where the command has one worth knowing. */
  exits?: string | undefined;
}

export interface CommandGroup {
  kicker: string;
  title: string;
  lede: string;
  /** A precondition that applies to the whole group, rendered above its commands. */
  callout?: string | undefined;
  commands: readonly CommandDoc[];
}

export interface CliPageInput {
  groups: readonly CommandGroup[];
  /** Tests, and their count, from the run that produced the transcript. */
  install: CommandDoc;
}

export function renderCli(input: CliPageInput): string {
  return renderPage(
    {
      title: 'Run it',
      description:
        'Every command in the repository, with the output it printed: the offline proof, the side-by-side watchers, the board, and the two commands that spend credits.',
      current: 'cli',
      styles: CLI_STYLES,
    },
    joinBlocks([
      header(),
      section(
        {
          kicker: 'Start here',
          title: 'Clone, install, and check it against its own tests',
          lede: `No API key, no network and no Bright Data credit are needed for anything in this
          section. Node 20 or newer.`,
        },
        commandBlock(input.install),
      ),
      ...input.groups.map((group) =>
        section(
          { kicker: group.kicker, title: group.title, lede: group.lede },
          joinBlocks([
            group.callout,
            group.commands.map((command) => commandBlock(command)).join('\n'),
          ]),
        ),
      ),
    ]),
  );
}

function header(): string {
  return `<header class="block">
  <p class="kicker">Zero runtime dependencies · nine commands</p>
  <h1>Run it yourself</h1>
  <p class="lede">The argument this project makes is a pair of numbers, and numbers that can only be
  read on a slide are not evidence. Every command below runs on a fresh clone against captures
  committed in the repository — no API key, no network, nothing to spend — and the output under each
  one is the output it printed here, colour and all.</p>
</header>`;
}

/**
 * One command: what it does, then the bytes.
 *
 * The `$` sits in its own element and is marked `user-select: none`, so a reader can drag across
 * the line and paste it without editing out a prompt they never typed.
 */
function commandBlock(doc: CommandDoc): string {
  return `<article class="cmd">
  <h3>${escapeHtml(doc.title)}</h3>
  <p class="cmd-what">${doc.what}</p>
${terminal(doc.command, doc.note, ansiToHtml(doc.transcript))}
${doc.exits === undefined ? '' : `  <p class="footnote">${doc.exits}</p>`}
</article>`;
}

/** The precondition worth stating once, rather than under every credit-spending command. */
export function creditsCallout(): string {
  return callout(
    'The two commands that spend credits are dry by default',
    `<p>Scraper Studio bills per page load against a free monthly pool. <code>npm run capture</code> and
    <code>npm run heal</code> print the plan and what it would cost, and do nothing else until you add
    <code>--go</code>; both need <code>BRIGHTDATA_API_KEY</code> in <code>.env</code> before they will
    run at all. The transcripts under them here are their built-in help, because a real capture on
    this page would mean spending credits to illustrate a web page.</p>`,
    'is-limit',
  );
}

const CLI_STYLES = `
.cmd + .cmd { margin-top: 28px; }
.cmd h3 { font-size: 14px; }
.cmd-what { margin: 4px 0 12px; font-size: 13px; color: hsl(var(--muted-foreground)); max-width: 86ch; }
.cmd-what code { color: hsl(var(--foreground)); }
.cmd .footnote { margin-top: 8px; }
.term-prompt { user-select: none; -webkit-user-select: none; color: hsl(var(--muted-foreground)); margin-right: 6px; }
.block > .callout { margin-bottom: 20px; }
`;
