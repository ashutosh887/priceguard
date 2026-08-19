/**
 * Alert — shadcn/ui, copied in, with the rail instead of an icon slot.
 *
 * shadcn's Alert reserves a grid column for a lucide icon. Here the leading 2px rule carries the
 * same information with less furniture and one consistent meaning across the whole site, so the
 * icon column is spent on the rail: red for a limit of this project, green for a claim it makes,
 * plain for a note.
 */

import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';

import { cn } from './cn.js';

const alertVariants = cva('rounded-lg border px-4 py-3', {
  variants: {
    variant: {
      default: 'bg-muted/40 border-border',
      limit: 'bg-danger-ink/4 border-border rail-danger-ink',
      claim: 'bg-ok-ink/4 border-border rail-ok-ink',
      loud: 'bg-destructive text-destructive-foreground border-transparent',
    },
  },
  defaultVariants: { variant: 'default' },
});

export function Alert({
  className,
  variant,
  ...props
}: React.ComponentProps<'div'> & VariantProps<typeof alertVariants>) {
  return (
    <div
      data-slot="alert"
      role={variant === 'loud' ? 'alert' : undefined}
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  );
}

export function AlertTitle({ className, ...props }: React.ComponentProps<'p'>) {
  return (
    <p
      data-slot="alert-title"
      className={cn('text-[0.8125rem] leading-snug font-semibold', className)}
      {...props}
    />
  );
}

export function AlertDescription({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        '[&_a]:decoration-border mt-1 max-w-[92ch] text-[0.8125rem] [&_a]:underline [&_a]:underline-offset-[3px] [&_a:hover]:decoration-current [&_p+p]:mt-2',
        className,
      )}
      {...props}
    />
  );
}

export { alertVariants };
