"use client";

import { formatFileSize, isHttpUrl } from "@kithwire/chat-core";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useAdminClient } from "@/api/context";
import type { AttachmentBody } from "@/api/types";
import { RefreshIcon } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDateTime, isPast } from "@/lib/format";
import { strings } from "@/strings";

interface ResolvedLink {
  url: string;
  expiresAt: string;
}

const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * One attachment. Its short-lived URL is requested only when the Operator
 * opens it: each request is a Content read. Presigned URLs expire after ~5 min;
 * expiry is scheduled directly against `expires_at` and held only in component
 * state (never cached in TanStack's mutation cache).
 */
function AttachmentItem({
  app,
  channelId,
  attachment,
}: {
  app: string;
  channelId: string;
  attachment: AttachmentBody;
}) {
  const client = useAdminClient();
  const [link, setLink] = useState<ResolvedLink | null>(null);
  const [expired, setExpired] = useState(false);
  const latest = useRef(0);

  useEffect(() => {
    return () => {
      latest.current += 1;
    };
  }, []);

  const open = useMutation({
    mutationFn: async (): Promise<void> => {
      const request = ++latest.current;
      const { url, expires_at } = await client.attachmentUrl(
        app,
        channelId,
        String(attachment.id),
      );
      if (!isHttpUrl(url))
        throw new Error(strings.conversation.attachmentFailed);
      if (latest.current === request) {
        setLink({ url, expiresAt: expires_at });
        setExpired(isPast(expires_at));
      }
    },
  });

  useEffect(() => {
    if (!link || expired) return;
    const deadline = Date.parse(link.expiresAt);
    if (Number.isNaN(deadline)) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      setExpired(true);
      return;
    }
    const timer = setTimeout(
      () => setExpired(true),
      Math.min(remaining, MAX_TIMEOUT_MS),
    );
    return () => clearTimeout(timer);
  }, [link, expired]);

  return (
    <li className="grid gap-1.5 rounded-md border bg-background px-2.5 py-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 truncate">
          <span className="font-medium">{attachment.file_name}</span>{" "}
          <span className="tabular-nums text-xs text-muted-foreground">
            {attachment.mime_type} ·{" "}
            {formatFileSize(Number(attachment.file_size))}
          </span>
        </span>
        {link === null ? (
          <Button
            variant="outline"
            size="sm"
            disabled={open.isPending}
            onClick={() => open.mutate()}
          >
            {open.isPending
              ? strings.conversation.opening
              : strings.conversation.open}
          </Button>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {expired ? (
              <Badge variant="warning">
                {strings.conversation.linkExpired}
              </Badge>
            ) : (
              <>
                <span className="tabular-nums text-xs text-muted-foreground">
                  {strings.conversation.linkExpiresAt}{" "}
                  {formatDateTime(link.expiresAt)}
                </span>
                <a
                  className="text-xs font-medium text-primary hover:underline"
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {strings.conversation.download}
                </a>
              </>
            )}
            <Button
              variant={expired ? "outline" : "ghost"}
              size="sm"
              disabled={open.isPending}
              onClick={() => open.mutate()}
            >
              <RefreshIcon className="size-3" />
              {open.isPending
                ? strings.conversation.opening
                : strings.conversation.refreshLink}
            </Button>
          </div>
        )}
      </div>
      {open.isError && (
        <p className="text-xs text-error">
          {strings.conversation.attachmentFailed}
        </p>
      )}
      {link !== null &&
        !expired &&
        attachment.mime_type.startsWith("image/") && (
          <img
            className="max-h-64 max-w-full rounded"
            src={link.url}
            alt={attachment.file_name}
          />
        )}
    </li>
  );
}

export function AttachmentList({
  app,
  channelId,
  attachments,
}: {
  app: string;
  channelId: string;
  attachments: AttachmentBody[];
}) {
  if (attachments.length === 0) return null;
  return (
    <ul className="mt-1.5 grid max-w-lg gap-1.5">
      {attachments.map((attachment) => (
        <AttachmentItem
          key={String(attachment.id)}
          app={app}
          channelId={channelId}
          attachment={attachment}
        />
      ))}
    </ul>
  );
}
