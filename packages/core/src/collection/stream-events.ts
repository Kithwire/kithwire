import type { ChatClient } from "../client/types";
import type { Unsubscribe } from "../types/common";
import type { Clock } from "./clock";
import type { MessageAction } from "./message-reducer";

/** Feed one channel's Stream events into a reducer, stamping snapshots with `clock`. */
export function bindStreamEvents(
  client: ChatClient,
  channelId: string,
  clock: Clock,
  dispatch: (action: MessageAction) => void,
): Unsubscribe {
  const subscriptions = [
    client.onStreamUpdated((update) => {
      if (update.channelId === channelId)
        dispatch({ type: "stream", update, at: clock() });
    }),
    client.onStreamEnded(({ channelId: id, streamId, senderId }) => {
      if (id === channelId)
        dispatch({ type: "stream_ended", channelId: id, streamId, senderId });
    }),
    client.onStreamExpired?.(({ channelId: id, streamId, senderId }) => {
      if (id === channelId)
        dispatch({ type: "stream_ended", channelId: id, streamId, senderId });
    }),
  ];
  return () => {
    for (const unsubscribe of subscriptions) unsubscribe?.();
  };
}
