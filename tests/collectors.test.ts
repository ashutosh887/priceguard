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

  it('tells reliance digital what to do about the pincode price gate', () => {
    expect(COLLECTOR_DESCRIPTIONS.reliance_digital).toContain('pincode');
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
