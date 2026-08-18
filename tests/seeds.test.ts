import { describe, expect, it } from 'vitest';

import {
  costOfOneRun,
  orderedForRun,
  parseHarvest,
  renderSeedFile,
  seedPathFor,
  splitIntoSeedFiles,
  validateHarvest,
} from '../src/seeds/index.js';
import type { Sku } from '../src/seeds/index.js';

function sku(skuId: string, retailers: Sku['retailers']): Sku {
  return { skuId, displayName: skuId, retailers };
}

function listing(url: string) {
  return { url, verified: 'fetched' as const, observedPriceInr: null };
}

const FULL = sku('dell-xps-13', {
  croma: listing('https://croma.com/dell-xps-13'),
  reliance_digital: listing('https://reliancedigital.in/dell-xps-13'),
  vijay_sales: listing('https://vijaysales.com/dell-xps-13'),
});

const PARTIAL = sku('acer-aspire-5', {
  croma: listing('https://croma.com/acer-aspire-5'),
  vijay_sales: listing('https://vijaysales.com/acer-aspire-5'),
});

describe('orderedForRun', () => {
  it('puts fully covered SKUs first, so complete board rows lead', () => {
    expect(orderedForRun([PARTIAL, FULL]).map((s) => s.skuId)).toEqual(['dell-xps-13', 'acer-aspire-5']);
  });

  it('breaks ties by id so the same harvest always writes byte-identical seed files', () => {
    const b = sku('b-laptop', { croma: listing('https://croma.com/b') });
    const a = sku('a-laptop', { croma: listing('https://croma.com/a') });

    expect(orderedForRun([b, a]).map((s) => s.skuId)).toEqual(['a-laptop', 'b-laptop']);
    expect(orderedForRun([a, b]).map((s) => s.skuId)).toEqual(['a-laptop', 'b-laptop']);
  });

  it('does not mutate its input', () => {
    const input = [PARTIAL, FULL];
    orderedForRun(input);
    expect(input[0]).toBe(PARTIAL);
  });
});

describe('splitIntoSeedFiles', () => {
  it('writes one file per retailer, named with hyphens', () => {
    const seeds = splitIntoSeedFiles([FULL, PARTIAL]);

    expect(seeds.map((s) => s.path)).toEqual([
      'seeds/croma.txt',
      'seeds/reliance-digital.txt',
      'seeds/vijay-sales.txt',
    ]);
  });

  it('carries only the URLs a retailer actually sells', () => {
    const seeds = splitIntoSeedFiles([FULL, PARTIAL]);
    const reliance = seeds.find((s) => s.retailer === 'reliance_digital');

    expect(reliance?.urls).toEqual(['https://reliancedigital.in/dell-xps-13']);
  });

  it('drops a duplicate URL rather than paying for the same page load twice', () => {
    const clone = sku('dell-xps-13-duplicate-entry', { croma: listing('https://croma.com/dell-xps-13') });
    const seeds = splitIntoSeedFiles([FULL, clone]);

    expect(seeds.find((s) => s.retailer === 'croma')?.urls).toEqual(['https://croma.com/dell-xps-13']);
  });

  it('orders URLs within a file by the run order, not by insertion', () => {
    const seeds = splitIntoSeedFiles([PARTIAL, FULL]);
    expect(seeds.find((s) => s.retailer === 'croma')?.urls).toEqual([
      'https://croma.com/dell-xps-13',
      'https://croma.com/acer-aspire-5',
    ]);
  });
});

describe('renderSeedFile', () => {
  it('writes one URL per line with a trailing newline, which is what --input-file reads', () => {
    const [croma] = splitIntoSeedFiles([FULL]);
    expect(renderSeedFile(croma!)).toBe('https://croma.com/dell-xps-13\n');
  });
});

describe('seedPathFor', () => {
  it('spells the underscore in the retailer key as a hyphen', () => {
    expect(seedPathFor('reliance_digital')).toBe('seeds/reliance-digital.txt');
  });
});

describe('costOfOneRun', () => {
  it('counts one page load per URL, since a PDP collector loads exactly what it is given', () => {
    const cost = costOfOneRun(splitIntoSeedFiles([FULL, PARTIAL]));

    expect(cost.pageLoads).toBe(5);
    expect(cost.perRetailer).toContainEqual({ retailer: 'croma', pageLoads: 2 });
    expect(cost.perRetailer).toContainEqual({ retailer: 'reliance_digital', pageLoads: 1 });
  });
});

describe('validateHarvest', () => {
  it('accepts a healthy set', () => {
    expect(validateHarvest([FULL, PARTIAL])).toEqual([]);
  });

  it('flags a SKU with nothing to compare against', () => {
    const lonely = sku('only-croma', { croma: listing('https://croma.com/x') });
    expect(validateHarvest([lonely]).join(' ')).toContain('one retailer only');
  });

  it('flags a duplicate sku id', () => {
    expect(validateHarvest([FULL, FULL]).join(' ')).toContain('duplicate sku id');
  });

  it('flags a non-https URL', () => {
    const insecure = sku('http-only', {
      croma: listing('http://croma.com/x'),
      vijay_sales: listing('https://vijaysales.com/x'),
    });
    expect(validateHarvest([insecure]).join(' ')).toContain('not an https URL');
  });
});

describe('parseHarvest', () => {
  const raw = [
    {
      sku_id: 'dell-xps-13',
      display_name: 'Dell XPS 13 (9340)',
      retailers: {
        croma: { url: 'https://croma.com/x', verified: 'fetched', observed_price_inr: 84990 },
        vijay_sales: { url: 'https://vijaysales.com/x', verified: 'search-only' },
      },
    },
  ];

  it('reads the harvest shape, snake_case and all', () => {
    const [sku] = parseHarvest(raw);

    expect(sku?.skuId).toBe('dell-xps-13');
    expect(sku?.displayName).toBe('Dell XPS 13 (9340)');
    expect(sku?.retailers.croma?.observedPriceInr).toBe(84990);
  });

  it('treats a missing observed price as unknown rather than zero', () => {
    expect(parseHarvest(raw)[0]?.retailers.vijay_sales?.observedPriceInr).toBeNull();
  });

  it('throws on an unknown retailer instead of dropping it', () => {
    const rogue = [{ ...raw[0], retailers: { amazon: { url: 'https://a.com', verified: 'fetched' } } }];
    expect(() => parseHarvest(rogue)).toThrow(/unknown retailer "amazon"/);
  });

  it('throws on an unrecognised verification value', () => {
    const bad = [{ ...raw[0], retailers: { croma: { url: 'https://c.com', verified: 'probably' } } }];
    expect(() => parseHarvest(bad)).toThrow(/verified/);
  });

  it('throws when the file is not an array', () => {
    expect(() => parseHarvest({ skus: [] })).toThrow(/must be a JSON array/);
  });

  it('names the offending SKU in the error, so a 60-entry file is debuggable', () => {
    const missing = [{ sku_id: 'acer-aspire-5', retailers: {} }];
    expect(() => parseHarvest(missing)).toThrow(/acer-aspire-5\.display_name/);
  });
});
