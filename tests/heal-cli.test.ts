/**
 * `npm run heal` — the command, not the loop. `tests/heal.test.ts` covers the loop itself.
 *
 * What is worth testing about a CLI over a billed API is the half that refuses. So this file is
 * argument parsing and the two guards that stand between a typo and a spent credit, and it is
 * built so that it *cannot* spend one:
 *
 * - `refusalToSpend` is a pure function and is checked in memory. Nothing is spawned, so there is
 *   no version of this test that reaches Bright Data even if the guard it describes is broken.
 * - The two end-to-end cases run the real command in a child process **without `--go`**, which is
 *   the flag that gates every invocation. A dry run stops at the cost estimate by construction:
 *   `runHealLoop`'s own `dryRun` returns before the first command is built.
 *
 * That distinction is deliberate rather than fussy. `bdata` will authenticate from an ambient CLI
 * login, so a spawned `--go` on a developer's machine could bill a real loop while proving a guard
 * works — testing the refusal by running it is the one way to make the refusal cost money.
 */

import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

import { parseOptions, refusalToSpend, UsageError, USAGE } from '../src/cli/heal.js';
import { BASELINE_WINDOW } from '../src/store/index.js';

const REAL_COLLECTOR = 'c_msz0s7tt1xi6d8igif';
const SYNTHETIC_COLLECTOR = 'SYNTHETIC-DEMO';

describe('parseOptions', () => {
  it('defaults to a dry run over the store the watchers read', () => {
    const options = parseOptions([]);

    expect(options).not.toBe('help');
    if (options === 'help') return;
    expect(options.go).toBe(false);
    expect(options.force).toBe(false);
    expect(options.autoApprove).toBe(false);
    expect(options.window).toBe(BASELINE_WINDOW);
    // The baseline comes from this disk unless asked otherwise, so a clone with no MONGODB_URI
    // behaves exactly as it did before the archive existed.
    expect(options.archive).toBe(false);
    expect(options.root).toBeUndefined();
    expect(options.maxPageLoads).toBeUndefined();
    expect(options.timeout).toBeUndefined();
  });

  it('reads every flag it documents', () => {
    const options = parseOptions([
      '--root', 'fixtures/snapshots',
      '--collector', REAL_COLLECTOR,
      '--window', '3',
      '--prompt', 'observed 9699000, expected 96990, cause: a divide by 100 that is not there',
      '--max-page-loads', '40',
      '--timeout', '1800',
      '--force',
      '--auto-approve',
      '--go',
      '--archive',
    ]);

    expect(options).toEqual({
      root: 'fixtures/snapshots',
      archive: true,
      collector: REAL_COLLECTOR,
      window: 3,
      prompt: 'observed 9699000, expected 96990, cause: a divide by 100 that is not there',
      maxPageLoads: 40,
      timeout: 1800,
      force: true,
      autoApprove: true,
      go: true,
    });
  });

  it('falls back to BRIGHTDATA_COLLECTOR_ID, and lets --collector win', () => {
    const previous = process.env['BRIGHTDATA_COLLECTOR_ID'];
    process.env['BRIGHTDATA_COLLECTOR_ID'] = 'c_from_env';
    try {
      expect(collectorOf(parseOptions([]))).toBe('c_from_env');
      expect(collectorOf(parseOptions(['--collector', REAL_COLLECTOR]))).toBe(REAL_COLLECTOR);
    } finally {
      if (previous === undefined) delete process.env['BRIGHTDATA_COLLECTOR_ID'];
      else process.env['BRIGHTDATA_COLLECTOR_ID'] = previous;
    }
  });

  it('returns help rather than a plan', () => {
    expect(parseOptions(['--help'])).toBe('help');
  });

  it('names the flag when a number is not one', () => {
    expect(() => parseOptions(['--window', 'seven'])).toThrow(UsageError);
    expect(() => parseOptions(['--max-page-loads', 'lots'])).toThrow(/--max-page-loads expects a number/);
    expect(() => parseOptions(['--timeout', 'soon'])).toThrow(/--timeout expects a number/);
  });

  it('rejects a flag it does not know, rather than silently ignoring it', () => {
    // The failure `--break` had in `watch:once`: a swallowed flag runs the wrong command quietly.
    // Here the wrong command is one that spends credits, so strict parsing is not optional.
    expect(() => parseOptions(['--auto-aprove'])).toThrow();
  });
});

describe('refusalToSpend', () => {
  it('refuses without an API key, and says what it would have cost', () => {
    const refusal = refusalToSpend({ collectorId: REAL_COLLECTOR, hasKey: false, pageLoads: 38 });

    expect(refusal).toContain('38 page loads');
    expect(refusal).toContain('BRIGHTDATA_API_KEY');
  });

  it('refuses a synthetic collector even with a key, because there is nothing to heal', () => {
    const refusal = refusalToSpend({
      collectorId: SYNTHETIC_COLLECTOR,
      hasKey: true,
      pageLoads: 98,
    });

    expect(refusal).toContain(SYNTHETIC_COLLECTOR);
    expect(refusal).toContain('no collector behind it');
  });

  it('names the wrong target before the missing key: one is fixable, the other is a mistake', () => {
    const refusal = refusalToSpend({
      collectorId: SYNTHETIC_COLLECTOR,
      hasKey: false,
      pageLoads: 98,
    });

    expect(refusal).toContain('synthetic corpus id');
    expect(refusal).not.toContain('BRIGHTDATA_API_KEY');
  });

  it('permits a real collector with a key — and only that', () => {
    expect(refusalToSpend({ collectorId: REAL_COLLECTOR, hasKey: true, pageLoads: 38 })).toBeNull();
  });
});

describe('the command, run without --go', () => {
  it('plans a loop on a fresh clone with no API key, and bills nothing', async () => {
    const result = await heal(['--root', 'fixtures/snapshots', '--force']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('COST PREFLIGHT');
    expect(result.stdout).toContain('HEAL PROMPT');
    expect(result.stdout).toContain('HEAL LOOP - PLANNED');
    expect(result.stdout).toContain('nothing was invoked');
    expect(result.stdout).toContain('Re-run with --go');
  }, 60_000);

  it('refuses to plan anything when no watcher has fired', async () => {
    const result = await heal(['--root', 'fixtures/snapshots']);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain('the watcher did not fire');
    expect(result.stderr).toContain('nothing was spent, nothing was changed');
    // The evidence still printed: refusing is not a reason to hide what was read.
    expect(result.stdout).toContain('row-drift');
  }, 60_000);

  it('prints the usage and exits clean on --help', async () => {
    const result = await heal(['--help']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Usage: npm run heal');
    expect(USAGE).toContain('--go');
  }, 60_000);
});

function collectorOf(options: ReturnType<typeof parseOptions>): string | undefined {
  return options === 'help' ? undefined : options.collector;
}

interface Run {
  stdout: string;
  stderr: string;
  code: number;
}

const execFileAsync = promisify(execFile);

/**
 * Runs the real command. `--go` is never passed and must never be added here: without it the loop
 * returns at its own cost preflight, which is what makes this credit-free rather than merely
 * cheap. The blank API key is belt and braces — it makes the child look like a fresh clone.
 */
async function heal(args: readonly string[]): Promise<Run> {
  const cwd = path.resolve(import.meta.dirname, '..');
  const tsx = path.join(cwd, 'node_modules', '.bin', 'tsx');

  try {
    const { stdout, stderr } = await execFileAsync(tsx, ['src/cli/heal.ts', ...args], {
      cwd,
      env: { ...process.env, BRIGHTDATA_API_KEY: '' },
    });
    return { stdout, stderr, code: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: failure.stdout ?? '', stderr: failure.stderr ?? '', code: failure.code ?? 1 };
  }
}
