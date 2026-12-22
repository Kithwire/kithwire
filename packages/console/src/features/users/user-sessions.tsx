"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useAdminClient } from "@/api/context";
import type { Session } from "@/api/types";
import { ActionsHead } from "@/components/actions-head";
import { ConfirmButton } from "@/components/confirm-dialog";
import { CopyIdButton } from "@/components/copy-field";
import { LoadMore } from "@/components/load-more";
import { EmptyState, ErrorState, LoadingRows } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { useCursorList } from "@/hooks/use-cursor-list";
import { formatDateTime, isPast } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { strings } from "@/strings";

const isLive = (session: Session) =>
  session.revoked_at === null && !isPast(session.expires_at);

function SessionRow({
  session,
  canRevoke,
  onRevoke,
}: {
  session: Session;
  canRevoke: boolean;
  onRevoke: () => Promise<unknown>;
}) {
  return (
    <TableRow>
      <TableCell
        mobileLabel={strings.users.sessionId}
        className="font-mono text-xs"
      >
        <span className="inline-flex items-center gap-1">
          {session.id}
          <CopyIdButton value={session.id} label={strings.users.sessionId} />
        </span>
      </TableCell>
      <TableCell
        mobileLabel={strings.users.issuedBy}
        className="text-muted-foreground"
      >
        {session.issued_by ?? "—"}
      </TableCell>
      <TableCell
        mobileLabel={strings.users.issued}
        className="tabular-nums text-muted-foreground"
      >
        {formatDateTime(session.created_at)}
      </TableCell>
      <TableCell
        mobileLabel={strings.users.expires}
        className="tabular-nums text-muted-foreground"
      >
        {formatDateTime(session.expires_at)}
      </TableCell>
      <TableCell mobileLabel={strings.users.status}>
        {session.revoked_at !== null ? (
          <Badge variant="outline">{strings.users.revoked}</Badge>
        ) : isPast(session.expires_at) ? (
          <Badge variant="outline">{strings.apiKeys.expired}</Badge>
        ) : (
          <Badge variant="success">{strings.apiKeys.active}</Badge>
        )}
      </TableCell>
      <TableCell mobileLabel={strings.common.actions} className="text-right">
        {canRevoke && isLive(session) && (
          <ConfirmButton
            variant="ghost"
            label={strings.users.revoke}
            title={strings.users.revokeOneTitle}
            description={strings.users.revokeOneBody}
            onConfirm={onRevoke}
          />
        )}
      </TableCell>
    </TableRow>
  );
}

export function UserSessions({
  app,
  userId,
  canRevoke,
}: {
  app: string;
  userId: string;
  canRevoke: boolean;
}) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const list = useCursorList(keys.sessions(app, userId), (cursor, signal) =>
    client.userSessions(app, userId, { cursor }, { signal }),
  );
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: keys.sessions(app, userId) });
  return (
    <Card>
      <CardHeader>
        <CardTitle>{strings.users.sessions}</CardTitle>
        {canRevoke && list.items.some(isLive) && (
          <ConfirmButton
            label={strings.users.revokeAll}
            title={strings.users.revokeAllTitle}
            description={strings.users.revokeAllBody}
            onConfirm={async () => {
              await client.revokeUserSessions(app, userId);
              toast(strings.users.allSessionsRevokedToast, "success");
              await refresh();
            }}
          />
        )}
      </CardHeader>
      {list.isPending ? (
        <LoadingRows rows={2} />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : list.items.length === 0 ? (
        <EmptyState>{strings.users.sessionsEmpty}</EmptyState>
      ) : (
        <Table stackOnMobile>
          <TableHeader>
            <TableRow>
              <TableHead>{strings.users.sessionId}</TableHead>
              <TableHead>{strings.users.issuedBy}</TableHead>
              <TableHead>{strings.users.issued}</TableHead>
              <TableHead>{strings.users.expires}</TableHead>
              <TableHead>{strings.users.status}</TableHead>
              <ActionsHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.items.map((session) => (
              <SessionRow
                key={session.id}
                session={session}
                canRevoke={canRevoke}
                onRevoke={async () => {
                  await client.revokeSession(app, session.id);
                  toast(strings.users.sessionRevokedToast, "success");
                  await refresh();
                }}
              />
            ))}
          </TableBody>
        </Table>
      )}
      <LoadMore {...list} />
    </Card>
  );
}
