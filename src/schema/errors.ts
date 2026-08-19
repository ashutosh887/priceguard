/**
 * The one failure a schema file can have: it does not describe something the detector can
 * measure.
 *
 * Thrown, never returned, and never patched over with a default. A schema file is the operator's
 * declaration of what "normal" looks like; guessing at a half-written one would produce a
 * detector that runs confidently against rules nobody chose — which is a worse outcome than
 * refusing to start.
 *
 * `this.name` comes from `new.target.name` rather than a hand-written string. The store's errors
 * set it by hand and `BrightDataError` derives it; deriving is the version that cannot go stale,
 * because a subclass added later gets its own name without anyone remembering to assign it.
 */
export class SchemaFileError extends Error {
  /** The file the operator has to open to fix this. */
  readonly filePath: string;
  /** What was wrong, as a sentence, without the file prefix. */
  readonly reason: string;

  constructor(filePath: string, reason: string, options?: { cause?: unknown }) {
    super(`Cannot use schema file ${filePath}: ${reason}`, options as ErrorOptions);
    this.name = new.target.name;
    this.filePath = filePath;
    this.reason = reason;
  }
}
