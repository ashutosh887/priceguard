/**
 * Separator — shadcn/ui's, without Radix.
 *
 * The Radix version exists to manage focus and orientation for an interactive widget. This one
 * draws a hairline and tells assistive technology it is decorative, which is the whole job on a
 * page with no JavaScript.
 */

import type * as React from 'react';

import { cn } from './cn.js';

export function Separator({
  className,
  orientation = 'horizontal',
  ...props
}: React.ComponentProps<'div'> & { orientation?: 'horizontal' | 'vertical' }) {
  return (
    <div
      data-slot="separator"
      role="none"
      className={cn(
        'bg-border shrink-0',
        orientation === 'horizontal' ? 'h-px w-full' : 'h-full w-px',
        className,
      )}
      {...props}
    />
  );
}
