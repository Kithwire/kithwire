import type { ChatClient } from "../client/types";
import type { Unsubscribe } from "../types/common";
import type { LiveMutationLog } from "./live-mutation-log";
import type { MessageAction } from "./message-reducer";

/** Feed one channel's message events into a reducer, recording each in the live log. */
export function bindMessageEvents(
  client: ChatClient,
  channelId: string,
  log: LiveMutationLog,
  dispatch: (action: MessageAction) => void,
): Unsubscribe {
  const subscriptions = [
    client.onMessage((message) => {
      if (message.channelId !== channelId) return;
      log.recordArrival(message.id);
      dispatch({ type: "new", message });
    }),
    client.onMessageUpdated((edit) => {
      if (edit.channelId !== channelId) return;
      log.recordUpdate(edit);
      const { id, content, metadata, updatedAt } = edit;
      dispatch({ type: "updated", id, content, metadata, updatedAt });
    }),
    client.onMessageDeleted((id, messageId) => {
      if (id !== channelId) return;
      log.recordDelete(messageId);
      dispatch({ type: "deleted", id: messageId });
    }),
    client.onCardActioned((event) => {
      if (event.channelId !== channelId) return;
      log.recordCardAction(event);
      dispatch({ type: "card_actioned", event });
    }),
  ];
  return () => {
    for (const unsubscribe of subscriptions) unsubscribe();
  };
}
