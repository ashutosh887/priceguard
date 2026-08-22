import { describe, expect, it } from 'vitest';

import type { ProductRow, Retailer, Snapshot } from '../src/core/types.js';
import {
  BoardError,
  DEFAULT_HISTORY_DEPTH,
  escapeHtml,
  formatAmount,
  formatConfirmed,
  formatMoney,
  formatStamp,
  groupIndian,
  hoursBetween,
  parseOwnPriceBook,
  projectBoard,
  syntheticOwnPriceBook,
} from '../src/board/index.js';
import type { BoardCell, BoardView, OwnPrice } from '../src/board/index.js';

// ===========================================================================================
// Fixtures
//
// One collector, nightly captures at 02:14 UTC, read at 03:10 UTC, 08:40 in Delhi, twenty
// minutes before the pricing call this board exists for. No clock, no files, no network: the
// as-of time is an argument, so every staleness assertion below is exact rather than flaky.
// ===========================================================================================

const COLLECTOR = 'c_morning_price_line';
const MORNING = new Date('2026-08-17T03:10:00.000Z');

/** One PDP row. Overrides stage the failure under test. */
function row(
  sku: string,
  retailer: Retailer,
  price: number | null,
  overrides: Partial<ProductRow> = {},
): ProductRow {
  return {
    sku,
    retailer,
    url: `https://${retailer}.example/p/${sku.toLowerCase()}`,
    title: `Laptop ${sku}`,
    price,
    listPrice: null,
    currency: 'INR',
    inStock: true,
    ...overrides,
  };
}

/** The capture of the night of `2026-08-<day>`, stamped 02:14 UTC. */
function night(day: number, rows: ProductRow[], overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    snapshotId: `night_${day}`,
    collectorId: COLLECTOR,
    capturedAt: `2026-08-${String(day).padStart(2, '0')}T02:14:00.000Z`,
    status: 'ready',
    rows,
    job: { pageLoads: rows.length, errorCode: null, errorMessage: null },
    ...overrides,
  };
}

function view(snapshots: Snapshot[], own?: Record<string, OwnPrice>): BoardView {
  return projectBoard({
    snapshots,
    asOf: MORNING,
    ...(own === undefined ? {} : { ownPrices: new Map(Object.entries(own)) }),
  });
}

function cellOf(board: BoardView, sku: string, retailer: Retailer): BoardCell {
  const found = board.rows.find((candidate) => candidate.sku === sku)?.cells.find(
    (candidate) => candidate.retailer === retailer,
  );
  if (found === undefined) throw new Error(`no cell for ${sku}/${retailer}`);
  return found;
}

const INR = (price: number): OwnPrice => ({ price, currency: 'INR' });

// ===========================================================================================
// Money
//
// The board is read at a glance by someone about to quote a number out loud, so the grouping
// is Indian and it is exercised on both sides of a lakh.
// ===========================================================================================

describe('groupIndian', () => {
  it('leaves three digits or fewer alone', () => {
    expect(groupIndian('0')).toBe('0');
    expect(groupIndian('990')).toBe('990');
  });

  it('groups the last three digits, then pairs', () => {
    expect(groupIndian('84990')).toBe('84,990');
    expect(groupIndian('120000')).toBe('1,20,000');
    expect(groupIndian('1234567')).toBe('12,34,567');
  });
});

describe('formatAmount', () => {
  it('prints whole rupees without a decimal point', () => {
    expect(formatAmount(84_990)).toBe('84,990');
  });

  it('prints exactly two decimals when there are any, so a column aligns', () => {
    expect(formatAmount(1234.5)).toBe('1,234.50');
  });

  it('keeps the sign outside the grouping', () => {
    expect(formatAmount(-159_890)).toBe('-1,59,890');
  });

  it('refuses to print a non-finite amount as a number', () => {
    expect(formatAmount(Number.NaN)).toBe('—');
  });
});

describe('formatMoney', () => {
  it('uses the symbol for a currency it knows', () => {
    expect(formatMoney(84_990, 'INR')).toBe('₹84,990');
    expect(formatMoney(84_990, 'inr')).toBe('₹84,990');
  });

  it('prefixes the code for one it does not', () => {
    expect(formatMoney(4_199, 'AED')).toBe('AED 4,199');
  });

  it('still prints the amount when the extraction lost the currency', () => {
    expect(formatMoney(84_990, null)).toBe('84,990');
  });

  it('shows an em dash rather than a zero when there is no price', () => {
    expect(formatMoney(null, 'INR')).toBe('—');
  });
});

// ===========================================================================================
// Confirmation labels
// ===========================================================================================

describe('formatConfirmed', () => {
  const asOf = new Date('2026-08-17T03:10:00.000Z');

  it('renders the canonical line from the design note', () => {
    expect(formatConfirmed(new Date('2026-08-17T02:14:00.000Z'), asOf)).toBe('confirmed 02:14 today');
  });

  it('says yesterday for the previous calendar day, however few hours ago that was', () => {
    expect(formatConfirmed(new Date('2026-08-16T23:50:00.000Z'), asOf)).toBe('confirmed 23:50 yesterday');
  });

  it('names the weekday inside the week', () => {
    expect(formatConfirmed(new Date('2026-08-13T02:14:00.000Z'), asOf)).toBe('confirmed 02:14 Thu 13 Aug');
  });

  it('falls back to a date once the weekday stops being useful', () => {
    expect(formatConfirmed(new Date('2026-08-01T02:14:00.000Z'), asOf)).toBe('confirmed 02:14 1 Aug');
    expect(formatConfirmed(new Date('2025-12-31T02:14:00.000Z'), asOf)).toBe('confirmed 02:14 31 Dec 2025');
  });

  it('says so plainly when there is nothing to confirm', () => {
    expect(formatConfirmed(null, asOf)).toBe('never confirmed');
  });
});

describe('formatStamp', () => {
  const asOf = new Date('2026-08-17T03:10:00.000Z');

  it('drops the word the header already said, and keeps the clock and the day', () => {
    expect(formatStamp(new Date('2026-08-17T02:14:00.000Z'), asOf)).toBe('02:14 today');
    expect(formatStamp(new Date('2026-08-13T02:14:00.000Z'), asOf)).toBe('02:14 Thu 13 Aug');
  });

  it('compacts to a word when there is nothing to show', () => {
    expect(formatStamp(null, asOf)).toBe('never');
  });
});

describe('hoursBetween', () => {
  it('measures forwards in hours', () => {
    expect(hoursBetween(new Date('2026-08-17T02:14:00.000Z'), MORNING)).toBeCloseTo(0.933, 3);
  });
});

// ===========================================================================================
// The projection, the whole product
// ===========================================================================================

describe('projectBoard', () => {
  it('refuses to render without a capture', () => {
    expect(() => view([])).toThrow(BoardError);
  });

  it('refuses two collectors feeding the same retailer column', () => {
    expect(() =>
      view([
        night(16, [row('LAP-001', 'croma', 55_790)]),
        night(17, [row('LAP-001', 'croma', 55_790)], { collectorId: 'c_other' }),
      ]),
    ).toThrow(/several collectors/i);
  });

  it('gives every SKU one row and every row one cell per retailer', () => {
    const board = view([night(17, [row('LAP-002', 'croma', 69_390), row('LAP-001', 'croma', 55_790)])]);

    expect(board.rows.map((entry) => entry.sku)).toEqual(['LAP-001', 'LAP-002']);
    expect(board.rows[0]?.cells.map((cell) => cell.retailer)).toEqual([
      'croma',
      'reliance_digital',
      'vijay_sales',
    ]);
  });

  it('keeps a SKU that vanished from the latest run', () => {
    const board = view([
      night(16, [row('LAP-001', 'croma', 55_790), row('LAP-002', 'croma', 69_390)]),
      night(17, [row('LAP-001', 'croma', 55_190)]),
    ]);

    expect(board.rows.map((entry) => entry.sku)).toEqual(['LAP-001', 'LAP-002']);
    expect(cellOf(board, 'LAP-002', 'croma').price).toBe(69_390);
  });
});

describe('projectBoard staleness', () => {
  it('marks a cell the latest run confirmed as fresh', () => {
    const cell = cellOf(view([night(17, [row('LAP-001', 'croma', 55_790)])]), 'LAP-001', 'croma');

    expect(cell.state).toBe('fresh');
    expect(cell.staleReason).toBeNull();
    expect(cell.confirmedLabel).toBe('confirmed 02:14 today');
    expect(cell.ageHours).toBeCloseTo(0.93, 2);
  });

  it('keeps the last real price when the latest run drops the row, and dates it', () => {
    const board = view([
      night(16, [row('LAP-001', 'vijay_sales', 54_990)]),
      night(17, [row('LAP-001', 'croma', 55_790)]),
    ]);
    const cell = cellOf(board, 'LAP-001', 'vijay_sales');

    expect(cell.state).toBe('stale');
    expect(cell.price).toBe(54_990);
    expect(cell.confirmedLabel).toBe('confirmed 02:14 yesterday');
    expect(cell.staleReason).toBe('unconfirmed-in-latest-run');
  });

  it('treats a null price in a ready capture as no confirmation at all', () => {
    // `ready` with an empty field is the break the whole project is about: it must never
    // overwrite yesterday's real number with a blank.
    const board = view([
      night(16, [row('LAP-001', 'croma', 55_790)]),
      night(17, [row('LAP-001', 'croma', null)]),
    ]);
    const cell = cellOf(board, 'LAP-001', 'croma');

    expect(cell.state).toBe('stale');
    expect(cell.price).toBe(55_790);
    expect(cell.staleReason).toBe('unconfirmed-in-latest-run');
  });

  it('goes stale everywhere when the newest capture is older than the freshness window', () => {
    const board = projectBoard({
      snapshots: [night(15, [row('LAP-001', 'croma', 55_790)])],
      asOf: MORNING,
    });

    expect(board.runIsStale).toBe(true);
    expect(board.runAgeHours).toBeCloseTo(48.93, 2);
    expect(cellOf(board, 'LAP-001', 'croma').staleReason).toBe('latest-run-too-old');
  });

  it('honours a freshness window the caller widens', () => {
    const board = projectBoard({
      snapshots: [night(15, [row('LAP-001', 'croma', 55_790)])],
      asOf: MORNING,
      freshWithinHours: 72,
    });

    expect(board.runIsStale).toBe(false);
    expect(cellOf(board, 'LAP-001', 'croma').state).toBe('fresh');
  });

  it('separates a page that never priced from a retailer that was never asked', () => {
    const board = view([
      night(17, [row('LAP-001', 'croma', 55_790), row('LAP-001', 'reliance_digital', null)]),
    ]);

    const broken = cellOf(board, 'LAP-001', 'reliance_digital');
    expect(broken.state).toBe('missing');
    expect(broken.tracked).toBe(true);
    expect(broken.confirmedLabel).toBe('never confirmed');

    const absent = cellOf(board, 'LAP-001', 'vijay_sales');
    expect(absent.state).toBe('missing');
    expect(absent.tracked).toBe(false);
    expect(absent.confirmedLabel).toBe('not tracked here');
  });

  it('shows no number at all for a cell it cannot confirm', () => {
    const cell = cellOf(view([night(17, [row('LAP-001', 'croma', 55_790)])]), 'LAP-001', 'vijay_sales');

    expect(cell.price).toBeNull();
    expect(cell.priceLabel).toBe('—');
    expect(cell.ageHours).toBeNull();
  });

  it('stops looking back once a price falls out of the history window', () => {
    const snapshots = [
      night(10, [row('LAP-001', 'croma', 55_790)]),
      ...[11, 12, 13, 14, 15, 16, 17].map((day) => night(day, [row('LAP-001', 'reliance_digital', 55_190)])),
    ];

    expect(cellOf(view(snapshots), 'LAP-001', 'croma').price).toBe(55_790);

    const shallow = projectBoard({ snapshots, asOf: MORNING, historyDepth: 3 });
    expect(cellOf(shallow, 'LAP-001', 'croma').state).toBe('missing');
    expect(shallow.historyDepth).toBe(3);
  });

  it('defaults to a two-week history window', () => {
    expect(DEFAULT_HISTORY_DEPTH).toBe(14);
  });
});

describe('projectBoard deltas against your price', () => {
  it('renders the row from the design note', () => {
    const board = view(
      [
        night(17, [
          row('LAP-011', 'croma', 79_900, { title: 'Dell XPS 13' }),
          row('LAP-011', 'reliance_digital', 86_400, { title: 'Dell XPS 13' }),
          row('LAP-011', 'vijay_sales', 84_990, { title: 'Dell XPS 13' }),
        ]),
      ],
      { 'LAP-011': INR(84_990) },
    );
    const [entry] = board.rows;

    expect(entry?.titleLabel).toBe('Dell XPS 13');
    expect(entry?.ownPriceLabel).toBe('₹84,990');
    expect(entry?.cells.map((cell) => cell.priceLabel)).toEqual(['₹79,900', '₹86,400', '₹84,990']);
    expect(entry?.cells.map((cell) => cell.delta?.direction)).toEqual(['below', 'above', 'level']);
    expect(entry?.cells[0]?.delta?.pct).toBe(6);
    expect(entry?.cells[0]?.confirmedLabel).toBe('confirmed 02:14 today');
    expect(entry?.undercut).toBe(true);
  });

  it('reports a difference that rounds under one percent as level, not as a move', () => {
    const board = view([night(17, [row('LAP-001', 'croma', 84_600)])], { 'LAP-001': INR(84_990) });
    const { delta } = cellOf(board, 'LAP-001', 'croma');

    expect(delta?.direction).toBe('level');
    expect(delta?.pct).toBe(0);
    expect(delta?.amount).toBe(-390);
  });

  it('keeps the unrounded fraction beside the rounded percent', () => {
    const board = view([night(17, [row('LAP-001', 'croma', 79_900)])], { 'LAP-001': INR(84_990) });
    const { delta } = cellOf(board, 'LAP-001', 'croma');

    expect(delta?.fraction).toBeCloseTo(-0.0599, 4);
    expect(delta?.pct).toBe(6);
  });

  it('refuses to compare across currencies', () => {
    const board = view([night(17, [row('LAP-001', 'croma', 999, { currency: 'USD' })])], {
      'LAP-001': INR(84_990),
    });

    expect(cellOf(board, 'LAP-001', 'croma').delta).toBeNull();
  });

  it('refuses to compare when the extraction lost the currency', () => {
    const board = view([night(17, [row('LAP-001', 'croma', 79_900, { currency: null })])], {
      'LAP-001': INR(84_990),
    });

    expect(cellOf(board, 'LAP-001', 'croma').delta).toBeNull();
  });

  it('leaves the column and every delta empty when no price list was supplied', () => {
    const board = view([night(17, [row('LAP-001', 'croma', 79_900)])]);
    const [entry] = board.rows;

    expect(board.ownPriceSource).toBe('none');
    expect(entry?.own).toBeNull();
    expect(entry?.ownPriceLabel).toBe('—');
    expect(entry?.cells[0]?.delta).toBeNull();
    expect(entry?.undercut).toBe(false);
  });

  it('marks the source of the prices it was given', () => {
    const board = projectBoard({
      snapshots: [night(17, [row('LAP-001', 'croma', 79_900)])],
      asOf: MORNING,
      ownPrices: new Map([['LAP-001', INR(84_990)]]),
      ownPriceSource: 'synthetic',
    });

    expect(board.ownPriceSource).toBe('synthetic');
  });
});

describe('projectBoard cell detail', () => {
  it('reports a price move against the confirmation before it', () => {
    const board = view([
      night(16, [row('LAP-001', 'croma', 55_790)]),
      night(17, [row('LAP-001', 'croma', 54_190)]),
    ]);
    const cell = cellOf(board, 'LAP-001', 'croma');

    expect(cell.changed).toBe(true);
    expect(cell.previousPrice).toBe(55_790);
  });

  it('does not call an unchanged price a move', () => {
    const board = view([
      night(16, [row('LAP-001', 'croma', 55_790)]),
      night(17, [row('LAP-001', 'croma', 55_790)]),
    ]);
    const cell = cellOf(board, 'LAP-001', 'croma');

    expect(cell.changed).toBe(false);
    expect(cell.previousPrice).toBe(55_790);
  });

  it('carries the capture id and stock flag of the row that supplied the price', () => {
    const board = view([
      night(16, [row('LAP-001', 'croma', 55_790, { inStock: false })]),
      night(17, [row('LAP-001', 'reliance_digital', 55_190)]),
    ]);
    const cell = cellOf(board, 'LAP-001', 'croma');

    expect(cell.snapshotId).toBe('night_16');
    expect(cell.inStock).toBe(false);
    expect(cell.confirmedAt).toBe('2026-08-16T02:14:00.000Z');
  });

  it('falls back to any readable title, then to the SKU code', () => {
    const titled = view([
      night(16, [row('LAP-005', 'croma', 41_890, { title: 'Acer Aspire Lite 14' })]),
      night(17, [row('LAP-005', 'croma', 41_990, { title: null })]),
    ]);
    expect(titled.rows[0]?.titleLabel).toBe('Acer Aspire Lite 14');

    const untitled = view([night(17, [row('LAP-005', 'croma', 41_990, { title: null })])]);
    expect(untitled.rows[0]?.title).toBeNull();
    expect(untitled.rows[0]?.titleLabel).toBe('LAP-005');
  });
});

describe('projectBoard totals', () => {
  it('puts every cell in exactly one state and counts the undercut rows', () => {
    const board = view(
      [
        night(16, [row('LAP-001', 'vijay_sales', 54_990)]),
        night(17, [
          row('LAP-001', 'croma', 79_900),
          row('LAP-001', 'reliance_digital', null),
          row('LAP-002', 'croma', 69_390),
        ]),
      ],
      { 'LAP-001': INR(84_990), 'LAP-002': INR(69_390) },
    );

    expect(board.totals).toEqual({
      cells: 6,
      fresh: 2,
      stale: 1,
      reconfirmed: 2,
      moved: 0,
      neverConfirmed: 1,
      untracked: 2,
      undercutRows: 1,
    });
    expect(board.totals.fresh + board.totals.stale + board.totals.neverConfirmed + board.totals.untracked).toBe(
      board.totals.cells,
    );
  });

  it('carries the run it describes, and whether that run was invented', () => {
    const board = view([night(16, [row('LAP-001', 'croma', 1)]), night(17, [row('LAP-001', 'croma', 2)])]);

    expect(board.latestSnapshotId).toBe('night_17');
    expect(board.latestCapturedAt).toBe('2026-08-17T02:14:00.000Z');
    expect(board.latestStatus).toBe('ready');
    expect(board.asOf).toBe(MORNING.toISOString());
    expect(board.synthetic).toBe(false);
  });

  it('flags a synthetic collector so the banner cannot be lost', () => {
    const board = projectBoard({
      snapshots: [night(17, [row('LAP-001', 'croma', 1)], { collectorId: 'SYNTHETIC-DEMO' })],
      asOf: MORNING,
    });

    expect(board.synthetic).toBe(true);
  });

  it('shows a failed run as failed rather than as an empty board', () => {
    const board = view([
      night(16, [row('LAP-001', 'croma', 55_790)]),
      night(17, [], { status: 'failed', job: { pageLoads: 0, errorCode: 'timeout', errorMessage: 'gave up' } }),
    ]);

    expect(board.latestStatus).toBe('failed');
    expect(board.rows).toHaveLength(1);
    expect(cellOf(board, 'LAP-001', 'croma').state).toBe('stale');
  });
});

// ===========================================================================================
// Your own prices
// ===========================================================================================

describe('parseOwnPriceBook', () => {
  it('accepts a bare number and assumes rupees', () => {
    expect(parseOwnPriceBook({ 'LAP-011': 84_990 }).get('LAP-011')).toEqual({
      price: 84_990,
      currency: 'INR',
    });
  });

  it('accepts an explicit currency', () => {
    expect(parseOwnPriceBook({ 'LAP-011': { price: 999, currency: 'USD' } }).get('LAP-011')).toEqual({
      price: 999,
      currency: 'USD',
    });
  });

  it('names the SKU it could not read rather than dropping it', () => {
    expect(() => parseOwnPriceBook({ 'LAP-011': 'free' })).toThrow(/LAP-011/);
    expect(() => parseOwnPriceBook({ 'LAP-011': { price: -1 } })).toThrow(/positive number/);
    expect(() => parseOwnPriceBook([84_990])).toThrow(BoardError);
  });
});

describe('syntheticOwnPriceBook', () => {
  const invented = [
    night(17, [row('LAP-001', 'croma', 55_790), row('LAP-001', 'reliance_digital', 55_190)], {
      collectorId: 'SYNTHETIC-DEMO',
    }),
  ];

  it('refuses to invent a price list for real captures', () => {
    expect(() => syntheticOwnPriceBook([night(17, [row('LAP-001', 'croma', 55_790)])])).toThrow(
      /refusing to invent/i,
    );
  });

  it('derives a retail-looking price near what the invented retailers charge', () => {
    const price = syntheticOwnPriceBook(invented).get('LAP-001')?.price ?? 0;

    expect(price % 100).toBe(90);
    expect(price).toBeGreaterThan(50_000);
    expect(price).toBeLessThan(62_000);
  });

  it('is seeded, so the demo board is the same on every machine', () => {
    expect(syntheticOwnPriceBook(invented)).toEqual(syntheticOwnPriceBook(invented));
  });

  it('skips a SKU nothing ever priced', () => {
    const book = syntheticOwnPriceBook([
      night(17, [row('LAP-001', 'croma', null)], { collectorId: 'SYNTHETIC-DEMO' }),
    ]);

    expect(book.size).toBe(0);
  });
});

// ===========================================================================================
// Rendering
//
// The document itself is not asserted on. It is a presentation of the view model above. What
// is asserted is the one place untrusted text reaches the page: a product title comes off a
// competitor's site, so it is escaped rather than trusted.
// ===========================================================================================

describe('escapeHtml', () => {
  it('neutralises markup arriving in a scraped title', () => {
    expect(escapeHtml('<script>alert("x")</script>')).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;',
    );
    expect(escapeHtml('Dell XPS 13 9340 & 14" ')).toBe('Dell XPS 13 9340 &amp; 14&quot; ');
  });
});
