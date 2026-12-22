import { useMemo, useSyncExternalStore } from "react";
import {
  createChannelStreams,
  type Message,
  systemClock,
} from "@kithwire/chat-core";
import { useKithwireChatContext } from "../providers/KithwireChatProvider";

/**
 * Live Stream placeholders of a channel (`id === 0`, `metadata.stream`).
 * Streams are ephemeral: a late joiner sees only the final Message.
 */
export function useStreams(channelId: string): Message[] {
  const { client, currentUserId } = useKithwireChatContext();
  // One controller per user: a Stream one saw is never rendered for the next.
  const streams = useMemo(
    () => createChannelStreams(client, channelId, systemClock),
    [client, channelId, currentUserId],
  );
  return useSyncExternalStore(
    streams.subscribe,
    streams.getSnapshot,
    streams.getSnapshot,
  );
}
