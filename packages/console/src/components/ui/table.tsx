import type * as React from "react";
import { cn } from "@/lib/utils";

export function Table({
  stackOnMobile,
  className,
  ...props
}: React.TableHTMLAttributes<HTMLTableElement> & { stackOnMobile?: boolean }) {
  return (
    <div className="relative w-full overflow-x-auto first:rounded-t-[inherit] last:rounded-b-[inherit] @container">
      <table
        className={cn(
          "w-full text-sm",
          stackOnMobile && "responsive-table",
          className,
        )}
        {...props}
      />
    </div>
  );
}

export function TableHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLTableSectionElement>) {
  return <thead className={cn("border-b bg-muted/35", className)} {...props} />;
}

export function TableBody({
  className,
  ...props
}: React.HTMLAttributes<HTMLTableSectionElement>) {
  return <tbody className={cn("divide-y", className)} {...props} />;
}

export function TableRow({
  className,
  ...props
}: React.HTMLAttributes<HTMLTableRowElement>) {
  return (
    <tr
      className={cn(
        "transition-colors [tbody_&]:hover:bg-accent/50",
        className,
      )}
      {...props}
    />
  );
}

export function TableHead({
  className,
  ...props
}: React.ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th
      className={cn(
        "h-10 px-4 text-left align-middle text-xs font-semibold text-muted-foreground whitespace-nowrap",
        className,
      )}
      {...props}
    />
  );
}

export function TableCell({
  mobileLabel,
  children,
  className,
  ...props
}: React.TdHTMLAttributes<HTMLTableCellElement> & { mobileLabel?: string }) {
  return (
    <td className={cn("px-4 py-3.5 align-middle", className)} {...props}>
      {mobileLabel && (
        <span aria-hidden="true" className="mobile-column hidden">
          {mobileLabel}
        </span>
      )}
      {children}
    </td>
  );
}
