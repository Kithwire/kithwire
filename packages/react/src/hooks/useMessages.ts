import { useMemo, useSyncExternalStore } from "react";
import {
  type ChannelMessagesView,
  createChannelMessages,
  systemClock,
  viewChannelMessages,
} from "@kithwire/chat-core";
import { useKithwireChatContext } from "../providers/KithwireChatProvider";

/** One channel's messages, live while mounted (`createChannelMessages` in @kithwire/chat-core). */
export function useMessages(channelId: string): ChannelMessagesView {
  const { client, currentUserId } = useKithwireChatContext();
  // One controller per user: what one loaded is never rendered for the next.
  const channel = useMemo(
    () => createChannelMessages(client, channelId, systemClock),
    [client, channelId, currentUserId],
  );
  const snapshot = useSyncExternalStore(
    channel.subscribe,
    channel.getSnapshot,
    channel.getSnapshot,
  );
  return useMemo(
    () => viewChannelMessages(channel, snapshot),
    [channel, snapshot],
  );
}
