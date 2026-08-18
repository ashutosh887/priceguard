/**
 * The row shape, asserted against bytes Scraper Studio actually sent.
 *
 * `tests/fixtures/real-run-rows.json` holds one untouched row from each of the three
 * collectors' first live capture on 19 Aug 2026. It exists because the field names in
 * `src/brightdata/snapshot.ts` were guessed before any collector existed — the URL turned
 * out to be nested under `input`, and every one of the first 59 rows failed to parse.
 *
 * Guessing was reasonable then and is not reasonable now, so the guesses are pinned to real
 * bytes here. Anything that changes the parser and does not survive this file is a
 * regression against the platform, not against our opinion of the platform.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseSnapshotEnvelope } from '../src/brightdata/index.js';

const ROWS = JSON.parse(
  readFileSync(join(import.meta.dirname, 'fixtures', 'real-run-rows.json'), 'utf8'),
) as unknown[];

const CTX = {
  snapshotId: 'real-payload-test',
  collectorId: 'c_msz0s41t1e9x7iko4o',
  capturedAt: '2026-08-19T02:14:00.000Z',
};

describe('the real Scraper Studio row shape', () => {
  it('parses every real row without throwing', () => {
    const snapshot = parseSnapshotEnvelope(ROWS, CTX);
    expect(snapshot.rows).toHaveLength(ROWS.length);
  });

  it('finds the URL nested under `input`, which is where it actually arrives', () => {
    const snapshot = parseSnapshotEnvelope(ROWS, CTX);
    for (const row of snapshot.rows) {
      expect(row.url).toMatch(/^https:\/\//);
    }
  });

  it('routes each row to the right retailer from that URL', () => {
    const snapshot = parseSnapshotEnvelope(ROWS, CTX);
    expect(snapshot.rows.map((r) => r.retailer)).toEqual(['croma', 'reliance_digital', 'vijay_sales']);
  });

  it('reads title, price, list price, currency and stock off the top level', () => {
    const [croma] = parseSnapshotEnvelope(ROWS, CTX).rows;

    expect(croma?.title).toContain('MacBook Air');
    expect(croma?.price).toBe(172990);
    expect(croma?.listPrice).toBe(185900);
    expect(croma?.currency).toBe('INR');
    expect(croma?.inStock).toBe(false);
  });

  it('lets a top-level field win over the echoed input, so an echo can never shadow an extraction', () => {
    const shadowed = [{ ...(ROWS[0] as object), url: 'https://www.croma.com/real-extracted-url/p/1' }];
    const [row] = parseSnapshotEnvelope(shadowed, CTX).rows;

    expect(row?.url).toBe('https://www.croma.com/real-extracted-url/p/1');
  });

  it('still parses a row that has no input echo at all', () => {
    const flat = [{ url: 'https://www.croma.com/x/p/9', title: 'X', price: 100, currency: 'INR' }];
    expect(parseSnapshotEnvelope(flat, CTX).rows[0]?.url).toBe('https://www.croma.com/x/p/9');
  });

  it('records reliance digital at 100x, which is the live defect this corpus captured', () => {
    // Not a bug in the parser — the page shows Rs 1,39,399 and offers.price is the string
    // "139399.00", so "digits only" in our collector description ate the decimal point. It
    // is pinned here so the heal that fixes it has something to be measured against.
    const [, reliance] = parseSnapshotEnvelope(ROWS, CTX).rows;
    expect(reliance?.price).toBe(13939900);
  });
});
