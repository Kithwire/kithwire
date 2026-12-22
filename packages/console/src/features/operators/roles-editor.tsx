"use client";

import { useAdminClient } from "@/api/context";
import { OPERATOR_ROLES, type OperatorRole, type RoleGrant } from "@/api/types";
import { LoadMore } from "@/components/load-more";
import { ErrorState, LoadingRows } from "@/components/states";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useCursorList } from "@/hooks/use-cursor-list";
import { keys } from "@/lib/query-keys";
import { strings } from "@/strings";
import { withContentRead, withRole } from "./role-grants";

const NO_ROLE = "__none__";

/**
 * A role and Content read per Application, every Application reachable
 * through "Load more". Grants on Applications not loaded yet are kept.
 */
export function RolesEditor({
  value,
  onChange,
}: {
  value: readonly RoleGrant[];
  onChange: (grants: RoleGrant[]) => void;
}) {
  const client = useAdminClient();
  const applications = useCursorList(
    [...keys.applications, "roles-editor"],
    (cursor, signal) =>
      client.listApplications({ cursor, limit: 100 }, { signal }),
  );
  if (applications.isPending) return <LoadingRows rows={2} />;
  if (applications.isError) return <ErrorState error={applications.error} />;
  return (
    <fieldset className="grid min-w-0 grid-cols-1 gap-1 rounded-md border p-2">
      <legend className="px-1 text-xs font-medium">
        {strings.operators.roles}
      </legend>
      <p className="px-1 text-xs text-muted-foreground">
        {strings.operators.contentReadHint}
      </p>
      {applications.items.map((application) => {
        const grant = value.find(
          (item) => item.application_id === application.id,
        );
        return (
          <div
            key={application.id}
            className="flex min-w-0 flex-wrap items-center gap-2 px-1 py-2 text-sm"
          >
            <span className="min-w-0 grow basis-36 [overflow-wrap:anywhere]">
              {application.name}{" "}
              <span className="font-mono text-xs text-muted-foreground">
                {application.id}
              </span>
            </span>
            <Select
              items={{
                [NO_ROLE]: strings.operators.noRole,
                ...strings.operators.roleNames,
              }}
              value={grant?.role ?? NO_ROLE}
              onValueChange={(next) =>
                onChange(
                  withRole(
                    value,
                    application.id,
                    next === NO_ROLE ? undefined : (next as OperatorRole),
                  ),
                )
              }
            >
              <SelectTrigger
                aria-label={`${strings.operators.role} ${application.id}`}
                className="h-auto min-h-9 w-32 max-w-full whitespace-normal [overflow-wrap:anywhere]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_ROLE}>
                  {strings.operators.noRole}
                </SelectItem>
                {OPERATOR_ROLES.map((role) => (
                  <SelectItem key={role} value={role}>
                    {strings.operators.roleNames[role]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <label className="flex min-h-9 cursor-pointer items-center gap-1.5 text-xs">
              <Checkbox
                aria-label={`${strings.operators.contentRead} ${application.id}`}
                checked={grant?.content_read ?? false}
                disabled={grant === undefined}
                onCheckedChange={(checked) =>
                  onChange(
                    withContentRead(value, application.id, checked === true),
                  )
                }
              />
              {strings.operators.contentRead}
            </label>
          </div>
        );
      })}
      <LoadMore {...applications} />
    </fieldset>
  );
}
