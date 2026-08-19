/**
 * Button — shadcn/ui, copied in, rendered as an anchor.
 *
 * Nothing on this site is clickable except a link: there is no JavaScript, so a `<button>` here
 * would be a control with nothing behind it. The variants are shadcn's; `asChild` and the
 * `<button>` element are the parts that were not copied, because nothing needs them.
 */

import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';

import { cn } from './cn.js';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 rounded-md text-[0.8125rem] font-medium whitespace-nowrap transition-colors',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground border border-transparent hover:opacity-88',
        outline: 'border-border hover:border-foreground/40 hover:bg-muted/60 border bg-transparent',
        ghost: 'hover:bg-muted border border-transparent',
      },
      size: {
        default: 'h-9 px-3.5',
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
