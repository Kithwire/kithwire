"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useAdminClient } from "@/api/context";
import {
  CHANNEL_STATUSES,
  type Channel,
  type ChannelChanges,
  type ChannelStatus,
} from "@/api/types";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyIdButton } from "@/components/copy-field";
import { Field } from "@/components/field";
import { JsonView } from "@/components/json-view";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { errorMessage, formatDateTime } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { strings } from "@/strings";
import { ChannelStatusBadge } from "./channel-status-badge";

/** Parses metadata text: a JSON object, or null when it is not one. */
export function parseMetadata(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function useChannelUpdate(app: string, channelId: string) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (changes: ChannelChanges) =>
      client.updateChannel(app, channelId, changes),
    onSuccess: async (updated) => {
      queryClient.setQueryData(keys.channel(app, channelId), updated);
      await queryClient.invalidateQueries({ queryKey: keys.channels(app) });
    },
  });
}

function MetadataEditor({ app, channel }: { app: string; channel: Channel }) {
  const update = useChannelUpdate(app, channel.id);
  const { toast } = useToast();
  const [text, setText] = useState<string | null>(null);
  if (text === null)
    return (
      <div className="grid gap-2">
        <JsonView value={channel.metadata} />
        <div>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              setText(JSON.stringify(channel.metadata ?? {}, null, 2))
            }
          >
            {strings.common.edit}
          </Button>
        </div>
      </div>
    );
  const parsed = parseMetadata(text);
  return (
    <div className="grid gap-2">
      <Textarea
        aria-label={strings.channels.metadata}
        rows={8}
        className="font-mono text-xs"
        value={text}
        onChange={(event) => setText(event.target.value)}
        aria-invalid={parsed === null}
      />
      {parsed === null && (
        <p className="text-xs text-error">{strings.channels.metadataInvalid}</p>
      )}
      {update.isError && (
        <Alert variant="destructive">{errorMessage(update.error)}</Alert>
      )}
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={parsed === null || update.isPending}
          onClick={() =>
            parsed &&
            update.mutate(
              { metadata: parsed },
              {
                onSuccess: () => {
                  toast(strings.channels.metadataSavedToast, "success");
                  setText(null);
                },
              },
            )
          }
        >
          {update.isPending ? strings.common.saving : strings.common.save}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={update.isPending}
          onClick={() => setText(null)}
        >
          {strings.common.cancel}
        </Button>
      </div>
    </div>
  );
}

function StatusControl({ app, channel }: { app: string; channel: Channel }) {
  const update = useChannelUpdate(app, channel.id);
  const { toast } = useToast();
  const [pendingStatus, setPendingStatus] = useState<ChannelStatus | null>(
    null,
  );

  return (
    <div className="flex items-center gap-2">
      <Select
        items={strings.channels.statuses}
        value={channel.status}
        disabled={update.isPending}
        onValueChange={(value) => {
          const next = value as ChannelStatus;
          if (next !== channel.status) setPendingStatus(next);
        }}
      >
        <SelectTrigger
          aria-label={strings.channels.changeStatus}
          className="w-36"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {CHANNEL_STATUSES.map((status) => (
            <SelectItem key={status} value={status}>
              {strings.channels.statuses[status]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <ConfirmDialog
        open={pendingStatus !== null}
        onOpenChange={(open) => {
          if (!open) setPendingStatus(null);
        }}
        title={strings.channels.statusChangeTitle}
        description={
          pendingStatus
            ? `${strings.channels.statusChangeBody} (${strings.channels.statuses[channel.status]} → ${strings.channels.statuses[pendingStatus]})`
            : strings.channels.statusChangeBody
        }
        confirmLabel={strings.common.confirm}
        destructive={pendingStatus !== "active"}
        onConfirm={async () => {
          if (!pendingStatus) return;
          await update.mutateAsync({ status: pendingStatus });
          toast(strings.channels.statusSaved, "success");
        }}
      />
    </div>
  );
}

export function ChannelSettings({
  app,
  channel,
  canWrite,
}: {
  app: string;
  channel: Channel;
  canWrite: boolean;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{strings.channels.details}</CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="divide-y">
          <Field label={strings.channels.id}>
            <span className="inline-flex items-center gap-1 font-mono text-xs">
              {channel.id}
              <CopyIdButton value={channel.id} label={strings.channels.id} />
            </span>
          </Field>
          <Field label={strings.channels.type}>{channel.type}</Field>
          <Field label={strings.channels.status}>
            {canWrite ? (
              <StatusControl app={app} channel={channel} />
            ) : (
              <ChannelStatusBadge status={channel.status} />
            )}
          </Field>
          <Field label={strings.channels.lastActivity}>
            <span className="tabular-nums">
              {channel.last_message_at === null
                ? strings.channels.noActivity
                : formatDateTime(channel.last_message_at)}
            </span>
          </Field>
          <Field label={strings.channels.created}>
            <span className="tabular-nums">
              {formatDateTime(channel.created_at)}
            </span>
          </Field>
        </dl>
        <h3 className="mt-4 mb-2 text-xs font-medium text-muted-foreground">
          {strings.channels.metadata}
        </h3>
        {canWrite ? (
          <MetadataEditor key={channel.id} app={app} channel={channel} />
        ) : (
          <JsonView value={channel.metadata} />
        )}
      </CardContent>
    </Card>
  );
}
