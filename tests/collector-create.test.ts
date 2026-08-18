import { describe, expect, it } from 'vitest';

import {
  CLI_PACKAGE,
  CREATE_TIMEOUT_SECONDS,
  MAX_CONCURRENT_GENERATIONS,
  collectorIdFrom,
  ledgerRow,
  planCreations,
} from '../src/collectors/create.js';
import { COLLECTOR_NAMES } from '../src/collectors/descriptions.js';

const SEEDS = [
  { retailer: 'croma' as const, urls: ['https://croma.com/dell-xps-13', 'https://croma.com/acer-aspire-5'] },
  { retailer: 'reliance_digital' as const, urls: ['https://reliancedigital.in/dell-xps-13'] },
  { retailer: 'vijay_sales' as const, urls: ['https://vijaysales.com/dell-xps-13'] },
];

const AT = '2026-08-19T12-00-00Z';

describe('planCreations', () => {
  it('plans one generation per retailer', () => {
    const { plans } = planCreations(SEEDS, AT);
    expect(plans.map((p) => p.retailer)).toEqual(['croma', 'reliance_digital', 'vijay_sales']);
  });

  it('generates the template from the first seed URL, which is a fully covered SKU', () => {
    // Seed files are ordered by coverage, so the first URL is a laptop sold at all three
    // retailers. A template generated from a bundle or a pre-order generalises badly.
    const { plans } = planCreations(SEEDS, AT);
    expect(plans[0]?.representativeUrl).toBe('https://croma.com/dell-xps-13');
  });

  it('pins the CLI version in the invocation itself', () => {
    const { plans } = planCreations(SEEDS, AT);
    expect(plans[0]?.argv.slice(0, 2)).toEqual(['-p', CLI_PACKAGE]);
  });

  it('bumps the timeout past the documented 5-15 minute generation window', () => {
    const { plans } = planCreations(SEEDS, AT);
    const timeout = plans[0]?.argv[plans[0].argv.indexOf('--timeout') + 1];

    expect(Number(timeout)).toBe(CREATE_TIMEOUT_SECONDS);
    expect(Number(timeout)).toBeGreaterThan(900);
  });

  it('never passes --legacy-output', () => {
    for (const plan of planCreations(SEEDS, AT).plans) {
      expect(plan.argv).not.toContain('--legacy-output');
    }
  });

  it('writes each envelope to its own path under docs/runs', () => {
    const { plans } = planCreations(SEEDS, AT);
    const paths = plans.map((p) => p.envelopePath);

    expect(new Set(paths).size).toBe(plans.length);
    expect(paths[0]).toBe(`docs/runs/create-croma-${AT}.json`);
  });

  it('names the collector so a heal months later can be matched to a retailer', () => {
    const { plans } = planCreations(SEEDS, AT);
    expect(plans[0]?.name).toBe(COLLECTOR_NAMES.croma);
  });

  it('reports the page-load floor rather than an estimate that reads as exact', () => {
    expect(planCreations(SEEDS, AT).minimumPageLoads).toBe(3);
  });

  it('refuses a retailer with an empty seed file instead of generating from nothing', () => {
    const { plans, problems } = planCreations([{ retailer: 'croma', urls: [] }], AT);

    expect(plans).toEqual([]);
    expect(problems.join(' ')).toContain('seed file is empty');
  });

  it('warns when more generations are queued than the AI-Flow cap allows', () => {
    const tooMany = [...SEEDS, { retailer: 'croma' as const, urls: ['https://croma.com/x'] }];
    expect(planCreations(tooMany, AT).problems.join(' ')).toContain(`cap of ${MAX_CONCURRENT_GENERATIONS}`);
  });
});

describe('collectorIdFrom', () => {
  it('reads the id out of the envelope', () => {
    expect(collectorIdFrom({ collector_id: 'c_mp3tuab31lswoxvpws' })).toEqual({ id: 'c_mp3tuab31lswoxvpws' });
  });

  it('trims it, because a stray newline in an id is a very annoying afternoon', () => {
    expect(collectorIdFrom({ collector_id: ' c_abc \n' })).toEqual({ id: 'c_abc' });
  });

  it('explains the absence with the status rather than returning empty', () => {
    const result = collectorIdFrom({ status: 'failed' });
    expect(result).toEqual({ error: 'envelope has no collector_id (status: failed)' });
  });

  it('says so when there is no status either', () => {
    expect(collectorIdFrom({})).toEqual({ error: 'envelope has no collector_id (status: absent)' });
  });
});

describe('ledgerRow', () => {
  it('writes a markdown row carrying everything needed to identify the collector later', () => {
    const [plan] = planCreations(SEEDS, AT).plans;
    const row = ledgerRow(plan!, 'c_abc123', '2026-08-19', 'ready', 'https://brightdata.com/cp/scrapers/c_abc123');

    expect(row).toContain('`c_abc123`');
    expect(row).toContain('[Studio](https://brightdata.com/cp/scrapers/c_abc123)');
    expect(row).toContain('croma');
    expect(row).toContain('PDP');
    expect(row).toContain('https://croma.com/dell-xps-13');
    expect(row.startsWith('| ')).toBe(true);
    expect(row.endsWith(' |')).toBe(true);
  });

  it('writes an em dash rather than a broken link when the envelope carried no view_url', () => {
    const [plan] = planCreations(SEEDS, AT).plans;
    expect(ledgerRow(plan!, 'c_abc123', '2026-08-19', 'ready', null)).toContain(' — ');
  });
});
