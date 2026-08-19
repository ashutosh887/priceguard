/**
 * The two primitives every page on this site is built from.
 *
 * Kept in their own module because `src/board/render.ts` and `src/site/shell.ts` both need
 * them and neither should have to import the other to get one.
 */

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Drops empty strings and joins with newlines, so a conditional block can return `''`. */
export function joinBlocks(blocks: Array<string | false | null | undefined>): string {
  return blocks
    .filter((block): block is string => typeof block === 'string' && block !== '')
    .join('\n');
}
