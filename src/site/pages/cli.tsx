/**
 * `/cli`: what a visitor can run, and what it printed when we ran it.
 *
 * Every block is a committed transcript under `src/site/transcripts/`, captured by running the
 * command in this repository and keeping the bytes, escape codes included. Nothing is retyped: if
 * the output has a blank line in an odd place, so does the page. The two commands that can spend
 * Bright Data credits show their `--help` instead, because printing a real capture here would mean
 * spending somebody's credits to decorate a web page.
 */

import { ansiToHtml, stripAnsi } from '../ansi.js';
import { Alert, AlertDescription, AlertTitle } from '../ui/index.js';
import { Band, Footnote, PageHead, renderPage, Rich, Terminal } from '../shell.js';

export interface CommandDoc {
  /** Exactly what to paste. The `$` is not part of it. */
  command: string;
  /** What it is for, in the imperative. */
  title: string;
  /** One or two sentences of markup. It carries inline code and links. */
  what: string;
  /** Raw captured output, escape sequences intact. */
  transcript: string;
  /** What the transcript is, "captured output" or "the built-in help". */
  note: string;
  /**
   * Exit-code contract, where the command has one worth knowing.
   *
   * Omitted for the three `--help` transcripts: their own output already ends with the exit codes,
   * and printing them again underneath said the same sentence twice on the live page.
   */
  exits?: string | undefined;
  /**
   * Open on load. Nothing sets it: every transcript stays closed so the page reads as a list to
   * scan, and a page carrying a single command would be right to open it.
   */
  open?: boolean | undefined;
}

export interface CommandGroup {
  kicker: string;
  title: string;
  lede: string;
  /** A precondition that applies to the whole group, rendered above its commands. */
  callout?: 'credits' | undefined;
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
    },
    <>
      <PageHead
        kicker={`Zero runtime dependencies · ${
          1 + input.groups.reduce((sum, group) => sum + group.commands.length, 0)
        } commands`}
        title="Run it yourself"
      >
        <p>
          Every command in this repository, with the output it printed when we ran it. Open one to
          read it.
        </p>
      </PageHead>

      <Band
        sourceKind="Captured from"
        source="src/site/transcripts/test.txt"
        title="Clone, install, and check it against its own tests"
        lede="Node 20 or newer. No API key, no network, no credits."
      >
        <Command doc={input.install} />
      </Band>

      {input.groups.map((group) => (
        <Band
          key={group.kicker}
          sourceKind="Captured from"
          source="src/site/transcripts/"
          title={group.title}
          lede={<Rich as="span" html={group.lede} />}
        >
          {group.callout === 'credits' ? <CreditsNote /> : null}
          <div className="flex flex-col gap-7">
            {group.commands.map((doc) => (
              <Command key={doc.command} doc={doc} />
            ))}
          </div>
        </Band>
      ))}
    </>,
  );
}

/**
 * The summary line a closed transcript needs to earn the click.
 *
 * A bare "captured output" says nothing about what opening costs or shows, so for those notes the
 * specifics are read off the transcript itself: how many checks it reports, and how many lines it
 * runs. Derived at render time, so a recaptured transcript can never leave the summary stale.
 */
function summaryNote(doc: CommandDoc): string {
  if (doc.note !== 'captured output') return doc.note;
  const lines = stripAnsi(doc.transcript)
    .split('\n')
    .filter((line) => line.trim() !== '');
  const passes = lines.filter((line) => /^pass\b/.test(line.trim())).length;
  const warnings = lines.filter((line) => /^warn\b/.test(line.trim())).length;
  const parts = [
    passes + warnings > 0 ? `${passes} of ${passes + warnings} checks pass` : null,
    `${lines.length} ${lines.length === 1 ? 'line' : 'lines'}`,
  ];
  return ['captured output', ...parts.filter((part) => part !== null)].join(' · ');
}

function Command({ doc }: { doc: CommandDoc }) {
  return (
    <article>
      <h3 className="text-[0.875rem] font-semibold tracking-tight">{doc.title}</h3>
      <Rich
        html={doc.what}
        className="text-muted-foreground mt-1 mb-3 max-w-[86ch] text-[0.8125rem]"
      />
      <Terminal
        command={doc.command}
        note={summaryNote(doc)}
        html={ansiToHtml(doc.transcript)}
        open={doc.open}
      />
      {doc.exits === undefined ? null : <Footnote>{doc.exits}</Footnote>}
    </article>
  );
}

/** Rendered once per group whose commands can spend credits, never under each command. */
function CreditsNote() {
  return (
    <Alert className="mb-5">
      <AlertTitle>Both credit-spending commands are dry by default</AlertTitle>
      <AlertDescription>
        <p>
          <code>npm run capture</code> and <code>npm run heal</code> print the plan and its cost, and
          do nothing until you add <code>--go</code>. Both need <code>BRIGHTDATA_API_KEY</code> in{' '}
          <code>.env</code>. The transcripts below are their built-in help, because a real capture
          here would spend credits to illustrate a web page.
        </p>
      </AlertDescription>
    </Alert>
  );
}
