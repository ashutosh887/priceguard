/**
 * `/jobs`: the second vertical, rendered through the same idea as `/board`.
 *
 * One committed capture envelope per hiring board, read off disk at build time, grouped by board
 * and ordered freshest first within each board by the posted date that board itself returned.
 * The dates are sparse and they arrive in three incompatible shapes (Dice prints "4 days ago",
 * Wellfound prints "Reposted: 2 weeks ago • ...", Built In printed one ISO stamp on eighteen
 * rows), so the ordering key is a parsed age in days computed against the envelope's own capture
 * moment, never against the build clock. A posting whose row carries no date is not dropped and
 * not filled in: it is listed under its own heading, because absence is a fact about the board.
 */

import {
  Band,
  Footnote,
  PageHead,
  RepoPath,
  StatStrip,
  Surface,
  renderPage,
} from '../shell.js';
import type { PageOptions, StatOptions } from '../shell.js';

/** One committed capture envelope under `fixtures/jobs/`, verbatim. */
export interface JobCapture {
  /** Repo-relative path the rows were read from, shown as the section's provenance. */
  file: string;
  snapshotId: string;
  capturedAt: string;
  rows: ReadonlyArray<Record<string, unknown>>;
}

export interface JobPosting {
  title: string;
  company: string | null;
  /** The posted date exactly as the board wrote it, shaped for display. */
  postedLabel: string | null;
  /** Parsed age in days at the moment of the capture. Null when the board returned no date. */
  ageDays: number | null;
}

export interface JobBoardSection {
  board: string;
  label: string;
  file: string;
  snapshotId: string;
  capturedAt: string;
  /** Dated postings freshest first, then the undated ones in capture order. */
  postings: JobPosting[];
}

export interface JobsView {
  boards: JobBoardSection[];
  total: number;
  latestCapturedAt: string;
}

const DAY_MS = 86_400_000;

const BOARD_ORDER = ['dice', 'builtin', 'wellfound'] as const;

const BOARD_LABELS: Readonly<Record<string, string>> = {
  dice: 'Dice',
  builtin: 'Built In',
  wellfound: 'Wellfound',
};

const UNIT_DAYS: Readonly<Record<string, number>> = {
  hour: 1 / 24,
  day: 1,
  week: 7,
  month: 30,
  year: 365,
};

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/**
 * Dice glues its own "Go to company profile" chrome onto the company name it extracts. That
 * suffix is the source site's page furniture, not the employer's name, so it is dropped for
 * display only; the committed bytes keep it.
 */
function displayCompany(value: string): string {
  return value.replace(/ Go to company profile$/, '');
}

/** The displayed posted date: an ISO stamp becomes a date; a relative phrase loses its tail. */
function displayPosted(value: string): string {
  if (!Number.isNaN(Date.parse(value))) {
    const at = new Date(value);
    return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()] ?? ''} ${at.getUTCFullYear()}`;
  }
  return value.split(' • ')[0] ?? value;
}

/** Age in days at the capture moment, from either shape of date the boards emit. */
function ageInDays(value: string, capturedAt: Date): number | null {
  const iso = Date.parse(value);
  if (!Number.isNaN(iso)) return (capturedAt.getTime() - iso) / DAY_MS;

  const match = /(\d+)\+?\s*(hour|day|week|month|year)s?\s+ago/.exec(value);
  if (match === null) return null;
  const amount = Number(match[1]);
  const unitDays = UNIT_DAYS[match[2] ?? ''];
  return unitDays === undefined ? null : amount * unitDays;
}

function toPosting(row: Record<string, unknown>, capturedAt: Date): JobPosting {
  const posted = text(row['posted_at']);
  const company = text(row['company']);
  return {
    title: text(row['title']) ?? 'No title returned',
    company: company === null ? null : displayCompany(company),
    postedLabel: posted === null ? null : displayPosted(posted),
    ageDays: posted === null ? null : ageInDays(posted, capturedAt),
  };
}

function orderPostings(postings: readonly JobPosting[]): JobPosting[] {
  const dated = postings
    .filter((posting) => posting.ageDays !== null)
    .sort((a, b) => (a.ageDays ?? 0) - (b.ageDays ?? 0));
  const undated = postings.filter((posting) => posting.ageDays === null);
  return [...dated, ...undated];
}

/**
 * The freshest envelope wins per board when more than one is handed in, so re-running a
 * collector cannot put yesterday's rows on the page beside tonight's.
 */
export function projectJobs(captures: readonly JobCapture[]): JobsView {
  interface Picked {
    capture: JobCapture;
    postings: JobPosting[];
  }

  const picked = new Map<string, Picked>();
  for (const capture of captures) {
    const capturedAt = new Date(capture.capturedAt);
    for (const row of capture.rows) {
      const board = text(row['board']);
      if (board === null) continue;
      const current = picked.get(board);
      if (current !== undefined) {
        if (current.capture === capture) {
          current.postings.push(toPosting(row, capturedAt));
          continue;
        }
        if (current.capture.capturedAt >= capture.capturedAt) continue;
      }
      picked.set(board, { capture, postings: [toPosting(row, capturedAt)] });
    }
  }

  const boards: JobBoardSection[] = [...picked.entries()]
    .map(([board, entry]) => ({
      board,
      label: BOARD_LABELS[board] ?? board,
      file: entry.capture.file,
      snapshotId: entry.capture.snapshotId,
      capturedAt: entry.capture.capturedAt,
      postings: orderPostings(entry.postings),
    }))
    .sort((a, b) => {
      const ai = BOARD_ORDER.indexOf(a.board as (typeof BOARD_ORDER)[number]);
      const bi = BOARD_ORDER.indexOf(b.board as (typeof BOARD_ORDER)[number]);
      return (ai === -1 ? BOARD_ORDER.length : ai) - (bi === -1 ? BOARD_ORDER.length : bi);
    });

  return {
    boards,
    total: boards.reduce((sum, section) => sum + section.postings.length, 0),
    latestCapturedAt: boards.reduce(
      (latest, section) => (section.capturedAt > latest ? section.capturedAt : latest),
      '',
    ),
  };
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

export function renderJobs(view: JobsView): string {
  const labels = view.boards.map((section) => section.label).join(', ');
  const captured = new Date(view.latestCapturedAt);

  const tiles: StatOptions[] = [
    { label: 'Postings captured', value: `${view.total}` },
    {
      label: 'With a posted date',
      value: `${datedTotal(view)}`,
      unit: `of ${view.total}`,
    },
    { label: 'Without a date', value: `${undatedTotal(view)}`, unit: 'postings' },
    { label: 'Boards', value: `${view.boards.length}` },
  ];

  const page: PageOptions = {
    title: 'The job boards',
    description: `${view.total} job postings across ${labels}, read from the captures committed in this repository.`,
    current: 'jobs',
  };

  return renderPage(
    page,
    <>
      <PageHead kicker={<>Job boards &middot; committed captures</>} title="The job boards">
        <p>
          This is the second surface the detector watches. {view.total} postings across {labels},
          each one read off a hiring board through a Bright Data collector and committed here as a
          capture envelope.
        </p>
        <p>
          Within a board, postings sit freshest first, by the posted date that board itself
          returned. A posting whose capture carries no date is listed under its own heading rather
          than dropped or given one. What a board does not return is shown as it arrived.
        </p>
      </PageHead>
      <div className="mt-8">
        <StatStrip stats={tiles} label="Job board summary" />
      </div>
      {view.boards.map((section, index) => (
        <Band
          key={section.board}
          sourceKind="Read from"
          source={section.file}
          title={`${section.label} · ${section.postings.length} postings`}
          lede={
            undatedOf(section) === 0 ? undefined : (
              <>
                {undatedOf(section)} of {section.postings.length} postings came back with no
                posted date. They sit under their own label below the dated ones.
              </>
            )
          }
        >
          <BoardList section={section} />
          {index === view.boards.length - 1 ? (
            <Footnote>
              Every posting on this page comes from the envelopes committed under{' '}
              <code>fixtures/jobs</code>, captured once on {dateline(captured)}. Nothing here is
              fetched live and no collector runs to build the page.
            </Footnote>
          ) : null}
        </Band>
      ))}
    </>,
  );
}

function datedTotal(view: JobsView): number {
  return view.total - undatedTotal(view);
}

function undatedTotal(view: JobsView): number {
  return view.boards.reduce(
    (sum, section) => sum + section.postings.filter((p) => p.ageDays === null).length,
    0,
  );
}

function undatedOf(section: JobBoardSection): number {
  return section.postings.filter((posting) => posting.ageDays === null).length;
}

function BoardList({ section }: { section: JobBoardSection }) {
  const dated = section.postings.filter((posting) => posting.ageDays !== null);
  const undated = section.postings.filter((posting) => posting.ageDays === null);

  return (
    <Surface path={`priceguard / jobs / ${section.board}`} meta={section.snapshotId}>
      <ol className="m-0 list-none p-0">
        {dated.map((posting, index) => (
          <PostingRow key={index} posting={posting} />
        ))}
      </ol>
      {undated.length === 0 ? null : (
        <>
          <p className="text-muted-foreground border-border border-t px-4 pt-4 pb-1 font-mono text-[0.6875rem] tracking-[0.1em] uppercase">
            No posted date in the capture
          </p>
          <ul className="m-0 list-none p-0">
            {undated.map((posting, index) => (
              <PostingRow key={index} posting={posting} />
            ))}
          </ul>
        </>
      )}
    </Surface>
  );
}

function PostingRow({ posting }: { posting: JobPosting }) {
  return (
    <li className="border-border flex flex-wrap items-baseline gap-x-4 gap-y-0.5 border-b px-4 py-3 last:border-b-0">
      <span className="min-w-0 basis-full text-[0.875rem] leading-snug font-medium sm:max-w-[38rem] sm:basis-auto">
        {posting.title}
      </span>
      {posting.company === null ? null : (
        <span className="text-muted-foreground text-[0.8125rem]">{posting.company}</span>
      )}
      <span className="text-muted-foreground tnum ml-auto flex-none text-xs">
        {posting.postedLabel}
      </span>
    </li>
  );
}

// ---------------------------------------------------------------------------
// Formatting, for display only
// ---------------------------------------------------------------------------

const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

function dateline(at: Date): string {
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()] ?? ''} ${at.getUTCFullYear()}`;
}
