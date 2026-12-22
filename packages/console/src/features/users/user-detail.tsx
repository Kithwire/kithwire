"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useAdminClient } from "@/api/context";
import { AdminApiError } from "@/api/errors";
import type { User } from "@/api/types";
import { ConfirmButton } from "@/components/confirm-dialog";
import { CopyIdButton } from "@/components/copy-field";
import { Field } from "@/components/field";
import { ArrowLeftIcon, UsersIcon } from "@/components/icons";
import { JsonView } from "@/components/json-view";
import { PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingRows } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import type { Permissions } from "@/hooks/use-me";
import { errorMessage, formatDateTime } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { routes } from "@/lib/routes";
import { strings } from "@/strings";
import { UserRateLimit } from "./user-rate-limit";
import { UserSessions } from "./user-sessions";
import { UserStatusBadge } from "./user-status-badge";

function StatusToggle({ app, user }: { app: string; user: User }) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const change = useMutation({
    mutationFn: (status: User["status"]) =>
      client.setUserStatus(app, user.id, status),
    onSuccess: async (updated) => {
      queryClient.setQueryData(keys.user(app, user.id), updated);
      toast(
        updated.status === "active"
          ? strings.users.enabledToast
          : strings.users.disabledToast,
        "success",
      );
      await queryClient.invalidateQueries({ queryKey: keys.users(app) });
      await queryClient.invalidateQueries({
        queryKey: keys.sessions(app, user.id),
      });
    },
    onError: (err) => toast(errorMessage(err), "destructive"),
  });
  if (user.status === "disabled")
    return (
      <Button
        variant="outline"
        disabled={change.isPending}
        onClick={() => change.mutate("active")}
      >
        {strings.users.enable}
      </Button>
    );
  return (
    <ConfirmButton
      size="default"
      label={strings.users.disable}
      title={strings.users.disableTitle}
      description={strings.users.disableBody}
      onConfirm={() => change.mutateAsync("disabled")}
    />
  );
}

function Profile({ user }: { user: User }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{strings.users.profile}</CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="divide-y">
          <Field label={strings.users.id}>
            <span className="inline-flex items-center gap-1 font-mono text-xs">
              {user.id}
              <CopyIdButton value={user.id} label={strings.users.id} />
            </span>
          </Field>
          <Field label={strings.users.nickname}>{user.nickname ?? "—"}</Field>
          <Field label={strings.users.profileUrl}>
            {user.profile_url ?? "—"}
          </Field>
          <Field label={strings.users.status}>
            <UserStatusBadge status={user.status} />
          </Field>
          <Field label={strings.users.created}>
            <span className="tabular-nums">
              {formatDateTime(user.created_at)}
            </span>
          </Field>
          <Field label={strings.users.updated}>
            <span className="tabular-nums">
              {formatDateTime(user.updated_at)}
            </span>
          </Field>
        </dl>
        <h3 className="mt-4 mb-2 text-xs font-medium text-muted-foreground">
          {strings.users.metadata}
        </h3>
        <JsonView value={user.metadata} />
      </CardContent>
    </Card>
  );
}

export function UserDetail({
  app,
  userId,
  permissions,
}: {
  app: string;
  userId: string;
  permissions: Permissions;
}) {
  const client = useAdminClient();
  const user = useQuery({
    queryKey: keys.user(app, userId),
    queryFn: ({ signal }) => client.user(app, userId, { signal }),
  });
  if (user.isPending) return <LoadingRows />;
  if (user.error instanceof AdminApiError && user.error.status === 404)
    return <EmptyState icon={UsersIcon}>{strings.users.notFound}</EmptyState>;
  if (user.isError)
    return <ErrorState error={user.error} onRetry={() => user.refetch()} />;
  return (
    <>
      <Link
        className="mb-1 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
        href={routes.section("users", app)}
      >
        <ArrowLeftIcon className="size-3.5" />
        {strings.users.title}
      </Link>
      <PageHeader
        title={user.data.nickname ?? user.data.id}
        description={
          <span className="inline-flex items-center gap-1 font-mono text-xs">
            {user.data.id}
            <CopyIdButton value={user.data.id} label={strings.users.id} />
          </span>
        }
        actions={
          permissions.can("users.write") && (
            <StatusToggle app={app} user={user.data} />
          )
        }
      />
      <div className="grid gap-6">
        <Profile user={user.data} />
        <UserRateLimit
          app={app}
          user={user.data}
          canWrite={permissions.can("users.rate_limits")}
        />
        <UserSessions
          app={app}
          userId={userId}
          canRevoke={permissions.can("sessions.revoke")}
        />
      </div>
    </>
  );
}
