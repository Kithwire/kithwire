import type { ChatClient } from "../client/types";
import type { Unsubscribe } from "../types/common";
import type { Message } from "../types/message";
import { createActiveStore } from "./active-store";
import type { Clock } from "./clock";
import { messageReducer, type MessageAction } from "./message-reducer";
import { confirms } from "./message-order";
import { bindStreamEvents } from "./stream-events";
import { shouldClearStreams } from "./stream-snapshot";

/** The live Stream placeholders of one channel, without its history. */
export interface ChannelStreams {
  subscribe(listener: () => void): Unsubscribe;
  getSnapshot(): Message[];
  dispose(): void;
}

function streamKey(stream: { senderId: string; streamId: string }): string {
  return `${stream.senderId}\u0000${stream.streamId}`;
}

/**
 * Streams are ephemeral (): a placeholder exists only while its
 * sender streams over this connection, so the view starts empty whenever it
 * becomes observed.
 */
export function createChannelStreams(
  client: ChatClient,
  channelId: string,
  clock: Clock,
): ChannelStreams {
  const store = createActiveStore<Message[]>([], () => {
    store.set([]);
    // The history this view omits: a snapshot arriving after its final
    // Message must not open the Stream again.
    const finished = new Set<string>();
    const dispatch = (action: MessageAction) => {
      if (action.type === "stream" && finished.has(streamKey(action.update)))
        return;
      store.set(messageReducer(store.get(), action));
    };
    const subscriptions = [
      bindStreamEvents(client, channelId, clock, dispatch),
      client.onMessage((message) => {
        if (message.channelId !== channelId) return;
        finished.add(
          streamKey({
            senderId: message.senderId,
            streamId: message.clientMsgId,
          }),
        );
        const open = store.get().filter((stream) => !confirms(message, stream));
        if (open.length !== store.get().length) store.set(open);
      }),
      client.onConnectionStateChange((state) => {
        if (shouldClearStreams(state)) dispatch({ type: "clear_streams" });
      }),
      // Neither the placeholders nor the record of finished Streams belongs
      // to the next identity.
      client.onIdentityReset?.(() => {
        finished.clear();
        store.set([]);
      }),
    ];
    return () => {
      for (const unsubscribe of subscriptions) unsubscribe?.();
      // Unobserved, it would miss the end of a Stream or of the identity.
      if (store.get().length > 0) store.set([]);
    };
  });
  return {
    subscribe: store.subscribe,
    getSnapshot: store.get,
    dispose: store.close,
  };
}
