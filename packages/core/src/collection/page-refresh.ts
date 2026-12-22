import type { Message, MessagesRefresh } from "../types/message";

/** A fetched page as a refresh: no mutations were recorded alongside it. */
export function pageRefresh(
  channelId: string,
  messages: Message[],
  hasMore: boolean,
  protectedIds: number[],
): MessagesRefresh {
  return {
    channelId,
    messages,
    hasMore,
    protectedIds,
    deletedIds: [],
    updates: [],
    cardActions: [],
  };
}
