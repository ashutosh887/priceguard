/**
 * The board's rendering entry points.
 *
 * The markup itself lives in `src/site/pages/board.tsx`, with the other four pages and the shared
 * shell, because the board is one page of the static site and a second copy of its grid would
 * drift from the first. This module is what the board's own consumers import: `npm run board`,
 * the local server, and `src/board/index.ts`.
 *
 * `npm run board` serves a single self-contained document — no directory to fetch a stylesheet
 * from — so it passes the compiled CSS in as `stylesheet: { css }`. The deployed pages link
 * `styles.css` beside them instead. Both come from the same compile.
 */

import { escapeHtml } from '../site/html.js';
import { RETAILER_LABELS, renderBoardGridMarkup, renderBoardPage } from '../site/pages/board.js';
import type { BoardPageOptions } from '../site/pages/board.js';
import type { BoardRow, BoardView } from './types.js';

export { escapeHtml, RETAILER_LABELS };
export type { BoardPageOptions };

/** The whole page. Options carry the stylesheet, which is the only thing a caller varies. */
export function renderBoard(view: BoardView, options: BoardPageOptions = {}): string {
  return renderBoardPage(view, options);
}

/**
 * Just the grid, for a test or an embed. Rows default to the whole board.
 *
 * The comparison a row shows — cheapest retailer, gap to the dearest — is derived inside the grid
 * from the cells it is handed, so a slice renders the comparison for that slice and never claims a
 * ranking across rows it was not given.
 */
export function renderBoardGrid(view: BoardView, rows: readonly BoardRow[] = view.rows): string {
  return renderBoardGridMarkup(view, rows);
}
