/**
 * The static site: five pages, one shell.
 *
 * `/` makes the argument, `/board` is the artifact the argument is about, `/proof` is the
 * measurement, `/heal` is the one real repair, and `/cli` is everything a reader can run for
 * themselves. Every page is a pure function of committed data — captures, transcripts, and the
 * replay harness's own return value — rendered once by `src/cli/site.ts` at build time. There is
 * no client-side JavaScript on any of them and nothing is fetched at runtime.
 */

export { ansiToHtml, stripAnsi } from './ansi.js';
export { escapeHtml, joinBlocks } from './html.js';
export { renderCli, creditsCallout } from './cli.js';
export type { CliPageInput, CommandDoc, CommandGroup } from './cli.js';
export { projectHeal, renderHeal } from './heal.js';
export type {
  CaptureFacts,
  CaptureRow,
  HealCaptureInput,
  HealDiffRow,
  HealProjectionInput,
  HealView,
} from './heal.js';
export { renderLanding } from './landing.js';
export type { LandingClaims, LandingInput } from './landing.js';
export { renderProof } from './proof.js';
export type { ProofBlock, ProofPageInput } from './proof.js';
export {
  banner,
  callout,
  card,
  fileForHref,
  fraction,
  NAV,
  PAGE_FILES,
  renderPage,
  section,
  statStrip,
  tableWrap,
  terminal,
} from './shell.js';
export type { FractionOptions, PageId, PageOptions, StatOptions, Verdict } from './shell.js';
