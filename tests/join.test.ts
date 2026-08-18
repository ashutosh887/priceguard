/**
 * The cross-retailer join is the difference between a comparison board and 59 unrelated
 * rows. It got that specific: the first real capture produced exactly that, because the SKU
 * key was derived from each retailer's own URL slug and no two of them agree.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { applySkuJoin, joinTableFromHarvest, normaliseUrl, parseJoinTable } from '../src/seeds/index.js';
import type { Snapshot } from '../src/core/types.js';

const CROMA = 'https://www.croma.com/apple-macbook-air-13-6-inch-m5-16gb-1tb-macos-tahoe-midnight-/p/324346';
const RELIANCE = 'https://www.reliancedigital.in/product/apple-mdhf4hna-macbook-air-9969470';

const TABLE = parseJoinTable({
  [CROMA]: { skuId: 'macbook-air-m5-1tb', displayName: 'MacBook Air M5 1TB' },
  [RELIANCE]: { skuId: 'macbook-air-m5-1tb', displayName: 'MacBook Air M5 1TB' },
});

function snapshotWith(urls: string[]): Snapshot {
  return {
    snapshotId: 's1',
    collectorId: 'c_test',
    capturedAt: '2026-08-19T02:14:00.000Z',
    status: 'ready',
    rows: urls.map((url, i) => ({
      sku: `derived-from-slug-${i}`,
      retailer: url.includes('croma') ? ('croma' as const) : ('reliance_digital' as const),
      url,
      title: 'MacBook Air',
      price: 172990,
      listPrice: null,
      currency: 'INR',
      inStock: true,
    })),
    job: { pageLoads: null, errorCode: null, errorMessage: null },
  };
}

describe('applySkuJoin', () => {
  it('gives the same laptop at two retailers one key, which is the entire point', () => {
    const { snapshot } = applySkuJoin(snapshotWith([CROMA, RELIANCE]), TABLE);
    expect(new Set(snapshot.rows.map((r) => r.sku))).toEqual(new Set(['macbook-air-m5-1tb']));
  });

  it('keeps an unmatched row rather than dropping it, and says which', () => {
    // Dropping it would shrink the row count, which is a signal the drift watcher reads —
    // a join miss would then look exactly like a scraper break.
    const stray = 'https://www.vijaysales.com/p/P1/2/unknown-laptop';
    const { snapshot, unmatched } = applySkuJoin(snapshotWith([CROMA, stray]), TABLE);

    expect(snapshot.rows).toHaveLength(2);
    expect(unmatched).toEqual([stray]);
  });

  it('matches through a tracking parameter and a trailing slash', () => {
    const noisy = `${CROMA}/?utm_source=newsletter#specs`;
    const { unmatched } = applySkuJoin(snapshotWith([noisy]), TABLE);
    expect(unmatched).toEqual([]);
  });

  it('does not mutate the snapshot it was given', () => {
    const original = snapshotWith([CROMA]);
    applySkuJoin(original, TABLE);
    expect(original.rows[0]?.sku).toBe('derived-from-slug-0');
  });
});

describe('normaliseUrl', () => {
  it('ignores case, query, fragment and a trailing slash', () => {
    expect(normaliseUrl('https://WWW.Croma.com/x/p/1/?a=b#c')).toBe('https://www.croma.com/x/p/1');
  });

  it('falls back to the trimmed string rather than throwing on something unparseable', () => {
    expect(normaliseUrl('  not a url  ')).toBe('not a url');
  });
});

describe('joinTableFromHarvest', () => {
  it('never carries the harvest observed prices into the product path', () => {
    const table = joinTableFromHarvest([
      {
        skuId: 'x',
        displayName: 'X',
        retailers: { croma: { url: CROMA, observedPriceInr: 172990 } as { url: string } },
      },
    ]);
    expect(Object.keys(table[CROMA]!)).toEqual(['skuId', 'displayName']);
  });
});

describe('the committed join table', () => {
  const table = parseJoinTable(
    JSON.parse(readFileSync(join(import.meta.dirname, '..', 'seeds', 'skus.json'), 'utf8')),
  );

  it('covers every seeded URL, or the board grows an orphan row', () => {
    for (const file of ['croma.txt', 'reliance-digital.txt', 'vijay-sales.txt']) {
      const urls = readFileSync(join(import.meta.dirname, '..', 'seeds', file), 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);

      for (const url of urls) expect(table.has(normaliseUrl(url))).toBe(true);
    }
  });

  it('joins most SKUs across all three retailers', () => {
    const byId = new Map<string, number>();
    for (const entry of table.values()) byId.set(entry.skuId, (byId.get(entry.skuId) ?? 0) + 1);

    const full = [...byId.values()].filter((n) => n === 3).length;
    expect(full).toBeGreaterThanOrEqual(15);
  });
});
