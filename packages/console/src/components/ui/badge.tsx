import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
  {
    variants: {
      variant: {
        default:
          "border-status-info-border/60 bg-status-info-bg text-status-info-fg",
        secondary: "border-transparent bg-secondary text-secondary-foreground",
        success:
          "border-status-success-border/60 bg-status-success-bg text-status-success-fg",
        warning:
          "border-status-warning-border/60 bg-status-warning-bg text-status-warning-fg",
        destructive:
          "border-status-destructive-border/60 bg-status-destructive-bg text-status-destructive-fg",
        outline: "text-muted-foreground",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

export function Badge({
  className,
  variant,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants>) {
  return (
    <span className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}
