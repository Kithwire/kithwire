"use client";

import Link from "next/link";
import { useAdminClient } from "@/api/context";
import { CopyIdButton } from "@/components/copy-field";
import { IdentityMark } from "@/components/identity-mark";
import { AppsIcon, OpenIcon, CalendarIcon } from "@/components/icons";
import { LoadMore } from "@/components/load-more";
import { PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingRows } from "@/components/states";
import { Card } from "@/components/ui/card";
import { useCursorList } from "@/hooks/use-cursor-list";
import { usePermissions } from "@/hooks/use-me";
import { formatDateTime } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { routes } from "@/lib/routes";
import { strings } from "@/strings";
import { CreateApplicationDialog } from "./create-application-dialog";

export function ApplicationsList() {
  const client = useAdminClient();
  const { isOwner } = usePermissions(undefined);
  const list = useCursorList(keys.applications, (cursor, signal) =>
    client.listApplications({ cursor }, { signal }),
  );
  return (
    <>
      <PageHeader
        title={strings.applications.title}
        description={strings.applications.subtitle}
        actions={isOwner && <CreateApplicationDialog />}
      />
      {list.isPending || list.isError || list.items.length === 0 ? (
        <Card>
          {list.isPending ? (
            <LoadingRows />
          ) : list.isError ? (
            <ErrorState error={list.error} onRetry={() => list.refetch()} />
          ) : (
            <EmptyState
              icon={AppsIcon}
              action={isOwner ? <CreateApplicationDialog /> : undefined}
            >
              {isOwner
                ? strings.applications.empty
                : strings.applications.emptyNoRole}
            </EmptyState>
          )}
        </Card>
      ) : (
        <ul className="divide-y rounded-xl border bg-card p-2 shadow-panel">
          {list.items.map((application) => (
            <li
              key={application.id}
              className="group relative grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-lg px-3 py-4 hover:bg-sidebar sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]"
            >
              <IdentityMark
                name={application.name}
                id={application.id}
                className="size-10 rounded-xl"
              />
              <div className="min-w-0">
                <Link
                  className="block truncate text-[15px] font-semibold tracking-tight after:absolute after:inset-0 after:rounded-lg hover:text-primary"
                  href={routes.section("application", application.id)}
                >
                  {application.name}
                </Link>
                <div className="flex items-center gap-1 font-mono text-xs text-muted-foreground">
                  <span className="truncate">{application.id}</span>
                  <span className="relative inline-flex">
                    <CopyIdButton
                      value={application.id}
                      label={strings.applications.id}
                    />
                  </span>
                </div>
              </div>
              <div className="col-start-2 flex items-center gap-1.5 text-xs text-muted-foreground sm:col-start-3 sm:mr-4">
                <CalendarIcon aria-hidden="true" className="size-3.5" />
                {strings.applications.created}{" "}
                {formatDateTime(application.created_at)}
              </div>
              <OpenIcon
                aria-hidden="true"
                className="col-start-3 row-start-1 size-4 text-muted-foreground group-hover:text-primary sm:col-start-4"
              />
            </li>
          ))}
        </ul>
      )}
      <LoadMore {...list} />
    </>
  );
}
