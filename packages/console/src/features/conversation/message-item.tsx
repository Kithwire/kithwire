"use client";
import { IdentityMark } from "@/components/identity-mark";

import { AgentBadge, MessageContent } from "@kithwire/chat-react";
import Link from "next/link";
import { useState } from "react";
import { ConfirmButton } from "@/components/confirm-dialog";
import { CopyIdButton } from "@/components/copy-field";
import { CodeIcon } from "@/components/icons";
import { JsonView } from "@/components/json-view";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatDateTime } from "@/lib/format";
import { routes } from "@/lib/routes";
import { strings } from "@/strings";
import { AttachmentList } from "./attachment-list";
import type { DisplayMessage } from "./history";

function Body({ item }: { item: DisplayMessage }) {
  const { message, wire } = item;
  if (wire.is_deleted)
    return (
      <p className="text-sm italic text-muted-foreground">
        {strings.conversation.deleted}
      </p>
    );
  if (message === null)
    return (
      <p className="text-sm text-muted-foreground">
        {wire.content || strings.conversation.unknown}
      </p>
    );
  // File Messages: the caption here, the files through AttachmentList.
  if (message.type === "file")
    return message.content ? (
      <p className="text-sm whitespace-pre-wrap">{message.content}</p>
    ) : null;
  return null;
}

export function MessageItem({
  app,
  channelId,
  item,
  senderIsAgent,
  canReadUsers = false,
  onDelete,
}: {
  app: string;
  channelId: string;
  item: DisplayMessage;
  senderIsAgent: boolean;
  canReadUsers?: boolean;
  /** Present when the Operator may delete Messages. */
  onDelete?: () => Promise<unknown>;
}) {
  const [inspectOpen, setInspectOpen] = useState(false);
  const { message, wire } = item;
  const sdkRendered =
    message !== null && message.type !== "file" && !wire.is_deleted;
  return (
    <li
      className="group grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 px-4 py-3 hover:bg-muted/30"
      data-message-id={item.key}
    >
      <IdentityMark
        id={wire.sender_id}
        name={wire.sender_id}
        className="row-span-2"
      />
      <div className="flex flex-wrap items-center gap-2 text-xs [overflow-wrap:anywhere]">
        {canReadUsers ? (
          <Link
            href={routes.section("users", app, wire.sender_id)}
            className="font-mono font-medium text-foreground hover:text-primary hover:underline"
          >
            {wire.sender_id}
          </Link>
        ) : (
          <span className="font-mono font-medium">{wire.sender_id}</span>
        )}
        {senderIsAgent && <AgentBadge />}
        <span className="tabular-nums text-muted-foreground">
          {formatDateTime(wire.created_at)}
        </span>
        <span className="tabular-nums text-muted-foreground">#{item.key}</span>
        {wire.parent_id !== null && (
          <span className="tabular-nums text-muted-foreground">
            {strings.conversation.reply} #{String(wire.parent_id)}
          </span>
        )}
        {item.visibleTo && (
          <span className="text-status-warning-fg">
            {strings.conversation.visibleTo} {item.visibleTo.join(", ")}
          </span>
        )}
        <span className="ml-auto flex items-center gap-1 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setInspectOpen(true)}
            aria-label={`${strings.conversation.inspectMessage} #${item.key}`}
          >
            <CodeIcon className="size-3.5" />
            {strings.conversation.inspectMessage}
          </Button>
          {onDelete && !wire.is_deleted && (
            <ConfirmButton
              variant="ghost"
              label={strings.conversation.delete}
              title={strings.conversation.deleteTitle}
              description={strings.conversation.deleteBody}
              onConfirm={onDelete}
            />
          )}
        </span>
      </div>
      <div className="max-w-2xl">
        {sdkRendered ? (
          <MessageContent
            message={message}
            isOwn={false}
            senderIsAgent={senderIsAgent}
          />
        ) : (
          <Body item={item} />
        )}
        {!wire.is_deleted && (
          <AttachmentList
            app={app}
            channelId={channelId}
            attachments={wire.attachments ?? []}
          />
        )}
      </div>
      <Dialog open={inspectOpen} onOpenChange={setInspectOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-1.5">
              <span>
                {strings.conversation.rawPayloadTitle} #{item.key}
              </span>
              <CopyIdButton
                value={item.key}
                label={strings.conversation.rawPayloadTitle}
              />
            </DialogTitle>
            <DialogDescription className="font-mono text-xs">
              {wire.sender_id} · {formatDateTime(wire.created_at)}
            </DialogDescription>
          </DialogHeader>
          <JsonView value={wire} />
        </DialogContent>
      </Dialog>
    </li>
  );
}
