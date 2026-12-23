"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useAdminClient } from "@/api/context";
import type { PushChanges, PushConfig } from "@/api/types";
import { ConfirmButton } from "@/components/confirm-dialog";
import { Field } from "@/components/field";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { errorMessage, formatDateTime } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { strings } from "@/strings";
import { pushErrorText } from "./push-errors";

/**
 * Push that sends Message content can be changed or enabled only with Content
 * read; without it the Operator may still turn it off, stop the content or
 * delete the credentials (the gateway decides the same way).
 */
export function PushStatusCard({
  app,
  config,
  devices,
  canSendContent,
  onReplace,
}: {
  app: string;
  config: PushConfig;
  devices: number;
  canSendContent: boolean;
  onReplace: () => void;
}) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const change = useMutation({
    mutationFn: (changes: PushChanges) => client.savePush(app, changes),
    onSuccess: (status) => {
      queryClient.setQueryData(keys.push(app), status);
      toast(strings.push.updatedToast, "success");
    },
    onError: (err) => toast(errorMessage(err), "destructive"),
  });
  const locked = config.include_content && !canSendContent;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {strings.push.statusTitle}
          {config.enabled ? (
            <Badge variant="success">{strings.push.enabled}</Badge>
          ) : (
            <Badge variant="outline">{strings.push.disabled}</Badge>
          )}
        </CardTitle>
        <div className="flex flex-wrap gap-2">
          {(config.enabled || !locked) && (
            <Button
              variant="outline"
              size="sm"
              disabled={change.isPending}
              onClick={() => change.mutate({ enabled: !config.enabled })}
            >
              {config.enabled ? strings.push.disable : strings.push.enable}
            </Button>
          )}
          {(config.include_content || canSendContent) && (
            <Button
              variant="outline"
              size="sm"
              disabled={change.isPending}
              onClick={() =>
                change.mutate({ include_content: !config.include_content })
              }
            >
              {config.include_content
                ? strings.push.stopContent
                : strings.push.sendContent}
            </Button>
          )}
          {!locked && (
            <Button variant="outline" size="sm" onClick={onReplace}>
              {strings.push.replace}
            </Button>
          )}
          <ConfirmButton
            label={strings.push.delete}
            title={strings.push.deleteTitle}
            description={strings.push.deleteBody}
            onConfirm={async () => {
              await client.deletePush(app);
              toast(strings.push.deletedToast, "success");
              await queryClient.invalidateQueries({ queryKey: keys.push(app) });
            }}
          />
        </div>
      </CardHeader>
      <CardContent className="grid gap-3">
        {config.last_error !== null && (
          <Alert variant="warning">
            {pushErrorText(config.last_error)}{" "}
            <span className="whitespace-nowrap">
              ({formatDateTime(config.last_error_at)})
            </span>
          </Alert>
        )}
        {locked && <Alert variant="info">{strings.push.contentLocked}</Alert>}
        <dl className="divide-y">
          <Field label={strings.push.project}>
            <span className="font-mono text-xs">{config.project_id}</span>
          </Field>
          <Field label={strings.push.clientEmail}>
            <span className="font-mono text-xs break-all">
              {config.client_email}
            </span>
          </Field>
          <Field label={strings.push.content}>
            {config.include_content ? (
              <Badge variant="warning">{strings.push.contentIncluded}</Badge>
            ) : (
              <Badge variant="outline">{strings.push.contentGeneric}</Badge>
            )}
          </Field>
          <Field label={strings.push.devices}>{devices}</Field>
          <Field label={strings.push.lastSent}>
            {formatDateTime(config.last_sent_at)}
          </Field>
          <Field label={strings.push.updated}>
            {formatDateTime(config.updated_at)}
          </Field>
        </dl>
      </CardContent>
    </Card>
  );
}
