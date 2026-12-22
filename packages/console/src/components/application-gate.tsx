"use client";

import type { ReactNode } from "react";
import { type Permissions, usePermissions } from "@/hooks/use-me";
import { useSearchParam } from "@/hooks/use-search-param";
import type { AdminAction } from "@/permissions";
import { strings } from "@/strings";
import { EmptyState, LoadingRows, NoAccess } from "./states";

/**
 * An Application-level page: renders only with an `?app=` the Operator holds
 * `action` on. Controls inside still check their own actions.
 */
export function ApplicationGate({
  action,
  children,
}: {
  action: AdminAction;
  children: (app: string, permissions: Permissions) => ReactNode;
}) {
  const app = useSearchParam("app");
  const permissions = usePermissions(app);
  if (app === undefined)
    return <EmptyState>{strings.common.missingApplication}</EmptyState>;
  if (!permissions.ready) return <LoadingRows />;
  if (!permissions.can(action)) return <NoAccess />;
  return <>{children(app, permissions)}</>;
}
