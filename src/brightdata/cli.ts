/**
 * A thin, injectable wrapper over the `bdata` CLI.
 *
 * Two rules shape it:
 *
 * 1. **Every process spawn goes through an injected `CommandRunner`.** Tests pass a fake,
 *    so nothing in this repo can spend a credit by accident — the CLI bills one credit per
 *    page load against a 5,000/month pool, and a stray test run is a real cost.
 * 2. **Every command leaves its raw envelope on disk before we parse a byte of it.**
 *    Bright Data deletes batch results after 16 days and realtime results after 7, and this
 *    submission is judged in September. If it is not in `docs/runs/`, it does not exist.
 *
 * Flags below were verified against `bdata <command> -h` on the pinned `@brightdata/cli@0.3.5`.
 * Anything that could not be verified that way is marked `// UNVERIFIED:`.
 */

import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import type { Clock, Snapshot, SnapshotStatus } from '../core/types.js';
import { CliInvocationError, EnvelopeParseError, InvalidArgumentError } from './errors.js';
import { readRecord } from './normalize.js';
import { parseSnapshotEnvelope, rebuildCodeFromMessage } from './snapshot.js';

const execFileAsync = promisify(execFile);

/** Pinned, per `docs/HANDOFF.md` §8 — the v0.3 envelope shape is version-specific. */
export const PINNED_CLI_PACKAGE = '@brightdata/cli@0.3.5';

const DEFAULT_RUNS_DIR = 'docs/runs';

/** Scraper generation and heals run 5–15 minutes; the default 2-minute exec timeout is useless here. */
const DEFAULT_PROCESS_TIMEOUT_MS = 20 * 60 * 1000;

/** Row payloads for 40–60 SKUs are comfortably under this; a truncated envelope is worse than a slow one. */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/** Platform limits, verified from `-h`. Checked locally so a bad argument costs nothing. */
const MAX_DESCRIPTION_CHARS = 500;
const MAX_HEAL_PROMPT_CHARS = 1000;

export interface CommandResult {
  stdout: string;
  stderr: string;
  code: number;
}

/** Injected so tests never spawn a process. Receives the full argv, `npx` included. */
export type CommandRunner = (argv: readonly string[]) => Promise<CommandResult>;

export interface BrightDataCliOptions {
  /** Overridable only to test a newer CLI; production stays pinned. */
  cliPackage?: string;
  runner?: CommandRunner;
  runsDir?: string;
  clock?: Clock;
  timeoutMs?: number;
}

/** What every method returns: the parsed value plus where the raw bytes landed. */
export interface EnvelopeResult<T> {
  value: T;
  /** Exactly the JSON we parsed, as written to `runsDir`. */
  raw: unknown;
  envelopePath: string;
}

/** `bdata scraper create` envelope — shape verified from the CLI's own `Create_envelope` type. */
export interface CreateEnvelope {
  collectorId: string;
  name: string | null;
  status: string;
  completedSteps: string[];
  viewUrl: string | null;
  createdAt: string | null;
  error: string | null;
}

/** `bdata scraper heal` / `approve` envelope — shape verified from the CLI's `Heal_envelope` type. */
export interface HealEnvelope {
  collectorId: string;
  status: string;
  completedSteps: string[];
  prompt: string | null;
  viewUrl: string | null;
  nextStep: string | null;
  /** Rows the proposed template would produce. The thing a human actually reviews. */
  previewResult: unknown;
  diffSummary: string | null;
  error: string | null;
}

export interface BudgetSummary {
  balanceUsd: number | null;
  pendingUsd: number | null;
}

export interface ScraperCreateOptions {
  url: string;
  /** The only signal the AI Flow gets. Max 500 chars, enforced by the platform. */
  description: string;
  name?: string;
  deliverWebhook?: string;
  timeoutSeconds?: number;
}

export interface ScraperRunOptions {
  collectorId: string;
  /** One URL. Omit when using `urls` or `inputFile`. */
  url?: string;
  /** 2+ URLs — the CLI routes these through the batch endpoint. */
  urls?: readonly string[];
  inputFile?: string;
  /** Single-URL only; the server caps it at 25–50s. */
  sync?: boolean;
  timeoutSeconds?: number;
  /** Our own id for the resulting snapshot. Defaults to the envelope filename (see below). */
  snapshotId?: string;
}

export interface ScraperHealOptions {
  collectorId: string;
  /** What is broken and what correct looks like. Max 1000 chars. Vague prompt, vague heal. */
  prompt: string;
  /** Woven into the returned `next_step` hint; not sent to the heal call itself. */
  url?: string;
  /**
   * Skip the human review gate. Defaults off *by choice*, not by limitation: an unattended
   * heal silently rewrites production extraction logic, and surfacing the diff is the
   * better product. See `docs/reference/failure-surface.md`.
   */
  autoApprove?: boolean;
  autoSave?: boolean;
  timeoutSeconds?: number;
}

export interface ScraperApproveOptions {
  url?: string;
  reject?: boolean;
  autoSave?: boolean;
  timeoutSeconds?: number;
}

export class BrightDataCli {
  private readonly cliPackage: string;
  private readonly runner: CommandRunner;
  private readonly runsDir: string;
  private readonly clock: Clock;

  constructor(options: BrightDataCliOptions = {}) {
    this.cliPackage = options.cliPackage ?? PINNED_CLI_PACKAGE;
    this.runsDir = options.runsDir ?? DEFAULT_RUNS_DIR;
    this.clock = options.clock ?? (() => new Date());
    this.runner = options.runner ?? defaultRunner(options.timeoutMs ?? DEFAULT_PROCESS_TIMEOUT_MS);
  }

  /** Remaining credit. Run it before and after anything expensive. */
  async budget(): Promise<EnvelopeResult<BudgetSummary>> {
    // `bdata budget` has no `-o` flag (verified from `-h`: only --json/--pretty/--timing),
    // so we capture stdout and write the envelope ourselves.
    const { raw, envelopePath } = await this.invoke('budget', ['budget', '--json'], false);
    const body = readRecord(raw) ?? {};
    return {
      value: {
        balanceUsd: numberOrNull(body['balance']),
        pendingUsd: numberOrNull(body['pending_balance']),
      },
      raw,
      envelopePath,
    };
  }

  /**
   * The pre-built scraper catalogue. We run this to *prove* Croma / Reliance Digital /
   * Vijay Sales are not already covered — using a Library scraper is a Rule-5 disqualification.
   */
  async pipelinesList(): Promise<EnvelopeResult<string[]>> {
    // `list` is a value for the `<type>` argument, not a subcommand — verified from `-h`.
    const { raw, envelopePath } = await this.invoke('pipelines-list', ['pipelines', 'list', '--json'], true);
    return { value: pipelineTypes(raw), raw, envelopePath };
  }

  /** Generate a collector from a natural-language description. Runs 5–15 minutes. Bills page loads. */
  async scraperCreate(opts: ScraperCreateOptions): Promise<EnvelopeResult<CreateEnvelope>> {
    requireMaxLength(opts.description, MAX_DESCRIPTION_CHARS, 'description');
    const argv = ['scraper', 'create', opts.url, opts.description, '--json'];
    if (opts.name !== undefined) argv.push('--name', opts.name);
    if (opts.deliverWebhook !== undefined) argv.push('--deliver-webhook', opts.deliverWebhook);
    if (opts.timeoutSeconds !== undefined) argv.push('--timeout', String(opts.timeoutSeconds));

    const { raw, envelopePath } = await this.invoke('scraper-create', argv, true);
    return { value: createEnvelope(raw), raw, envelopePath };
  }

  /**
   * Run the collector and parse the rows it returns. Bills one credit per page load.
   *
   * The stored snapshot's status comes from the invocation, not from the payload — see
   * `deriveRunOutcome` for why that is the difference between an honest baseline and a
   * rigged one.
   */
  async scraperRun(opts: ScraperRunOptions): Promise<EnvelopeResult<Snapshot>> {
    const argv = ['scraper', 'run', opts.collectorId];
    if (opts.url !== undefined) argv.push(opts.url);
    if (opts.urls !== undefined && opts.urls.length > 0) argv.push('--urls', opts.urls.join(','));
    if (opts.inputFile !== undefined) argv.push('--input-file', opts.inputFile);
    if (opts.sync === true) argv.push('--sync');
    if (opts.timeoutSeconds !== undefined) argv.push('--timeout', String(opts.timeoutSeconds));
    argv.push('--json');

    const invocation = await this.invokeRaw('scraper-run', argv, true);
    const parsed = parseJsonBody(invocation.body);
    const outcome = deriveRunOutcome(invocation.result, parsed);

    // `scraper run -o` writes the bare result body — no snapshot id, no status, no page
    // count (verified by reading the pinned CLI's `handle_run_scraper`). So the snapshot's
    // identity is ours to assign, and the envelope filename is the natural stable key.
    const snapshotId = opts.snapshotId ?? path.basename(invocation.envelopePath, '.json');
    const snapshot = parseSnapshotEnvelope(parsed.ok ? parsed.value : [], {
      snapshotId,
      collectorId: opts.collectorId,
      capturedAt: this.clock().toISOString(),
      platformStatus: outcome.status,
    });

    return {
      value: applyRunOutcome(snapshot, outcome),
      raw: parsed.ok ? parsed.value : invocation.body,
      envelopePath: invocation.envelopePath,
    };
  }

  /**
   * Fetch a snapshot's state by id.
   *
   * UNVERIFIED: `bdata status <id>` polls `/datasets/v3/progress/<id>`, which reports job
   * progress — the pinned CLI exposes no command that fetches `/dca/dataset` rows by id.
   * So this usually yields a status with no rows attached. Pass `collectorId` when you have
   * it; it is not in the payload.
   */
  async snapshot(
    snapshotId: string,
    opts: { collectorId?: string } = {},
  ): Promise<EnvelopeResult<Snapshot>> {
    const { raw, envelopePath } = await this.invoke('snapshot', ['status', snapshotId, '--json'], true);
    const value = parseSnapshotEnvelope(raw, {
      snapshotId,
      collectorId: opts.collectorId ?? 'unknown',
      capturedAt: this.clock().toISOString(),
    });
    return { value, raw, envelopePath };
  }

  /** Ask the AI to repair the collector in place. The collector id survives — that is the point. */
  async scraperHeal(opts: ScraperHealOptions): Promise<EnvelopeResult<HealEnvelope>> {
    requireMaxLength(opts.prompt, MAX_HEAL_PROMPT_CHARS, 'heal prompt');
    const argv = ['scraper', 'heal', opts.collectorId, opts.prompt, '--json'];
    if (opts.url !== undefined) argv.push('--url', opts.url);
    if (opts.autoApprove === true) argv.push('--auto-approve');
    if (opts.autoSave === true) argv.push('--auto-save');
    if (opts.timeoutSeconds !== undefined) argv.push('--timeout', String(opts.timeoutSeconds));

    const { raw, envelopePath } = await this.invoke('scraper-heal', argv, true);
    return { value: healEnvelope(raw), raw, envelopePath };
  }

  /** Accept (or `--reject`) a heal parked at the approval gate. */
  async scraperApprove(
    collectorId: string,
    opts: ScraperApproveOptions = {},
  ): Promise<EnvelopeResult<HealEnvelope>> {
    const argv = ['scraper', 'approve', collectorId, '--json'];
    if (opts.reject === true) argv.push('--reject');
    if (opts.autoSave === true) argv.push('--auto-save');
    if (opts.url !== undefined) argv.push('--url', opts.url);
    if (opts.timeoutSeconds !== undefined) argv.push('--timeout', String(opts.timeoutSeconds));

    const { raw, envelopePath } = await this.invoke('scraper-approve', argv, true);
    return { value: healEnvelope(raw), raw, envelopePath };
  }

  /** Exactly what would be spawned. Exposed so tests can assert the argv without running it. */
  buildArgv(args: readonly string[]): string[] {
    return ['npx', '-p', this.cliPackage, 'bdata', ...args];
  }

  /**
   * Run one command, persist its envelope, hand back the parsed JSON.
   *
   * `supportsOutputFlag` says whether the subcommand accepts `-o` (all of them except
   * `budget`). Where it does, the CLI writes the file and we read back exactly those bytes,
   * so what we parse and what is archived can never drift apart. Where it does not — or
   * where the CLI died before writing — we persist stdout/stderr ourselves, because an
   * envelope on a failure path is worth more than one on a success path.
   */
  private async invoke(
    command: string,
    args: readonly string[],
    supportsOutputFlag: boolean,
  ): Promise<{ raw: unknown; envelopePath: string }> {
    const invocation = await this.invokeRaw(command, args, supportsOutputFlag);
    const parsed = parseJsonBody(invocation.body);
    if (parsed.ok) return { raw: parsed.value, envelopePath: invocation.envelopePath };

    if (invocation.result.code !== 0) {
      throw new CliInvocationError({
        argv: invocation.argv,
        code: invocation.result.code,
        stderr: invocation.result.stderr,
        envelopePath: invocation.envelopePath,
        cause: parsed.cause,
      });
    }
    throw new EnvelopeParseError('<stdout>', 'JSON', invocation.body, { cause: parsed.cause });
  }

  /**
   * Spawn, archive, return the bytes — without deciding what they mean.
   *
   * `scraperRun` needs the exit code as well as the payload (see `deriveRunOutcome`), and
   * it must survive an unparseable body rather than throwing, because a failed run is
   * still a snapshot the watchers have to see.
   */
  private async invokeRaw(
    command: string,
    args: readonly string[],
    supportsOutputFlag: boolean,
  ): Promise<RawInvocation> {
    const envelopePath = this.envelopePath(command);
    await mkdir(path.dirname(envelopePath), { recursive: true });

    const argv = this.buildArgv(supportsOutputFlag ? [...args, '-o', envelopePath] : args);
    const result = await this.runner(argv);
    const body = await persistEnvelope(envelopePath, result);

    return { body, envelopePath, argv, result };
  }

  /**
   * `docs/runs/<command>-<timestamp>.json`, per the working agreement in CLAUDE.md.
   *
   * Colons are stripped from the ISO stamp: they are legal on APFS but not on Windows or
   * FAT, and a repo a judge clones should not be un-checkoutable on their laptop.
   */
  private envelopePath(command: string): string {
    const stamp = this.clock().toISOString().replace(/[:.]/g, '-');
    return path.join(this.runsDir, `${command}-${stamp}.json`);
  }
}

/* --------------------------------------------------------- run status rule -- */

/** One spawn: the bytes we archived, and the outcome we watched. */
interface RawInvocation {
  body: string;
  envelopePath: string;
  argv: string[];
  result: CommandResult;
}

type ParsedBody = { ok: true; value: unknown } | { ok: false; cause: unknown };

/** What the invocation itself tells us about the run, independent of the rows. */
interface RunOutcome {
  status: SnapshotStatus;
  errorCode: string | null;
  errorMessage: string | null;
}

function parseJsonBody(body: string): ParsedBody {
  try {
    return { ok: true, value: JSON.parse(body) as unknown };
  } catch (cause) {
    return { ok: false, cause };
  }
}

/**
 * Derive the run's status from the invocation we watched — and give the naive baseline
 * every advantage the platform actually affords it.
 *
 * This matters far more than it looks. `bdata scraper run` writes a bare array of rows:
 * no status, no snapshot id, no page count. A snapshot parsed from that alone would land
 * at `'unknown'`, and a status-polling watcher reading `'unknown'` would never fire on
 * anything — not even a genuine hard failure. Publishing a comparison against a baseline
 * that cannot fire is not a result, it is a rigged one.
 *
 * So we hand the naive watcher the strongest status signal the pinned CLI can produce,
 * which is the exit code: exactly what a rival building the obvious status-polling watcher
 * against this same tool would have, and no less. The CLI exiting 0 with a readable body
 * *is* the platform reporting success, so we record `'ready'`. A non-zero exit, or a body
 * we cannot read, is `'failed'`, with whatever the CLI told us kept in `job`.
 *
 * And that is the finding. Given the best status signal the platform offers, a run whose
 * rows vanished overnight because the site was redesigned still reports `ready`, exit 0,
 * no error. The status is not wrong. It is blind. Only the rows show it.
 */
function deriveRunOutcome(result: CommandResult, parsed: ParsedBody): RunOutcome {
  if (result.code === 0 && parsed.ok) {
    return { status: 'ready', errorCode: null, errorMessage: null };
  }
  const message = firstLine(result.stderr) ?? firstLine(result.stdout);
  return {
    status: 'failed',
    // Locally minted, and namespaced so nobody mistakes it for a platform code — except
    // `not_supported_in_code_worker`, which we lift verbatim because it means *rebuild*.
    errorCode: rebuildCodeFromMessage(message) ?? `cli_exit_${result.code}`,
    errorMessage: message,
  };
}

/**
 * Fold the invocation outcome into the parsed snapshot.
 *
 * The payload wins where it actually says something: it saw the run from the inside. The
 * invocation fills the silences — and overrides outright on failure, because a non-zero
 * exit is a fact about the run that a truncated body has no standing to contradict. The
 * one thing we never store for a run we personally watched is `'unknown'`.
 */
function applyRunOutcome(snapshot: Snapshot, outcome: RunOutcome): Snapshot {
  const status =
    outcome.status === 'failed' || snapshot.status === 'unknown' ? outcome.status : snapshot.status;
  const errorMessage = snapshot.job.errorMessage ?? outcome.errorMessage;
  const errorCode =
    snapshot.job.errorCode ?? rebuildCodeFromMessage(errorMessage) ?? outcome.errorCode;

  return { ...snapshot, status, job: { ...snapshot.job, errorCode, errorMessage } };
}

function firstLine(text: string): string | null {
  const line = text.trim().split('\n')[0]?.trim() ?? '';
  return line.length === 0 ? null : line;
}

/* ------------------------------------------------------------------ runner -- */

/** Real process spawn. Only reached when no runner is injected. */
function defaultRunner(timeoutMs: number): CommandRunner {
  return async (argv: readonly string[]): Promise<CommandResult> => {
    const [bin, ...rest] = argv;
    if (bin === undefined) throw new InvalidArgumentError('empty argv');
    try {
      const { stdout, stderr } = await execFileAsync(bin, rest, {
        timeout: timeoutMs,
        maxBuffer: MAX_OUTPUT_BYTES,
        encoding: 'utf8',
      });
      return { stdout, stderr, code: 0 };
    } catch (error) {
      // execFile rejects on a non-zero exit but still carries the output. The envelope is
      // written on every termination path, so we must not discard it here.
      const failure = error as { stdout?: string; stderr?: string; code?: number; message?: string };
      return {
        stdout: failure.stdout ?? '',
        stderr: failure.stderr ?? failure.message ?? '',
        code: typeof failure.code === 'number' ? failure.code : 1,
      };
    }
  };
}

/** Return the archived bytes, writing them first if the CLI did not. */
async function persistEnvelope(envelopePath: string, result: CommandResult): Promise<string> {
  try {
    return await readFile(envelopePath, 'utf8');
  } catch {
    const body = result.stdout.trim().length > 0 ? result.stdout : result.stderr;
    await writeFile(envelopePath, body, 'utf8');
    return body;
  }
}

/* ----------------------------------------------------------------- parsing -- */

function createEnvelope(raw: unknown): CreateEnvelope {
  const body = requireEnvelope(raw, 'scraper create');
  return {
    // The collector id is present even on a failed generation — the half-built collector is
    // still inspectable in the UI, and it is the one value we must never lose.
    collectorId: requireString(body, 'collector_id', 'scraper create'),
    name: stringOrNull(body['name']),
    status: stringOrNull(body['status']) ?? 'unknown',
    completedSteps: stringArray(body['completed_steps']),
    viewUrl: stringOrNull(body['view_url']),
    createdAt: stringOrNull(body['created_at']),
    error: stringOrNull(body['error']),
  };
}

function healEnvelope(raw: unknown): HealEnvelope {
  const body = requireEnvelope(raw, 'scraper heal/approve');
  return {
    collectorId: requireString(body, 'collector_id', 'scraper heal/approve'),
    status: stringOrNull(body['status']) ?? 'unknown',
    completedSteps: stringArray(body['completed_steps']),
    prompt: stringOrNull(body['prompt']),
    viewUrl: stringOrNull(body['view_url']),
    nextStep: stringOrNull(body['next_step']),
    previewResult: body['preview_result'],
    diffSummary: stringOrNull(body['diff_summary']),
    error: stringOrNull(body['error']),
  };
}

/**
 * UNVERIFIED: `bdata pipelines list --json` has never been run here (it needs auth), so the
 * payload shape is a guess. We accept a bare string array or objects keyed by
 * `type`/`name`/`id`, and fall back to an empty list rather than throwing — this call only
 * ever produces evidence for the README, so it must not be able to fail a run.
 */
function pipelineTypes(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : (readRecord(raw)?.['types'] ?? readRecord(raw)?.['pipelines']);
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry) => {
    if (typeof entry === 'string') return [entry];
    const record = readRecord(entry);
    if (record === null) return [];
    const name = stringOrNull(record['type']) ?? stringOrNull(record['name']) ?? stringOrNull(record['id']);
    return name === null ? [] : [name];
  });
}

/* ----------------------------------------------------------------- helpers -- */

function requireEnvelope(raw: unknown, command: string): Record<string, unknown> {
  const body = readRecord(raw);
  if (body === null) throw new EnvelopeParseError(`${command} <envelope>`, 'an object', raw);
  return body;
}

function requireString(body: Record<string, unknown>, key: string, command: string): string {
  const value = stringOrNull(body[key]);
  if (value === null) throw new EnvelopeParseError(`${command}.${key}`, 'a non-empty string', body[key]);
  return value;
}

function requireMaxLength(value: string, max: number, label: string): void {
  if (value.trim().length === 0) throw new InvalidArgumentError(`${label} must not be empty`);
  if (value.length > max) {
    throw new InvalidArgumentError(`${label} is ${value.length} chars; the platform caps it at ${max}`);
  }
}

function stringOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
