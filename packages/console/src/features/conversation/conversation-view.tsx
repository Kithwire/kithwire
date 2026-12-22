"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { useAdminClient } from "@/api/context";
import type { Participant } from "@/api/types";
import { ApplicationGate } from "@/components/application-gate";
import { CopyIdButton } from "@/components/copy-field";
import { ArrowLeftIcon, ChannelsIcon } from "@/components/icons";
import { PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingRows } from "@/components/states";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { Permissions } from "@/hooks/use-me";
import { useSearchParam } from "@/hooks/use-search-param";
import { errorMessage } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { routes } from "@/lib/routes";
import { strings } from "@/strings";
import { MessageItem } from "./message-item";
import { useConversation } from "./use-conversation";

const MAX_AGENT_PAGES = 5;

/** Participants flagged as Agents (`metadata.agent`), paginated cleanly for rendering only. */
function useAgentIds(app: string, channelId: string): ReadonlySet<string> {
  const client = useAdminClient();
  const participants = useQuery({
    queryKey: [...keys.participants(app, channelId), "agents"],
    queryFn: async ({ signal }) => {
      const collected: Participant[] = [];
      let cursor: string | undefined;
      for (let pageIndex = 0; pageIndex < MAX_AGENT_PAGES; pageIndex++) {
        const page = await client.participants(
          app,
          channelId,
          { cursor, limit: 100 },
          { signal },
        );
        collected.push(...page.items);
        if (!page.next_cursor) break;
        cursor = page.next_cursor;
      }
      return collected;
    },
  });
  return useMemo(
    () =>
      new Set(
        (participants.data ?? [])
          .filter((participant) => participant.metadata?.["agent"] === true)
          .map((participant) => participant.user_id),
      ),
    [participants.data],
  );
}

/**
 * Keeps the newest Message in view on open and the reading position when an
 * older page is prepended; loads that page when the top comes into view.
 */
function useScrollHistory(conversation: ReturnType<typeof useConversation>) {
  const scroller = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const before = useRef<{ height: number; top: number } | null>(null);
  const pageCount = conversation.data?.pages.length ?? 0;
  const {
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
  } = conversation;

  const loadOlder = useCallback(() => {
    const element = scroller.current;
    if (element)
      before.current = { height: element.scrollHeight, top: element.scrollTop };
    void fetchNextPage();
  }, [fetchNextPage]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || pageCount === 0) return;
    const saved = before.current;
    element.scrollTop = saved
      ? element.scrollHeight - saved.height + saved.top
      : element.scrollHeight;
    before.current = null;
  }, [pageCount]);

  useEffect(() => {
    const target = top.current;
    if (!target || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        // After a failure only the Retry button loads again.
        if (
          entry?.isIntersecting &&
          hasNextPage &&
          !isFetchingNextPage &&
          !isFetchNextPageError
        )
          loadOlder();
      },
      { root: scroller.current },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, loadOlder]);

  return { scroller, top, loadOlder };
}

/** The top of the history: older Messages, their failure, or the beginning. */
function OlderMessages({
  conversation,
  loadOlder,
}: {
  conversation: ReturnType<typeof useConversation>;
  loadOlder: () => void;
}) {
  if (conversation.isFetchNextPageError)
    return (
      <span role="alert" className="flex items-center gap-2 text-error">
        {strings.conversation.olderFailed}: {errorMessage(conversation.error)}
        <Button variant="outline" size="sm" onClick={loadOlder}>
          {strings.common.retry}
        </Button>
      </span>
    );
  if (!conversation.hasNextPage) return <>{strings.conversation.beginning}</>;
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={conversation.isFetchingNextPage}
      onClick={loadOlder}
    >
      {conversation.isFetchingNextPage
        ? strings.conversation.loadingOlder
        : strings.conversation.olderAvailable}
    </Button>
  );
}

function History({
  app,
  channelId,
  permissions,
}: {
  app: string;
  channelId: string;
  permissions: Permissions;
}) {
  const conversation = useConversation(app, channelId);
  const agents = useAgentIds(app, channelId);
  const { scroller, top, loadOlder } = useScrollHistory(conversation);
  if (conversation.isPending) return <LoadingRows rows={6} />;
  // Only with nothing loaded: a failed older page keeps the history in view.
  if (conversation.data === undefined)
    return (
      <ErrorState
        error={conversation.error}
        onRetry={() => conversation.refetch()}
      />
    );
  if (conversation.messages.length === 0)
    return (
      <EmptyState icon={ChannelsIcon}>{strings.conversation.empty}</EmptyState>
    );
  const canDelete = permissions.can("messages.delete");
  const canReadUsers = permissions.can("users.read");
  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
      <div
        ref={top}
        className="flex justify-center p-2 text-xs text-muted-foreground"
      >
        <OlderMessages conversation={conversation} loadOlder={loadOlder} />
      </div>
      <ul className="pb-2">
        {conversation.messages.map((item) => (
          <MessageItem
            key={item.key}
            app={app}
            channelId={channelId}
            item={item}
            senderIsAgent={agents.has(item.wire.sender_id)}
            canReadUsers={canReadUsers}
            onDelete={
              canDelete ? () => conversation.deleteMessage(item.key) : undefined
            }
          />
        ))}
      </ul>
    </div>
  );
}

/**
 * A read-only conversation. Hidden entirely without `messages.read`; opening
 * it is a Content read, which the banner says.
 */
export function ConversationView() {
  const channelId = useSearchParam("id");
  return (
    <ApplicationGate action="messages.read">
      {(app, permissions) =>
        channelId === undefined ? (
          <EmptyState icon={ChannelsIcon}>
            {strings.channels.notFound}
          </EmptyState>
        ) : (
          <div className="flex h-[calc(100dvh-8rem)] min-h-[26rem] flex-col">
            <div className="shrink-0">
              <Link
                className="mb-1 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
                href={routes.section("channels", app, channelId)}
              >
                <ArrowLeftIcon className="size-3.5" />
                {strings.channels.backToChannel}
              </Link>
              <PageHeader
                title={strings.conversation.title}
                description={
                  <span className="inline-flex items-center gap-1 font-mono text-xs">
                    {channelId}
                    <CopyIdButton
                      value={channelId}
                      label={strings.channels.id}
                    />
                  </span>
                }
              />
              <Alert variant="info" className="mb-3">
                {strings.conversation.logged}
              </Alert>
            </div>
            <Card className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <History
                app={app}
                channelId={channelId}
                permissions={permissions}
              />
            </Card>
          </div>
        )
      }
    </ApplicationGate>
  );
}
