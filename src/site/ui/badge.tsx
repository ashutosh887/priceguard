/**
 * Badge — shadcn/ui, copied in, with the fill taken back out.
 *
 * Seven variants used to carry a coloured text, a coloured border *and* a tinted background each.
 * A badge is a label on a container, so under the site's one colour rule — ink belongs to data —
 * it has no business holding two of the three verdict colours.
 *
 * What is left: one quiet shape, and the verdict variants differing only in the colour of their
 * text. `destructive` keeps its fill because it is used once, on the synthetic marker, where being
 * loud is the entire point.
 */

import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';

import { cn } from './cn.js';

const badgeVariants = cva(
  'inline-flex items-center rounded-full border px-2 py-px text-[0.6875rem] font-medium whitespace-nowrap',
  {
    variants: {
      variant: {
        default: 'text-muted-foreground border-border bg-transparent',
        outline: 'text-foreground border-border bg-transparent',
        destructive: 'bg-destructive text-destructive-foreground border-transparent font-semibold',
        broken: 'text-danger-ink border-border bg-transparent',
        repaired: 'text-ok-ink border-border bg-transparent',
        ageing: 'text-warning-ink border-border bg-transparent',
        signal: 'text-signal border-border bg-transparent',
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
