"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useAdminClient } from "@/api/context";
import type { ApiKey } from "@/api/types";
import { ActionsHead } from "@/components/actions-head";
import { ApplicationGate } from "@/components/application-gate";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyIdButton } from "@/components/copy-field";
import { KeyIcon, MoreHorizontalIcon, PlusIcon } from "@/components/icons";
import { LoadMore } from "@/components/load-more";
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
import { useCursorList } from "@/hooks/use-cursor-list";
import { formatDateTime, isPast } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { type AdminAction, holdsAll } from "@/permissions";
import { strings } from "@/strings";
import { CreateApiKeyDialog } from "./create-api-key-dialog";
import { EditApiKeyDialog } from "./edit-api-key-dialog";
import { RollApiKeyButton } from "./roll-api-key-button";

function KeyStatus({ apiKey }: { apiKey: ApiKey }) {
  if (apiKey.revoked_at !== null)
    return <Badge variant="destructive">{strings.apiKeys.revoked}</Badge>;
  if (isPast(apiKey.expires_at))
    return <Badge variant="warning">{strings.apiKeys.expired}</Badge>;
  return <Badge variant="success">{strings.apiKeys.active}</Badge>;
}

interface KeyProps {
  app: string;
  apiKey: ApiKey;
  held: ReadonlySet<AdminAction>;
}

/**
 * Edit, roll and revoke, offered only for a key whose grants the Operator
 * holds: the gateway refuses the Operator any other.
 */
function KeyActions({ app, apiKey, held }: KeyProps) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [rollOpen, setRollOpen] = useState(false);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);

  if (apiKey.revoked_at !== null) return null;
  if (!holdsAll(held, apiKey.grants))
    return (
      <p
        className="text-right text-xs text-muted-foreground"
        title={strings.apiKeys.beyondYourGrantsHint}
      >
        {strings.apiKeys.beyondYourGrants}
        <span className="sr-only">
          : {strings.apiKeys.beyondYourGrantsHint}
        </span>
      </p>
    );
  return (
    <div className="flex items-center justify-end gap-1">
      <EditApiKeyDialog app={app} apiKey={apiKey} held={held} />
      <DropdownMenu>
        <DropdownMenuTrigger
          ref={menuTriggerRef}
          className={buttonVariants({
            variant: "ghost",
            size: "icon",
            className: "size-7",
          })}
          aria-label={`${strings.common.moreActions} ${apiKey.name}`}
        >
          <MoreHorizontalIcon className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => setRollOpen(true)}>
            {strings.apiKeys.roll}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem destructive onClick={() => setRevokeOpen(true)}>
            {strings.apiKeys.revoke}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <RollApiKeyButton
        app={app}
        apiKey={apiKey}
        open={rollOpen}
        onOpenChange={setRollOpen}
        hideTrigger
      />
      <ConfirmDialog
        open={revokeOpen}
        onOpenChange={setRevokeOpen}
        title={strings.apiKeys.revokeTitle}
        description={strings.apiKeys.revokeBody}
        confirmLabel={strings.apiKeys.revoke}
        returnFocusTo={menuTriggerRef}
        onConfirm={async () => {
          await client.revokeApiKey(app, apiKey.id);
          toast(strings.apiKeys.revokedToast, "success");
          await queryClient.invalidateQueries({ queryKey: keys.apiKeys(app) });
        }}
      />
    </div>
  );
}

function KeyRow({ app, apiKey, held }: KeyProps) {
  return (
    <TableRow>
      <TableCell mobileLabel={strings.apiKeys.name} className="font-medium">
        {apiKey.name}
      </TableCell>
      <TableCell
        mobileLabel={strings.apiKeys.prefix}
        className="font-mono text-xs"
      >
        <span className="inline-flex items-center gap-1">
          <span>{apiKey.prefix}…</span>
          <CopyIdButton value={apiKey.prefix} label={strings.apiKeys.prefix} />
        </span>
      </TableCell>
      <TableCell mobileLabel={strings.apiKeys.grants}>
        <div className="flex max-w-sm flex-wrap gap-1">
          {apiKey.grants.map((grant) => (
            <Badge key={grant} variant="secondary" className="font-mono">
              {grant}
            </Badge>
          ))}
        </div>
      </TableCell>
      <TableCell
        mobileLabel={strings.apiKeys.lastUsed}
        className="tabular-nums text-muted-foreground"
      >
        {formatDateTime(apiKey.last_used_at)}
      </TableCell>
      <TableCell
        mobileLabel={strings.apiKeys.expires}
        className="tabular-nums text-muted-foreground"
      >
        {apiKey.expires_at === null
          ? strings.common.never
          : formatDateTime(apiKey.expires_at)}
      </TableCell>
      <TableCell mobileLabel={strings.apiKeys.status}>
        <KeyStatus apiKey={apiKey} />
      </TableCell>
      <TableCell mobileLabel={strings.common.actions}>
        <KeyActions app={app} apiKey={apiKey} held={held} />
      </TableCell>
    </TableRow>
  );
}

function ApiKeysTable({
  app,
  held,
  onCreate,
}: {
  app: string;
  held: ReadonlySet<AdminAction>;
  onCreate: () => void;
}) {
  const client = useAdminClient();
  const list = useCursorList(keys.apiKeys(app), (cursor, signal) =>
    client.listApiKeys(app, { cursor }, { signal }),
  );
  if (list.isPending) return <LoadingRows />;
  if (list.isError)
    return <ErrorState error={list.error} onRetry={() => list.refetch()} />;
  if (list.items.length === 0)
    return (
      <EmptyState
        icon={KeyIcon}
        action={
          <Button onClick={onCreate}>
            <PlusIcon className="size-4" />
            {strings.apiKeys.create}
          </Button>
        }
      >
        {strings.apiKeys.empty}
      </EmptyState>
    );
  return (
    <>
      <Table stackOnMobile>
        <TableHeader>
          <TableRow>
            <TableHead>{strings.apiKeys.name}</TableHead>
            <TableHead>{strings.apiKeys.prefix}</TableHead>
            <TableHead>{strings.apiKeys.grants}</TableHead>
            <TableHead>{strings.apiKeys.lastUsed}</TableHead>
            <TableHead>{strings.apiKeys.expires}</TableHead>
            <TableHead>{strings.apiKeys.status}</TableHead>
            <ActionsHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {list.items.map((apiKey) => (
            <KeyRow key={apiKey.id} app={app} apiKey={apiKey} held={held} />
          ))}
        </TableBody>
      </Table>
      <LoadMore {...list} />
    </>
  );
}

function ApiKeysContent({
  app,
  held,
}: {
  app: string;
  held: ReadonlySet<AdminAction>;
}) {
  const [createOpen, setCreateOpen] = useState(false);
  return (
    <>
      <PageHeader
        title={strings.apiKeys.title}
        description={strings.apiKeys.subtitle}
        actions={
          <Button onClick={() => setCreateOpen(true)}>
            <PlusIcon className="size-4" />
            {strings.apiKeys.create}
          </Button>
        }
      />
      <Card>
        <ApiKeysTable
          app={app}
          held={held}
          onCreate={() => setCreateOpen(true)}
        />
      </Card>
      <CreateApiKeyDialog
        app={app}
        held={held}
        open={createOpen}
        onOpenChange={setCreateOpen}
        hideTrigger
      />
    </>
  );
}

export function ApiKeysPage() {
  return (
    <ApplicationGate action="api_keys.manage">
      {(app, permissions) => (
        <ApiKeysContent key={app} app={app} held={permissions.actions} />
      )}
    </ApplicationGate>
  );
}
