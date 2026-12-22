"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useAdminClient } from "@/api/context";
import type { Participant } from "@/api/types";
import { ActionsHead } from "@/components/actions-head";
import { ConfirmButton } from "@/components/confirm-dialog";
import { CopyIdButton } from "@/components/copy-field";
import { LoadMore } from "@/components/load-more";
import { EmptyState, ErrorState, LoadingRows } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import type { Permissions } from "@/hooks/use-me";
import { errorMessage, formatDateTime } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { routes } from "@/lib/routes";
import { strings } from "@/strings";
import { AddParticipantDialog } from "./add-participant-dialog";

interface RowProps {
  app: string;
  channelId: string;
  participant: Participant;
  permissions: Permissions;
}

function AdminToggle({
  app,
  channelId,
  participant,
}: Omit<RowProps, "permissions">) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const toggle = useMutation({
    mutationFn: async () => {
      if (participant.is_admin)
        await client.removeAdmin(app, channelId, participant.user_id);
      else await client.assignAdmin(app, channelId, participant.user_id);
    },
    onSuccess: () => {
      toast(
        participant.is_admin
          ? strings.channels.adminRemovedToast
          : strings.channels.adminAssignedToast,
        "success",
      );
      return queryClient.invalidateQueries({
        queryKey: keys.participants(app, channelId),
      });
    },
  });
  return (
    <span className="flex items-center gap-2">
      {toggle.isError && (
        <span role="alert" className="text-xs text-error">
          {errorMessage(toggle.error)}
        </span>
      )}
      <Button
        variant="ghost"
        size="sm"
        disabled={toggle.isPending}
        onClick={() => toggle.mutate()}
      >
        {participant.is_admin
          ? strings.channels.removeAdmin
          : strings.channels.makeAdmin}
      </Button>
    </span>
  );
}

function ParticipantRow({
  app,
  channelId,
  participant,
  permissions,
}: RowProps) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  return (
    <TableRow>
      <TableCell
        mobileLabel={strings.channels.userId}
        className="font-mono text-xs"
      >
        <span className="inline-flex items-center gap-1.5">
          {permissions.can("users.read") ? (
            <Link
              className="hover:underline"
              href={routes.section("users", app, participant.user_id)}
            >
              {participant.user_id}
            </Link>
          ) : (
            participant.user_id
          )}
          <CopyIdButton
            value={participant.user_id}
            label={strings.channels.userId}
          />
          {participant.metadata?.["agent"] === true && (
            <Badge variant="secondary">{strings.channels.agent}</Badge>
          )}
        </span>
      </TableCell>
      <TableCell mobileLabel={strings.channels.role}>
        {participant.role}
      </TableCell>
      <TableCell mobileLabel={strings.channels.channelAdmin}>
        {participant.is_admin && <Badge>{strings.channels.channelAdmin}</Badge>}
      </TableCell>
      <TableCell
        mobileLabel={strings.channels.joined}
        className="tabular-nums text-muted-foreground"
      >
        {formatDateTime(participant.joined_at)}
      </TableCell>
      <TableCell mobileLabel={strings.common.actions}>
        <div className="flex justify-end gap-1">
          {permissions.can("admins.assign") && (
            <AdminToggle
              app={app}
              channelId={channelId}
              participant={participant}
            />
          )}
          {permissions.can("members.write") && (
            <ConfirmButton
              variant="ghost"
              label={strings.common.remove}
              title={strings.channels.removeParticipantTitle}
              description={strings.channels.removeParticipantBody}
              onConfirm={async () => {
                await client.removeParticipant(
                  app,
                  channelId,
                  participant.user_id,
                );
                toast(strings.channels.participantRemovedToast, "success");
                await queryClient.invalidateQueries({
                  queryKey: keys.participants(app, channelId),
                });
              }}
            />
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}

export function ParticipantsPanel({
  app,
  channelId,
  permissions,
}: {
  app: string;
  channelId: string;
  permissions: Permissions;
}) {
  const client = useAdminClient();
  const list = useCursorList(
    keys.participants(app, channelId),
    (cursor, signal) =>
      client.participants(app, channelId, { cursor }, { signal }),
  );
  const active = list.items.filter(
    (participant) => participant.left_at === null,
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>{strings.channels.participants}</CardTitle>
        {permissions.can("members.write") && (
          <AddParticipantDialog app={app} channelId={channelId} />
        )}
      </CardHeader>
      {list.isPending ? (
        <LoadingRows rows={3} />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : active.length === 0 ? (
        <EmptyState>{strings.channels.participantsEmpty}</EmptyState>
      ) : (
        <Table stackOnMobile>
          <TableHeader>
            <TableRow>
              <TableHead>{strings.channels.userId}</TableHead>
              <TableHead>{strings.channels.role}</TableHead>
              <TableHead>{strings.channels.channelAdmin}</TableHead>
              <TableHead>{strings.channels.joined}</TableHead>
              <ActionsHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {active.map((participant) => (
              <ParticipantRow
                key={participant.user_id}
                app={app}
                channelId={channelId}
                participant={participant}
                permissions={permissions}
              />
            ))}
          </TableBody>
        </Table>
      )}
      <LoadMore {...list} />
    </Card>
  );
}
