/**
 * The stylesheet, compiled from `app.css` at build time.
 *
 * Tailwind is a devDependency and runs here, once, during `npm run build` — `dependencies` in
 * `package.json` stays empty and the deployed site loads one stylesheet from its own origin.
 * Nothing is fetched at runtime and no CSS is generated per request.
 *
 * Two shapes are wanted. `src/cli/site.ts` writes the sheet next to the pages and links it;
 * `npm run board` has no directory to serve from, so it takes the same bytes inline and stays a
 * single self-contained file. Both come from this one compile, so they cannot differ.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Where the pages get their CSS: a same-origin file, or the bytes themselves. */
export type Stylesheet = { readonly href: string } | { readonly css: string };

/** The name `src/cli/site.ts` writes and every page links, relatively. */
export const STYLESHEET_FILE = 'styles.css';

const SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'app.css');

let cached: Promise<string> | undefined;

/** Compiled once per process. The five pages and the board server share the result. */
export function compileStylesheet(): Promise<string> {
  cached ??= compile();
  return cached;
}

async function compile(): Promise<string> {
  const [{ default: postcss }, { default: tailwind }, source] = await Promise.all([
    import('postcss'),
    import('@tailwindcss/postcss'),
    readFile(SOURCE, 'utf8'),
  ]);

  const result = await postcss([tailwind()]).process(source, { from: SOURCE });
  return result.css;
}
