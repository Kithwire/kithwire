"use client";

import {
  type InfiniteData,
  useInfiniteQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useMemo } from "react";
import { useAdminClient } from "@/api/context";
import type { MessagePage } from "@/api/types";
import { useToast } from "@/components/ui/toast";
import { keys } from "@/lib/query-keys";
import { strings } from "@/strings";
import { markDeleted, mergePages, olderCursor } from "./history";

const PAGE_SIZE = 50;

/**
 * A Channel's history, newest page first. Every page is a Content read, which
 * the gateway records (once per Operator and Channel within ten minutes). The
 * cache is dropped on unmount and never refetched in place: a failed older
 * page is retried alone, never by reloading the history from the newest page.
 */
export function useConversation(app: string, channelId: string) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const queryKey = keys.messages(app, channelId);
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) =>
      client.messages(
        app,
        channelId,
        { before: pageParam, limit: PAGE_SIZE },
        { signal },
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: olderCursor,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    refetchOnReconnect: false,
  });
  const pages = query.data?.pages;
  const messages = useMemo(() => mergePages(pages ?? []), [pages]);

  const deleteMessage = async (messageId: string) => {
    await client.deleteMessage(app, channelId, messageId);
    toast(strings.conversation.deletedToast, "success");
    queryClient.setQueryData<InfiniteData<MessagePage, string | undefined>>(
      queryKey,
      (data) => data && { ...data, pages: markDeleted(data.pages, messageId) },
    );
  };

  return { ...query, messages, deleteMessage };
}
