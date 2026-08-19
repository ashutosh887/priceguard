/**
 * Configuration, loaded from the environment with `.env` as a fallback.
 *
 * Hand-rolled rather than pulling in `dotenv`: the file format we need is four lines of
 * `KEY=value`, and this project ships with zero runtime dependencies on purpose.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface Config {
  /** Bright Data API key. Never logged, never written to `docs/runs/`. */
  apiKey: string;
  unlockerZone: string;
  browserZone: string;
  /** Seconds. Scraper generation runs 5–15 minutes, so the default is deliberately long. */
  pollingTimeout: number;
  /** Set after `bdata scraper create`. Survives every heal — that is the thesis. */
  collectorId: string | null;
}

export class MissingConfigError extends Error {
  constructor(key: string) {
    super(`${key} is not set. Copy .env.example to .env and fill it in.`);
    this.name = 'MissingConfigError';
  }
}

/** Parses `KEY=value` lines. Ignores blanks and `#` comments; strips matched quotes. */
export function parseEnvFile(contents: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of contents.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const separator = trimmed.indexOf('=');
    if (separator === -1) continue;
    const key = trimmed.slice(0, separator).trim();
    const raw = trimmed.slice(separator + 1).trim();
    values[key] = raw.replace(/^(['"])(.*)\1$/, '$2');
  }
  return values;
}

/** Process environment wins over `.env`, so CI and one-off overrides work without edits. */
function readEnvironment(rootDir: string): Record<string, string | undefined> {
  let fromFile: Record<string, string> = {};
  try {
    fromFile = parseEnvFile(readFileSync(resolve(rootDir, '.env'), 'utf8'));
  } catch {
    // No .env is fine when the values come from the real environment.
  }
  return { ...fromFile, ...process.env };
}

export function loadConfig(rootDir = process.cwd()): Config {
  const env = readEnvironment(rootDir);

  const apiKey = env['BRIGHTDATA_API_KEY']?.trim();
  if (apiKey === undefined || apiKey === '') throw new MissingConfigError('BRIGHTDATA_API_KEY');

  const collectorId = env['BRIGHTDATA_COLLECTOR_ID']?.trim();

  return {
    apiKey,
    unlockerZone: env['BRIGHTDATA_UNLOCKER_ZONE']?.trim() || 'cli_unlocker',
    browserZone: env['BRIGHTDATA_BROWSER_ZONE']?.trim() || 'cli_browser',
    pollingTimeout: Number(env['BRIGHTDATA_POLLING_TIMEOUT'] ?? 900),
    collectorId: collectorId === undefined || collectorId === '' ? null : collectorId,
  };
}

/**
 * One value from the environment, `.env` included, or `null` when it is unset or empty.
 *
 * Exists so an optional integration can ask for its own key without `loadConfig` growing a field
 * for it — `loadConfig` throws when `BRIGHTDATA_API_KEY` is missing, which is right for the
 * commands that spend credits and wrong for one that only moves bytes we already have.
 */
export function loadEnvValue(key: string, rootDir = process.cwd()): string | null {
  const value = readEnvironment(rootDir)[key]?.trim();
  return value === undefined || value === '' ? null : value;
}

/** True when a key is available — lets offline commands run without one. */
export function hasApiKey(rootDir = process.cwd()): boolean {
  const key = readEnvironment(rootDir)['BRIGHTDATA_API_KEY']?.trim();
  return key !== undefined && key !== '';
}
