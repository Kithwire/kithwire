"use client";

import { ApplicationGate } from "@/components/application-gate";
import { useSearchParam } from "@/hooks/use-search-param";
import { UserDetail } from "./user-detail";
import { UsersList } from "./users-list";

/** `/users/?app=…` lists Users; `&id=…` shows one. */
export function UsersPage() {
  const id = useSearchParam("id");
  return (
    <ApplicationGate action="users.read">
      {(app, permissions) =>
        id === undefined ? (
          <UsersList app={app} />
        ) : (
          <UserDetail app={app} userId={id} permissions={permissions} />
        )
      }
    </ApplicationGate>
  );
}
