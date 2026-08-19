/**
 * Badge — shadcn/ui, copied in, with the site's three verdict variants added.
 *
 * `cva` keeps the variant table in one place; the three added variants are the site's inks and
 * mean what they mean everywhere else: red is the broken side or a limit, green is the repaired
 * side or the claim, amber is a number getting old.
 */

import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';

import { cn } from './cn.js';

const badgeVariants = cva(
  'inline-flex items-center rounded-full border px-2 py-px text-[0.6875rem] font-medium whitespace-nowrap',
  {
    variants: {
      variant: {
        default: 'bg-muted text-muted-foreground border-border',
        outline: 'text-foreground border-border bg-transparent',
        destructive: 'bg-destructive text-destructive-foreground border-transparent font-semibold',
        broken: 'text-danger-ink border-danger-ink/35 bg-danger-ink/8',
        repaired: 'text-ok-ink border-ok-ink/35 bg-ok-ink/8',
        ageing: 'text-warning-ink border-warning-ink/35 bg-warning-ink/8',
        signal: 'text-signal border-signal/35 bg-signal/8',
      },
    },
    defaultVariants: { variant: 'default' },
  },
);

export function Badge({
  className,
  variant,
  ...props
}: React.ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
  return (
    <span data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}

export { badgeVariants };
