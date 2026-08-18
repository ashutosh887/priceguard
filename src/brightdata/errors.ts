/**
 * Typed errors for the Bright Data adapter.
 *
 * Why a hierarchy rather than plain `Error`: the nightly run has to decide, without
 * reading a message string, whether a failure means "the payload changed shape"
 * (fix the parser) or "the process died" (retry / alert). Those are different jobs.
 */

/** Base class so a caller can `catch (e) { if (e instanceof BrightDataError) ... }`. */
export class BrightDataError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options as ErrorOptions);
    this.name = new.target.name;
  }
}

/**
 * The CLI payload did not contain something we require.
 *
 * Always names the field and where it sat, because the v0.3 envelope is the highest-risk
 * surface in the project: when Bright Data changes it again, this message is the fix list.
 */
export class EnvelopeParseError extends BrightDataError {
  /** Dotted path to the offending value, e.g. `rows[3].url`. */
  readonly path: string;
  /** What we needed there, in plain words. */
  readonly expected: string;
  /** A short, safe rendering of what we actually got. */
  readonly received: string;

  constructor(path: string, expected: string, received: unknown, options?: { cause?: unknown }) {
    const rendered = renderReceived(received);
    super(`envelope field \`${path}\`: expected ${expected}, got ${rendered}`, options);
    this.path = path;
    this.expected = expected;
    this.received = rendered;
  }
}

/**
 * A product URL pointed at a host we have no retailer mapping for.
 *
 * Deliberately fatal. Defaulting an unknown host to some retailer would silently file
 * rows under the wrong column of the price board — the exact class of quiet corruption
 * this project exists to catch.
 */
export class UnknownRetailerError extends BrightDataError {
  readonly host: string;
  readonly url: string;

  constructor(url: string, host: string) {
    super(`no retailer mapping for host "${host}" (url: ${url})`);
    this.url = url;
    this.host = host;
  }
}

/** The `bdata` process itself failed, and left nothing parseable behind. */
export class CliInvocationError extends BrightDataError {
  readonly argv: readonly string[];
  readonly code: number;
  readonly stderr: string;
  /** The envelope we wrote anyway, so a post-mortem has the raw bytes. */
  readonly envelopePath: string;

  constructor(params: {
    argv: readonly string[];
    code: number;
    stderr: string;
    envelopePath: string;
    cause?: unknown;
  }) {
    super(
      `\`${params.argv.join(' ')}\` exited ${params.code} with no parseable envelope ` +
        `(raw output kept at ${params.envelopePath}): ${firstLine(params.stderr)}`,
      params.cause === undefined ? undefined : { cause: params.cause },
    );
    this.argv = params.argv;
    this.code = params.code;
    this.stderr = params.stderr;
    this.envelopePath = params.envelopePath;
  }
}

/** An argument would have been rejected by the platform. Caught here so it costs no credits. */
export class InvalidArgumentError extends BrightDataError {}

/** Keep error messages short and free of giant payload dumps. */
function renderReceived(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) return `array(${value.length})`;
  if (typeof value === 'object') return 'object';
  if (typeof value === 'string') return value.length > 40 ? `string("${value.slice(0, 40)}…")` : `string("${value}")`;
  return `${typeof value}(${String(value)})`;
}

function firstLine(text: string): string {
  const line = text.trim().split('\n')[0] ?? '';
  return line.length > 200 ? `${line.slice(0, 200)}…` : line;
}
