/**
 * Table: shadcn/ui, copied in, with one addition the site needs everywhere.
 *
 * `<Table>` keeps shadcn's own scroll container so a wide grid scrolls inside its own box and
 * the page never scrolls sideways. The addition is that `caption` is a required prop: every
 * table on this site names what it is for a screen reader, because four of the five pages are
 * mostly tables and an unlabelled one is an unlabelled page.
 *
 * **No row draws a rule.** A thirteen-row table drew thirteen lines, a twenty-one-row board drew
 * twenty-six, and on a page made of tables that is the entire visual impression: a stack of
 * hairlines. Rows are told apart by an alternating fill, by column alignment and by the space
 * around them. The header is a quiet label, not a banded rule.
 */

import type * as React from 'react';

import { cn } from './cn.js';

export function Table({
  className,
  caption,
  containerClassName,
  ...props
}: React.ComponentProps<'table'> & {
  /** Read by screen readers, visually hidden. Required: a table with no caption is anonymous. */
  caption: React.ReactNode;
  containerClassName?: string;
}) {
  return (
    <div
      data-slot="table-container"
      className={cn('relative w-full overflow-x-auto', containerClassName)}
    >
      <table data-slot="table" className={cn('w-full text-left text-sm', className)} {...props}>
        <caption className="sr-only">{caption}</caption>
        {props.children}
      </table>
    </div>
  );
}

export function TableHeader({ className, ...props }: React.ComponentProps<'thead'>) {
  return <thead data-slot="table-header" className={cn(className)} {...props} />;
}

export function TableBody({ className, ...props }: React.ComponentProps<'tbody'>) {
  return <tbody data-slot="table-body" className={cn(className)} {...props} />;
}

export function TableRow({ className, ...props }: React.ComponentProps<'tr'>) {
  return <tr data-slot="table-row" className={cn('group/row', className)} {...props} />;
}

export function TableHead({ className, ...props }: React.ComponentProps<'th'>) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        'text-muted-foreground/80 px-4 pt-1 pb-2.5 text-[0.6875rem] font-medium tracking-[0.07em] uppercase whitespace-nowrap',
        className,
      )}
      {...props}
    />
  );
}

export function TableCell({ className, ...props }: React.ComponentProps<'td'>) {
  return (
    <td
      data-slot="table-cell"
      className={cn('px-4 py-3 align-top font-normal', className)}
      {...props}
    />
  );
}

export function TableRowHeader({ className, ...props }: React.ComponentProps<'th'>) {
  return (
    <th
      data-slot="table-cell"
      scope="row"
      className={cn('px-4 py-3 text-left align-top font-normal', className)}
      {...props}
    />
  );
}
