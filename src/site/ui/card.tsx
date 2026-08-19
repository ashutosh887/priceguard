/**
 * Card — shadcn/ui, copied in.
 *
 * shadcn components are source you own, not a package you depend on, which is why these files
 * are in the repository and `dependencies` stays empty. Kept as shipped, `data-slot` attributes
 * and all, so the next component pulled from shadcn drops in beside them and looks the same.
 * The site's own tightening (denser padding, hairline heads) is applied per use with
 * `className`, which is what `cn` is for.
 */

import type * as React from 'react';

import { cn } from './cn.js';

export function Card({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card"
      className={cn(
        'bg-card text-card-foreground flex flex-col rounded-lg border',
        className,
      )}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        'flex flex-wrap items-baseline justify-between gap-x-5 gap-y-1 border-b px-4 py-3',
        className,
      )}
      {...props}
    />
  );
}

export function CardTitle({ className, ...props }: React.ComponentProps<'h3'>) {
  return (
    <h3
      data-slot="card-title"
      className={cn('text-[0.8125rem] font-semibold tracking-tight', className)}
      {...props}
    />
  );
}

export function CardDescription({ className, ...props }: React.ComponentProps<'p'>) {
  return (
    <p
      data-slot="card-description"
      className={cn('text-muted-foreground text-xs', className)}
      {...props}
    />
  );
}

export function CardContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="card-content" className={cn('px-4 py-3.5', className)} {...props} />;
}

export function CardFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        'text-muted-foreground mt-auto flex items-center border-t px-4 py-2.5 text-xs',
        className,
      )}
      {...props}
    />
  );
}
