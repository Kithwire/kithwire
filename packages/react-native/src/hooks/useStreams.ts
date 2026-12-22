import { useMemo, useSyncExternalStore } from "react";
import {
  createChannelStreams,
  type Message,
  systemClock,
} from "@kithwire/chat-core";
import { useKithwireChatContext } from "../providers/ChatProvider";

export { selectActiveStreams } from "@kithwire/chat-core";

/**
 * Live Stream placeholders of a channel. Streams are ephemeral
 * (): a placeholder goes when the final Message with the same
 * `clientMsgId` arrives or the Stream ends or expires without one. Late
 * joiners never see a Stream, only the final Message.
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
