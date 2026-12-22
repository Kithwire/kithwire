"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRef, useState } from "react";
import { useAdminClient } from "@/api/context";
import type { Webhook } from "@/api/types";
import { ActionsHead } from "@/components/actions-head";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyIdButton } from "@/components/copy-field";
import { MoreHorizontalIcon, PlusIcon, WebhookIcon } from "@/components/icons";
import { PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingRows } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { errorMessage } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { routes } from "@/lib/routes";
import { strings } from "@/strings";
import { RollWebhookSecretButton } from "./roll-webhook-secret-button";
import { CreateWebhookDialog, EditWebhookDialog } from "./webhook-form-dialog";

interface RowProps {
  app: string;
  webhook: Webhook;
  canSendContent: boolean;
}

/**
 * An endpoint that sends Message content can be changed or enabled only with
 * Content read; without it the Operator may still stop it: disable, roll its
 * secret or delete it (the gateway decides the same way).
 */
function WebhookActions({ app, webhook, canSendContent }: RowProps) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [editOpen, setEditOpen] = useState(false);
  const [disableOpen, setDisableOpen] = useState(false);
  const [rollOpen, setRollOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: keys.webhooks(app) });

  const enable = useMutation({
    mutationFn: () => client.updateWebhook(app, webhook.id, { enabled: true }),
    onSuccess: async () => {
      toast(strings.webhooks.enabledToast, "success");
      await refresh();
    },
    onError: (err) => toast(errorMessage(err), "destructive"),
  });

  const locked = webhook.include_content && !canSendContent;

  return (
    <div className="flex items-center justify-end gap-1">
      {locked && (
        <span
          className="mr-1 text-xs text-muted-foreground"
          title={strings.webhooks.contentLockedHint}
        >
          {strings.webhooks.contentLocked}
          <span className="sr-only">
            : {strings.webhooks.contentLockedHint}
          </span>
        </span>
      )}
      <Link
        className={buttonVariants({ variant: "ghost", size: "sm" })}
        href={routes.section("webhooks", app, webhook.id)}
      >
        {strings.webhooks.deliveries}
      </Link>
      <DropdownMenu>
        <DropdownMenuTrigger
          ref={menuTriggerRef}
          className={buttonVariants({
            variant: "ghost",
            size: "icon",
            className: "size-7",
          })}
          aria-label={`${strings.common.moreActions} ${webhook.url}`}
        >
          <MoreHorizontalIcon className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {!locked && (
            <DropdownMenuItem onClick={() => setEditOpen(true)}>
              {strings.common.edit}
            </DropdownMenuItem>
          )}
          {webhook.enabled ? (
            <DropdownMenuItem onClick={() => setDisableOpen(true)}>
              {strings.webhooks.disable}
            </DropdownMenuItem>
          ) : (
            !locked && (
              <DropdownMenuItem
                disabled={enable.isPending}
                onClick={() => enable.mutate()}
              >
                {strings.webhooks.enable}
              </DropdownMenuItem>
            )
          )}
          <DropdownMenuItem onClick={() => setRollOpen(true)}>
            {strings.webhooks.roll}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem destructive onClick={() => setDeleteOpen(true)}>
            {strings.webhooks.delete}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {!locked && (
        <EditWebhookDialog
          app={app}
          webhook={webhook}
          canSendContent={canSendContent}
          open={editOpen}
          onOpenChange={setEditOpen}
          hideTrigger
        />
      )}
      <ConfirmDialog
        open={disableOpen}
        onOpenChange={setDisableOpen}
        title={strings.webhooks.disableTitle}
        description={strings.webhooks.disableBody}
        confirmLabel={strings.webhooks.disable}
        returnFocusTo={menuTriggerRef}
        onConfirm={async () => {
          await client.updateWebhook(app, webhook.id, { enabled: false });
          toast(strings.webhooks.disabledToast, "success");
          await refresh();
        }}
      />
      <RollWebhookSecretButton
        app={app}
        webhook={webhook}
        open={rollOpen}
        onOpenChange={setRollOpen}
        hideTrigger
      />
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={strings.webhooks.deleteTitle}
        description={strings.webhooks.deleteBody}
        confirmLabel={strings.webhooks.delete}
        returnFocusTo={menuTriggerRef}
        onConfirm={async () => {
          await client.deleteWebhook(app, webhook.id);
          toast(strings.webhooks.deletedToast, "success");
          await refresh();
        }}
      />
    </div>
  );
}

function WebhookRow({ app, webhook, canSendContent }: RowProps) {
  return (
    <TableRow>
      <TableCell mobileLabel={strings.webhooks.url} className="max-w-xs">
        <div className="flex items-start gap-1">
          <Link
            className="break-all font-mono text-xs hover:underline"
            href={routes.section("webhooks", app, webhook.id)}
          >
            {webhook.url}
          </Link>
          <CopyIdButton value={webhook.url} label={strings.webhooks.url} />
        </div>
        {webhook.description !== "" && (
          <p className="text-xs text-muted-foreground">{webhook.description}</p>
        )}
      </TableCell>
      <TableCell mobileLabel={strings.webhooks.events}>
        <div className="flex max-w-xs flex-wrap gap-1">
          {webhook.events.map((type) => (
            <Badge key={type} variant="secondary" className="font-mono">
              {type}
            </Badge>
          ))}
        </div>
      </TableCell>
      <TableCell mobileLabel={strings.webhooks.content}>
        {webhook.include_content ? (
          <Badge variant="warning">{strings.webhooks.contentIncluded}</Badge>
        ) : (
          <Badge variant="outline">{strings.webhooks.routingOnly}</Badge>
        )}
      </TableCell>
      <TableCell mobileLabel={strings.webhooks.status}>
        {webhook.enabled ? (
          <Badge variant="success">{strings.webhooks.enabled}</Badge>
        ) : (
          <Badge variant="outline">{strings.webhooks.disabled}</Badge>
        )}
      </TableCell>
      <TableCell mobileLabel={strings.common.actions}>
        <WebhookActions
          app={app}
          webhook={webhook}
          canSendContent={canSendContent}
        />
      </TableCell>
    </TableRow>
  );
}

function WebhooksTable({
  app,
  canSendContent,
  onCreate,
}: {
  app: string;
  canSendContent: boolean;
  onCreate: () => void;
}) {
  const client = useAdminClient();
  const list = useQuery({
    queryKey: keys.webhooks(app),
    queryFn: ({ signal }) => client.listWebhooks(app, { signal }),
  });
  if (list.isPending) return <LoadingRows />;
  if (list.isError)
    return <ErrorState error={list.error} onRetry={() => list.refetch()} />;
  if (list.data.items.length === 0)
    return (
      <EmptyState
        icon={WebhookIcon}
        action={
          <Button onClick={onCreate}>
            <PlusIcon className="size-4" />
            {strings.webhooks.create}
          </Button>
        }
      >
        {strings.webhooks.empty}
      </EmptyState>
    );
  return (
    <Table stackOnMobile>
      <TableHeader>
        <TableRow>
          <TableHead>{strings.webhooks.url}</TableHead>
          <TableHead>{strings.webhooks.events}</TableHead>
          <TableHead>{strings.webhooks.content}</TableHead>
          <TableHead>{strings.webhooks.status}</TableHead>
          <ActionsHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {list.data.items.map((webhook) => (
          <WebhookRow
            key={webhook.id}
            app={app}
            webhook={webhook}
            canSendContent={canSendContent}
          />
        ))}
      </TableBody>
    </Table>
  );
}

export function WebhooksList({
  app,
  canSendContent,
}: {
  app: string;
  canSendContent: boolean;
}) {
  const [createOpen, setCreateOpen] = useState(false);
  return (
    <>
      <PageHeader
        title={strings.webhooks.title}
        description={strings.webhooks.subtitle}
        actions={
          <Button onClick={() => setCreateOpen(true)}>
            <PlusIcon className="size-4" />
            {strings.webhooks.create}
          </Button>
        }
      />
      <Card>
        <WebhooksTable
          app={app}
          canSendContent={canSendContent}
          onCreate={() => setCreateOpen(true)}
        />
      </Card>
      <CreateWebhookDialog
        app={app}
        canSendContent={canSendContent}
        open={createOpen}
        onOpenChange={setCreateOpen}
        hideTrigger
      />
    </>
  );
}
