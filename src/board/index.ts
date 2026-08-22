/**
 * F1: the board. The artifact the buyer opens before the 09:00 call.
 *
 * One row per SKU, one column per competing retailer, and under every price the capture time
 * that justifies it. The detector is the engine; this is the thing someone acts on, and the
 * per-cell timestamp is what stops a broken overnight run from reaching that person as a
 * confident wrong number.
 *
 * The module reads captures only through `SnapshotStore`'s public API and holds no state:
 * `projectBoard` is pure. `renderBoard` is pure, and the server calls both per request.
 */

export { BoardError } from './errors.js';
export { formatAmount, formatMoney, groupIndian, NO_VALUE } from './money.js';
export {
  DEFAULT_CURRENCY,
  loadOwnPriceBook,
  parseOwnPriceBook,
  SYNTHETIC_OWN_PRICE_SEED,
  syntheticOwnPriceBook,
} from './own-prices.js';
export type { OwnPriceBook } from './own-prices.js';
export {
  DEFAULT_FRESH_WITHIN_HOURS,
  DEFAULT_HISTORY_DEPTH,
  projectBoard,
} from './project.js';
export type { BoardProjectionInput } from './project.js';
export { escapeHtml, renderBoard, RETAILER_LABELS } from './render.js';
export { createBoardServer, startBoardServer } from './server.js';
export type { BoardServerOptions } from './server.js';
export { describeDay, formatClock, formatConfirmed, formatDateline, formatStamp, hoursBetween } from './time.js';
export type {
  BoardCell,
  BoardRow,
  BoardTotals,
  BoardView,
  CellState,
  OwnPrice,
  OwnPriceSource,
  PriceDelta,
  StaleReason,
} from './types.js';
