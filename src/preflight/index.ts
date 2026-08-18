/**
 * Preflight: the submission's precautions, enforced as code.
 *
 * Run it with `npm run preflight`. It answers one question — *if this repo were handed to a
 * judge right now, is there anything in it that ends the submission rather than weakens it?*
 */

export { runPreflight, ALL_CHECKS, PINNED_CLI_VERSION, SYNTHETIC_MARKER, REPRODUCE_COMMAND } from './checks.js';
export { gatherRepoFacts } from './gather.js';
export type { CheckResult, PreflightReport, RepoFacts, Severity } from './types.js';
