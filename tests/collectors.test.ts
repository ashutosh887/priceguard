import { describe, expect, it } from 'vitest';

import {
  COLLECTOR_DESCRIPTIONS,
  COLLECTOR_NAMES,
  MAX_DESCRIPTION_CHARS,
  descriptionProblems,
} from '../src/collectors/descriptions.js';
import { EXTRACTED_FIELDS } from '../src/core/types.js';

const RETAILERS = ['croma', 'reliance_digital', 'vijay_sales'] as const;

describe('collector descriptions', () => {
  it.each(RETAILERS)('%s fits inside the 500-char cap the CLI enforces', (retailer) => {
    expect(COLLECTOR_DESCRIPTIONS[retailer].length).toBeLessThanOrEqual(MAX_DESCRIPTION_CHARS);
  });

  it.each(RETAILERS)('%s passes the description validator', (retailer) => {
    expect(descriptionProblems(COLLECTOR_DESCRIPTIONS[retailer])).toEqual([]);
  });

  it('names every field the detector measures a null rate over', () => {
    // If a field is added to EXTRACTED_FIELDS and not to the description, the collector
    // never extracts it and the detector measures a column that is null every single night.
    const snakeCased = EXTRACTED_FIELDS.map((f) => f.replace(/([A-Z])/g, '_$1').toLowerCase());

    for (const retailer of RETAILERS) {
      for (const field of snakeCased) {
        expect(COLLECTOR_DESCRIPTIONS[retailer]).toContain(field);
      }
    }
  });

  it('gives each retailer a distinct, greppable collector name', () => {
    const names = RETAILERS.map((r) => COLLECTOR_NAMES[r]);
    expect(new Set(names).size).toBe(RETAILERS.length);
  });

  // Each of the three below was observed on the live site during the 19 Aug URL harvest, and
  // each produces the same shape of failure: a job that reports ready with empty or wrong
  // cells. They are asserted here so a later edit to the descriptions cannot quietly drop the
  // one clause that stops a known hazard.

  it('tells croma that a 200 with name "undefined" is a dead product, not a row', () => {
    expect(COLLECTOR_DESCRIPTIONS.croma).toContain('undefined');
    expect(COLLECTOR_DESCRIPTIONS.croma).toMatch(/malformed|tolerant/i);
  });

  it('sends reliance digital to the server-rendered JSON-LD rather than the on-screen price', () => {
    // Its SSR is header-conditional: a bare request gets a shell with no product data, and
    // the on-screen price element is the one that goes blank. offers.price does not.
    expect(COLLECTOR_DESCRIPTIONS.reliance_digital).toContain('offers.price');
    expect(COLLECTOR_DESCRIPTIONS.reliance_digital).toContain('headers');
  });

  it('warns vijay sales off the placeholder that precedes the real price', () => {
    // 86,990 hard-coded beside "Lorem ipsum" on every page including 404s. Stable, plausible,
    // wrong, and carrying no nulls — our declared blind spot, live on a real site.
    expect(COLLECTOR_DESCRIPTIONS.vijay_sales).toContain('86,990');
    expect(COLLECTOR_DESCRIPTIONS.vijay_sales).toContain('buy box');
  });

  it('tells every collector to return null rather than a placeholder', () => {
    // The detector counts nulls. A scraper that substitutes 0 or a placeholder for a missing
    // value does not degrade the signal, it removes it.
    for (const retailer of RETAILERS) {
      expect(COLLECTOR_DESCRIPTIONS[retailer]).toMatch(/never a placeholder/);
    }
  });
});

describe('descriptionProblems', () => {
  it('reports how far over the cap a description is, not just that it is over', () => {
    expect(descriptionProblems('x'.repeat(520))[0]).toContain('over the 500 cap by 20');
  });

  it('objects to a description that never mentions null', () => {
    expect(descriptionProblems('Extract title, price, list_price, currency, in_stock.').join(' ')).toContain('null rates');
  });

  it('objects to a missing field', () => {
    expect(descriptionProblems('Extract title and price, else null.').join(' ')).toContain('does not name the in_stock');
  });
});
