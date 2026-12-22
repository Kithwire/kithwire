"use client";
import { IdentityMark } from "@/components/identity-mark";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { type FormEvent, useState } from "react";
import { useAdminClient } from "@/api/context";
import type { UserStatus } from "@/api/types";
import { CopyIdButton } from "@/components/copy-field";
import { UsersIcon } from "@/components/icons";
import { LoadMore } from "@/components/load-more";
import { PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingRows } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useCursorList } from "@/hooks/use-cursor-list";
import { useReplaceSearchParams } from "@/hooks/use-search-param";
import { formatDateTime } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { routes } from "@/lib/routes";
import { strings } from "@/strings";
import { UserStatusBadge } from "./user-status-badge";

const ALL_STATUS = "__all__";

const parseStatus = (raw: string | null): UserStatus | undefined =>
  raw === "active" || raw === "disabled" ? raw : undefined;

function UsersTable({
  app,
  q,
  status,
  onClearFilters,
}: {
  app: string;
  q: string;
  status?: UserStatus;
  onClearFilters?: () => void;
}) {
  const client = useAdminClient();
  const list = useCursorList(
    [...keys.users(app), q, status ?? ""],
    (cursor, signal) =>
      client.listUsers(app, { q, status, cursor }, { signal }),
  );
  if (list.isPending) return <LoadingRows />;
  if (list.isError)
    return <ErrorState error={list.error} onRetry={() => list.refetch()} />;
  if (list.items.length === 0) {
    const filtered = q !== "" || status !== undefined;
    return (
      <EmptyState
        icon={UsersIcon}
        action={
          filtered && onClearFilters ? (
            <Button variant="outline" size="sm" onClick={onClearFilters}>
              {strings.common.clearFilters}
            </Button>
          ) : undefined
        }
      >
        {filtered ? strings.users.emptyFiltered : strings.users.empty}
      </EmptyState>
    );
  }
  return (
    <>
      <Table stackOnMobile>
        <TableHeader>
          <TableRow>
            <TableHead>{strings.users.id}</TableHead>
            <TableHead>{strings.users.nickname}</TableHead>
            <TableHead>{strings.users.status}</TableHead>
            <TableHead>{strings.users.created}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {list.items.map((user) => (
            <TableRow key={user.id}>
              <TableCell
                mobileLabel={strings.users.id}
                className="font-mono text-xs"
              >
                <span className="inline-flex items-center gap-1">
                  <Link
                    className="hover:underline"
                    href={routes.section("users", app, user.id)}
                  >
                    {user.id}
                  </Link>
                  <CopyIdButton value={user.id} label={strings.users.id} />
                </span>
              </TableCell>
              <TableCell mobileLabel={strings.users.nickname}>
                <div className="flex items-center gap-2.5 font-medium">
                  <IdentityMark id={user.id} name={user.nickname || user.id} />
                  {user.nickname ?? "—"}
                </div>
              </TableCell>
              <TableCell mobileLabel={strings.users.status}>
                <UserStatusBadge status={user.status} />
              </TableCell>
              <TableCell
                mobileLabel={strings.users.created}
                className="tabular-nums text-muted-foreground"
              >
                {formatDateTime(user.created_at)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <LoadMore {...list} />
    </>
  );
}

function UsersListContent({ app }: { app: string }) {
  const searchParams = useSearchParams();
  const replaceParams = useReplaceSearchParams();
  const q = searchParams.get("q") ?? "";
  const status = parseStatus(searchParams.get("status"));

  const [draft, setDraft] = useState(q);
  const [syncedQ, setSyncedQ] = useState(q);
  if (q !== syncedQ) {
    setSyncedQ(q);
    setDraft(q);
  }

  const hasFilters = q !== "" || status !== undefined;

  const updateFilters = (nextQ: string, nextStatus: UserStatus | undefined) => {
    replaceParams({
      q: nextQ || undefined,
      status: nextStatus,
    });
  };

  const clearFilters = () => {
    setDraft("");
    updateFilters("", undefined);
  };

  const search = (event: FormEvent) => {
    event.preventDefault();
    updateFilters(draft.trim(), status);
  };

  return (
    <>
      <PageHeader
        title={strings.users.title}
        description={strings.users.subtitle}
      />
      <Card>
        <form
          className="grid grid-cols-1 items-center gap-2 border-b p-4 sm:flex sm:flex-wrap max-sm:[&>input]:max-w-none max-sm:[&>button]:w-full"
          onSubmit={search}
        >
          <Input
            className="max-w-xs"
            type="search"
            aria-label={strings.users.search}
            placeholder={strings.users.search}
            value={draft}
            onChange={(event) => {
              const next = event.target.value;
              setDraft(next);
              if (next === "" && q !== "") updateFilters("", status);
            }}
          />
          <Select
            items={{
              [ALL_STATUS]: strings.common.all,
              ...strings.users.statuses,
            }}
            value={status ?? ALL_STATUS}
            onValueChange={(value) =>
              updateFilters(
                q,
                value === ALL_STATUS ? undefined : (value as UserStatus),
              )
            }
          >
            <SelectTrigger aria-label={strings.users.status}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_STATUS}>{strings.common.all}</SelectItem>
              <SelectItem value="active">
                {strings.users.statuses.active}
              </SelectItem>
              <SelectItem value="disabled">
                {strings.users.statuses.disabled}
              </SelectItem>
            </SelectContent>
          </Select>
          <Button type="submit" variant="outline">
            {strings.common.search}
          </Button>
          {hasFilters && (
            <Button type="button" variant="ghost" onClick={clearFilters}>
              {strings.common.clearFilters}
            </Button>
          )}
        </form>
        <UsersTable
          app={app}
          q={q}
          status={status}
          onClearFilters={clearFilters}
        />
      </Card>
    </>
  );
}

export function UsersList({ app }: { app: string }) {
  return <UsersListContent key={app} app={app} />;
}
