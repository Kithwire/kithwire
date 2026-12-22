import type { ComponentType, ReactNode, SVGProps } from "react";
import { ShieldIcon } from "@/components/icons";
import { errorMessage } from "@/lib/format";
import { strings } from "@/strings";
import { Alert } from "./ui/alert";
import { Button } from "./ui/button";
import { Skeleton } from "./ui/skeleton";

const ROW_WIDTHS = [
  ["w-1/4", "w-1/3", "w-1/6", "w-20"],
  ["w-1/3", "w-1/4", "w-1/6", "w-24"],
  ["w-1/5", "w-2/5", "w-1/6", "w-16"],
  ["w-2/5", "w-1/4", "w-1/5", "w-20"],
] as const;

export function LoadingRows({ rows = 4 }: { rows?: number }) {
  return (
    <div
      className="divide-y"
      aria-busy="true"
      aria-label={strings.common.loading}
    >
      {Array.from({ length: rows }, (_, index) => {
        const widths = ROW_WIDTHS[index % ROW_WIDTHS.length] ?? ROW_WIDTHS[0];
        return (
          <div key={index} className="flex items-center gap-4 px-4 py-3">
            <Skeleton className={`h-4 ${widths[0]}`} />
            <Skeleton className={`h-4 ${widths[1]}`} />
            <Skeleton className={`hidden h-4 sm:block ${widths[2]}`} />
            <Skeleton className={`ml-auto h-4 ${widths[3]}`} />
          </div>
        );
      })}
    </div>
  );
}

export function CardSkeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div
      className="grid gap-3 p-4"
      aria-busy="true"
      aria-label={strings.common.loading}
    >
      <Skeleton className="h-4 w-36" />
      {Array.from({ length: lines }, (_, index) => (
        <Skeleton
          key={index}
          className={index === lines - 1 ? "h-8 w-2/3" : "h-8 w-full"}
        />
      ))}
    </div>
  );
}

export function ErrorState({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry?: () => void;
}) {
  return (
    <div className="p-4">
      <Alert
        variant="destructive"
        className="flex flex-wrap items-center justify-between gap-3"
      >
        <span className="min-w-0 flex-[1_1_10rem] [overflow-wrap:anywhere]">
          <strong className="font-medium">{strings.common.errorTitle}: </strong>
          {errorMessage(error)}
        </span>
        {onRetry && (
          <Button variant="outline" size="sm" onClick={onRetry}>
            {strings.common.retry}
          </Button>
        )}
      </Alert>
    </div>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
}: {
  icon?: ComponentType<SVGProps<SVGSVGElement>>;
  title?: ReactNode;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="grid place-items-center gap-3 px-6 py-16 text-center">
      {Icon && (
        <div className="mb-1 flex size-12 items-center justify-center rounded-xl border border-status-info-border bg-status-info-bg text-status-info-fg shadow-panel">
          <Icon className="size-5" />
        </div>
      )}
      {title && (
        <p className="text-base font-semibold tracking-tight text-foreground">
          {title}
        </p>
      )}
      <p className="max-w-md text-sm text-muted-foreground">{children}</p>
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}

export function NoAccess() {
  return <EmptyState icon={ShieldIcon}>{strings.common.noAccess}</EmptyState>;
}
