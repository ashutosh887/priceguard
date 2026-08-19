/**
 * Schema files: pluggability as a product surface rather than as a code affordance.
 *
 * `src/core/domains.ts` shows the detector is domain-generic. This module is what makes that
 * reachable without a fork — `npm run watch:once -- --schema my-collector.json` points the same
 * unmodified watcher at somebody else's Bright Data collector. The committed examples under
 * `schemas/` are the two built-in domains expressed in the format, and a test scores one of them
 * against its hard-coded twin so the file format cannot drift away from the code.
 */
export { SchemaFileError } from './errors.js';
export {
  buildDriftSchema,
  loadDriftSchemaFile,
  parseDriftSchema,
  readPath,
  UNREADABLE_GROUP,
} from './load.js';
export type { DriftSchemaFile } from './load.js';
