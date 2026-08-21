/**
 * The job-board creation path: seeds in, three collector invocations out, ids recorded
 * without disturbing the retail entries.
 *
 * The descriptions here are the job-domain twin of `src/collectors/descriptions.ts`, and they
 * get the same treatment: the 500-char cap is enforced by the planner before anything can be
 * spent, so a test asserts each trap clause survives any later edit rather than trusting the
 * prose to stay put.
 *
 * The committed seed files are read directly. They are what tonight's generation bills against,
 * so their hygiene (count, deduplication, host, deliberate first URL) is asserted here rather
 * than promised anywhere.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  JOB_BOARD_SEEDS,
  JOB_COLLECTOR_DESCRIPTIONS,
  JOB_COLLECTOR_NAMES,
  jobDescriptionProblems,
  parseDomain,
  planJobCreations,
  withJobCollector,
} from '../src/cli/create-collectors.js';
import { CLI_PACKAGE, CREATE_TIMEOUT_SECONDS } from '../src/collectors/create.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function seedUrls(seedFile: string): string[] {
  return readFileSync(path.join(REPO_ROOT, seedFile), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
}

// =========================================================================================
// The descriptions
// =========================================================================================

const BOARDS = JOB_BOARD_SEEDS.map((s) => s.board);

describe('job collector descriptions', () => {
  it.each(BOARDS)('%s fits inside the 500-char cap the planner enforces', (board) => {
    expect(JOB_COLLECTOR_DESCRIPTIONS[board].length).toBeLessThanOrEqual(500);
  });

  it.each(BOARDS)('%s passes the description validator', (board) => {
    expect(jobDescriptionProblems(JOB_COLLECTOR_DESCRIPTIONS[board])).toEqual([]);
  });

  it('names every field the collector is asked to extract', () => {
    // A field missing from the description is never extracted, and then the detector measures
    // a column that is null every single night.
    const fields = [
      'title',
      'company',
      'location',
      'employment_type',
      'posted_at',
      'valid_through',
      'salary_min',
      'salary_max',
      'salary_unit',
    ];
    for (const board of BOARDS) {
      for (const field of fields) {
        expect(JOB_COLLECTOR_DESCRIPTIONS[board]).toContain(field);
      }
    }
  });

  // Each of the following was measured on the live site on 19 Aug 2026
  // (docs/notes/vertical-two-recognisable.md) and produces a green job with wrong or empty
  // cells. Asserted here so an edit cannot quietly drop the one clause that stops it.

  it('tells dice that salary has no unit and dead postings still answer 200', () => {
    const d = JOB_COLLECTOR_DESCRIPTIONS.dice;
    expect(d).toContain('no unitText');
    expect(d).toContain('181000');
    expect(d).toContain('30 hourly');
    expect(d).toContain('Depends on Experience');
    expect(d).toMatch(/Job Not Found/);
  });

  it('tells built in about its escaped JSON-LD tag and its own HOUR bug', () => {
    const d = JOB_COLLECTOR_DESCRIPTIONS.builtin;
    expect(d).toContain('&#x2B;');
    expect(d).toContain('$140000 HOUR');
    expect(d).toContain('404');
  });

  it('tells wellfound to send a browser User-Agent and expect no valid_through', () => {
    const d = JOB_COLLECTOR_DESCRIPTIONS.wellfound;
    expect(d).toContain('User-Agent');
    expect(d).toContain('403');
    expect(d).toContain('always null');
    expect(d).toContain('410');
  });

  it('gives each board a distinct, greppable collector name', () => {
    const names = BOARDS.map((b) => JOB_COLLECTOR_NAMES[b]);
    expect(new Set(names).size).toBe(BOARDS.length);
    expect(names.every((n) => n.startsWith('jobs-'))).toBe(true);
  });
});

describe('jobDescriptionProblems', () => {
  it('reports how far over the cap a description is', () => {
    expect(jobDescriptionProblems('x'.repeat(520))[0]).toContain('over the 500 cap by 20');
  });

  it('objects to a description that never mentions null', () => {
    expect(jobDescriptionProblems('Extract title.').join(' ')).toContain('null rates');
  });

  it('objects to a missing field by name', () => {
    const problems = jobDescriptionProblems(
      'title company location employment_type posted_at valid_through salary_min salary_max',
    );
    expect(problems.join(' ')).toContain('does not name the salary_unit');
  });
});

// =========================================================================================
// The committed seeds
// =========================================================================================

describe('seeds/<board>.txt', () => {
  const HOSTS: Record<string, RegExp> = {
    dice: /^https:\/\/www\.dice\.com\/job-detail\//,
    builtin: /^https:\/\/builtin\.com\/job\//,
    wellfound: /^https:\/\/wellfound\.com\/jobs\//,
  };

  /** Complete rows lead each file: the template is generated from the first URL alone. */
  const REPRESENTATIVE: Record<string, string> = {
    dice: 'https://www.dice.com/job-detail/01c29728-416e-4dba-b373-27d1b4515289',
    builtin: 'https://builtin.com/job/autonomy-and-remote-control-product-manager/9556416',
    wellfound: 'https://wellfound.com/jobs/1304789-senior-software-engineer',
  };

  it.each(BOARDS)('%s carries 15-20 URLs, all on its own host, none repeated', (board) => {
    const urls = seedUrls(`seeds/${board}.txt`);
    const host = HOSTS[board];
    if (host === undefined) throw new Error(`no host pattern for ${board}`);

    expect(urls.length).toBeGreaterThanOrEqual(15);
    expect(urls.length).toBeLessThanOrEqual(20);
    expect(new Set(urls).size).toBe(urls.length);
    for (const url of urls) {
      expect(url).toMatch(host);
    }
  });

  it.each(BOARDS)('%s leads with a deliberately chosen complete posting', (board) => {
    expect(seedUrls(`seeds/${board}.txt`)[0]).toBe(REPRESENTATIVE[board]);
  });
});

// =========================================================================================
// The planner
// =========================================================================================

describe('planJobCreations', () => {
  const AT = '2026-08-22T12-00-00Z';

  function planned() {
    return planJobCreations(
      JOB_BOARD_SEEDS.map(({ board, path }) => ({ board, urls: seedUrls(path) })),
      AT,
    );
  }

  it('plans exactly one generation per board, in seed order', () => {
    const { plans } = planned();
    expect(plans.map((p) => p.board)).toEqual(['dice', 'builtin', 'wellfound']);
  });

  it('generates the template from the first seed URL', () => {
    const { plans } = planned();
    expect(plans[0]?.representativeUrl).toBe(
      'https://www.dice.com/job-detail/01c29728-416e-4dba-b373-27d1b4515289',
    );
  });

  it('pins the CLI version and never passes --legacy-output', () => {
    for (const plan of planned().plans) {
      expect(plan.argv.slice(0, 2)).toEqual(['-p', CLI_PACKAGE]);
      expect(plan.argv).not.toContain('--legacy-output');
    }
  });

  it('bumps the timeout past the documented generation window', () => {
    const [plan] = planned().plans;
    const timeout = plan?.argv[plan.argv.indexOf('--timeout') + 1];
    expect(Number(timeout)).toBe(CREATE_TIMEOUT_SECONDS);
    expect(Number(timeout)).toBeGreaterThan(900);
  });

  it('writes each envelope to its own path under docs/runs', () => {
    const { plans } = planned();
    const paths = plans.map((p) => p.envelopePath);
    expect(new Set(paths).size).toBe(plans.length);
    expect(paths[0]).toBe(`docs/runs/create-job-dice-${AT}.json`);
  });

  it('reports the page-load floor rather than an estimate that reads as exact', () => {
    expect(planned().minimumPageLoads).toBe(3);
  });

  it('refuses a board with an empty seed file instead of generating from nothing', () => {
    const { plans, problems } = planJobCreations([{ board: 'dice', urls: [] }], AT);
    expect(plans).toEqual([]);
    expect(problems.join(' ')).toContain('dice: seed file is empty');
  });

  it('plans the committed seeds with zero description problems outstanding', () => {
    // The refusal path itself is unit-tested on jobDescriptionProblems above; this is the
    // integration half: what would actually be sent tonight validates clean.
    expect(planned().problems).toEqual([]);
  });
});

// =========================================================================================
// Recording: collectors.json grows without touching the retail rows
// =========================================================================================

describe('withJobCollector', () => {
  const RETAIL_DOC = {
    _comment: 'Written by `npm run collectors:create`.',
    cliVersion: '0.3.5',
    collectors: {
      croma: { collectorId: 'c_retail', name: 'mpl-croma-laptop-pdp', seedFile: 'seeds/croma.txt' },
    },
  };

  const RECORD = {
    collectorId: 'c_job123',
    name: 'jobs-dice-pdp',
    viewUrl: 'https://brightdata.com/cp/scrapers/c_job123',
    createdAt: '2026-08-22T00:00:00.000Z',
    scraperType: 'PDP',
    seedFile: 'seeds/dice.txt',
  };

  it('adds the id under jobCollectors and leaves the retail map untouched', () => {
    const updated = withJobCollector(RETAIL_DOC, 'dice', RECORD);

    expect(updated['collectors']).toEqual(RETAIL_DOC.collectors);
    expect(updated['cliVersion']).toBe('0.3.5');
    expect(updated['jobCollectors']).toEqual({ dice: RECORD });
  });

  it('does not mutate the document it was handed', () => {
    withJobCollector(RETAIL_DOC, 'dice', RECORD);
    expect((RETAIL_DOC as Record<string, unknown>)['jobCollectors']).toBeUndefined();
  });

  it('adds a second board without disturbing the first', () => {
    const once = withJobCollector(RETAIL_DOC, 'dice', RECORD);
    const twice = withJobCollector(once, 'builtin', { ...RECORD, collectorId: 'c_job456', name: 'jobs-builtin-pdp', seedFile: 'seeds/builtin.txt' });
    const jobs = twice['jobCollectors'] as Record<string, unknown>;

    expect(Object.keys(jobs)).toEqual(['dice', 'builtin']);
    expect(jobs['dice']).toEqual(RECORD);
  });

  it('omits view_url entirely when the envelope carried none', () => {
    const updated = withJobCollector(RETAIL_DOC, 'wellfound', { ...RECORD, viewUrl: null });
    expect(updated['jobCollectors']).toEqual({
      wellfound: { ...RECORD, viewUrl: undefined },
    });
    expect(JSON.stringify(updated)).not.toContain('"viewUrl":undefined');
    expect(JSON.stringify(updated['jobCollectors'])).not.toContain('viewUrl');
  });
});

// =========================================================================================
// The flag
// =========================================================================================

describe('parseDomain', () => {
  it('defaults to the retail board when the flag is absent', () => {
    expect(parseDomain([])).toBe('price-board');
    expect(parseDomain(['--go'])).toBe('price-board');
  });

  it('reads --domain', () => {
    expect(parseDomain(['--domain', 'job-board'])).toBe('job-board');
    expect(parseDomain(['--go', '--domain', 'job-board'])).toBe('job-board');
    expect(parseDomain(['--domain', 'price-board'])).toBe('price-board');
  });

  it('refuses an unknown domain by naming the known ones', () => {
    expect(() => parseDomain(['--domain', 'linkedin'])).toThrow(/unknown --domain "linkedin".*price-board.*job-board/s);
  });
});
