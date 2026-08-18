/**
 * The Bright Data adapter: everything that knows what the platform's bytes look like.
 *
 * Nothing outside this directory should ever see a CLI envelope, a rupee string, or a
 * platform status word. The rest of the system speaks only `Snapshot` (see
 * `src/core/types.ts`), which is what lets the whole detector replay offline for zero credits.
 */

export {
  BrightDataCli,
  PINNED_CLI_PACKAGE,
  type BrightDataCliOptions,
  type BudgetSummary,
  type CommandResult,
  type CommandRunner,
  type CreateEnvelope,
  type EnvelopeResult,
  type HealEnvelope,
  type ScraperApproveOptions,
  type ScraperCreateOptions,
  type ScraperHealOptions,
  type ScraperRunOptions,
} from './cli.js';

export { classifyFailure, type FailureClass } from './classify.js';

export {
  BrightDataError,
  CliInvocationError,
  EnvelopeParseError,
  InvalidArgumentError,
  UnknownRetailerError,
} from './errors.js';

export {
  mapSnapshotStatus,
  parseCurrency,
  parseRupees,
  parseStock,
  retailerFromUrl,
} from './normalize.js';

export {
  isReadyButEmpty,
  parseSnapshotEnvelope,
  rebuildCodeFromMessage,
  REBUILD_ERROR_CODE,
  type SnapshotContext,
} from './snapshot.js';
