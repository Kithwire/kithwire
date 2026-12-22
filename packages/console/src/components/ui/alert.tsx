import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "@/lib/utils";

const alertVariants = cva("rounded-md border px-3 py-2 text-sm", {
  variants: {
    variant: {
      default: "bg-card text-card-foreground",
      info: "border-status-info-border bg-status-info-bg text-status-info-fg",
      warning:
        "border-status-warning-border bg-status-warning-bg text-status-warning-fg",
      destructive:
        "border-status-destructive-border bg-status-destructive-bg text-status-destructive-fg",
      success:
        "border-status-success-border bg-status-success-bg text-status-success-fg",
    },
  },
  defaultVariants: { variant: "default" },
});

export function Alert({
  className,
  variant,
  live,
  role,
  ...props
}: React.HTMLAttributes<HTMLDivElement> &
  VariantProps<typeof alertVariants> & {
    /** Announce dynamic alerts; static info/warning banners stay silent. */
    live?: boolean | "polite" | "assertive";
  }) {
  const computedRole =
    role ??
    (variant === "destructive" || live === true || live === "assertive"
      ? "alert"
      : live === "polite"
        ? "status"
        : undefined);
  return (
    <div
      role={computedRole}
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  );
}
