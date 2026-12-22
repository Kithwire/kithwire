"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useAdminClient } from "../api/context";
import { keys } from "../lib/query-keys";
import { type AdminAction, allowedActions } from "../permissions";

const ME_STALE_MS = 60_000;

export function useMe() {
  const client = useAdminClient();
  return useQuery({
    queryKey: keys.me,
    queryFn: ({ signal }) => client.me({ signal }),
    // Every page asks; roles change rarely and the server decides anyway.
    staleTime: ME_STALE_MS,
  });
}

export interface Permissions {
  /** False until the Operator is loaded; nothing is allowed before. */
  ready: boolean;
  isOwner: boolean;
  /** Every action held on the Application: what an API key may be given. */
  actions: ReadonlySet<AdminAction>;
  can(action: AdminAction): boolean;
}

const EMPTY_ACTIONS: ReadonlySet<AdminAction> = new Set();

const NONE: Permissions = {
  ready: false,
  isOwner: false,
  actions: EMPTY_ACTIONS,
  can: () => false,
};

/** What the signed-in Operator may do on one Application; nothing until known. */
export function usePermissions(applicationId: string | undefined): Permissions {
  const { data: me } = useMe();
  return useMemo(() => {
    if (!me) return NONE;
    const actions: ReadonlySet<AdminAction> =
      applicationId === undefined
        ? EMPTY_ACTIONS
        : allowedActions(me, applicationId);
    return {
      ready: true,
      isOwner: me.is_owner,
      actions,
      can: (action) => actions.has(action),
    };
  }, [me, applicationId]);
}
