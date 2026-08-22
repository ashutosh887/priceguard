/**
 * The static site: seven pages, one shell, one stylesheet.
 *
 * `/` makes the argument. `/board` is the artifact the argument is about. `/proof` is the
 * measurement. `/heal` is the one real repair, and `/cli` is everything a reader can run for
 * themselves. Every page is a pure function of committed data, captures, transcripts, and the
 * replay harness's own return value, rendered once by `src/cli/site.ts` at build time with
 * `react-dom/server`. There is no client-side JavaScript on any of them and nothing is fetched at
 * runtime.
 *
 * React, Tailwind and the shadcn/ui source under `src/site/ui/` are devDependencies and vendored
 * files: they run during the build and ship nothing. `dependencies` in `package.json` stays empty.
 */

export { ansiToHtml, stripAnsi } from './ansi.js';
export { escapeHtml, joinBlocks } from './html.js';
export { compileStylesheet, STYLESHEET_FILE } from './styles.js';
export { CLIENT_FILE, CLIENT_SOURCE } from './client.js';
export type { Stylesheet } from './styles.js';
export { projectHeal } from './heal.js';
export { projectLedger } from './ledger.js';
export type { LedgerEvent, LedgerView } from './ledger.js';
export type {
  CaptureFacts,
  CaptureRow,
  HealCaptureInput,
  HealDiffRow,
  HealProjectionInput,
  HealView,
} from './heal.js';
export { renderCli } from './pages/cli.js';
export type { CliPageInput, CommandDoc, CommandGroup } from './pages/cli.js';
export { renderHeal } from './pages/heal.js';
export { renderLanding } from './pages/landing.js';
export type { LandingInput } from './pages/landing.js';
export { renderScenarios } from './pages/scenarios.js';
export type { ScenariosPageInput } from './pages/scenarios.js';
export { projectScenarios } from './scenarios.js';
export type { Scenario, ScenarioInput, ScenarioVerdict } from './scenarios.js';
export { renderProof } from './pages/proof.js';
export type { ProofBlock, ProofPageInput, RealCorpusInput } from './pages/proof.js';
export { BoardGrid, BoardPreview, renderBoardGridMarkup, renderBoardPage, RETAILER_LABELS } from './pages/board.js';
export type { BoardPageOptions, RepairNote } from './pages/board.js';
export { projectJobs, renderJobs } from './pages/jobs.js';
export type { JobBoardSection, JobCapture, JobPosting, JobsView } from './pages/jobs.js';
export {
  Band,
  Disclosure,
  Footnote,
  Fraction,
  NAV,
  PAGE_FILES,
  PageHead,
  Rich,
  RepoPath,
  repoHref,
  LiveControl,
  StatStrip,
  Surface,
  Terminal,
  fileForHref,
  renderPage,
} from './shell.js';
export type { BandProps, FractionProps, PageId, PageOptions, StatOptions, Verdict } from './shell.js';
