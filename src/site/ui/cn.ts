/**
 * `cn` — shadcn/ui's class merger, verbatim.
 *
 * `clsx` flattens conditionals; `tailwind-merge` makes the last conflicting utility win, which
 * is what lets a caller override a vendored component's defaults with a `className` instead of
 * forking it. Both are devDependencies: they run during `npm run build` and ship nothing.
 */

import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
