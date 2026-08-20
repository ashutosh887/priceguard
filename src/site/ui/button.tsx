/**
 * Button: shadcn/ui, copied in, rendered as an anchor.
 *
 * Nothing on this site is clickable except a link: there is no JavaScript, so a `<button>` here
 * would be a control with nothing behind it. The variants are shadcn's; `asChild` and the
 * `<button>` element are the parts that were not copied, because nothing needs them.
 *
 * The primary fill is the brand accent rather than plain ink, and the secondary is a soft fill
 * rather than an outline, so a row of three buttons does not draw three more rectangles on a page
 * that had every border taken out of it.
 */

import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';

import { cn } from './cn.js';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 rounded-lg text-[0.875rem] font-medium whitespace-nowrap transition-colors',
  {
    variants: {
      variant: {
        default: 'bg-signal text-white hover:opacity-90',
        outline: 'text-foreground hover:bg-muted/70 bg-muted/40',
        ghost: 'hover:bg-muted',
      },
      size: {
        default: 'h-10 px-4',
        sm: 'h-8 px-3 text-xs',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

export function ButtonLink({
  className,
  variant,
  size,
  ...props
}: React.ComponentProps<'a'> & VariantProps<typeof buttonVariants>) {
  return (
    <a
      data-slot="button"
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}

export { buttonVariants };
