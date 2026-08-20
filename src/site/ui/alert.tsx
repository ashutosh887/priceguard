/**
 * Alert — shadcn/ui, copied in, with the icon slot spent on nothing at all.
 *
 * There used to be four variants: a red one for a limit of this project, a green one for a claim
 * it makes, each a tinted background *plus* a coloured 2px rail *plus* a rounded border. Scattered
 * down a page they read as decoration, and they spent the site's two verdict colours on containers
 * holding sentences — which left nothing louder for the numbers those sentences are about.
 *
 * So there are two now. A **note** is quiet: a soft fill, no border, no ink. It is a paragraph
 * that wants to be told apart from the paragraph above it, and its first line says in words
 * whether it is a limit or a finding. And **loud** is the one exception on the whole site — the
 * synthetic-corpus warning, which is supposed to be impossible to miss.
 *
 * Colour belongs to data. A container is not data.
 */

import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';

import { cn } from './cn.js';

const alertVariants = cva('rounded-lg px-4 py-3', {
  variants: {
    variant: {
      default: 'bg-muted/45 [&_[data-slot=alert-description]]:text-muted-foreground',
      loud: 'bg-destructive text-destructive-foreground',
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
