import type { ChatClient } from "../client/types";
import type {
  Message,
  PendingMessage,
  SendMessageParams,
} from "../types/message";
import type { ChannelState } from "./channel-state";
import type { LiveMutationLog } from "./live-mutation-log";

/** Optimistic sends of one channel and their acknowledgements. */
export function createChannelSends(
  client: ChatClient,
  channelId: string,
  log: LiveMutationLog,
  state: ChannelState,
) {
  function track(clientMsgId: string, sent: Promise<Message>) {
    sent.then(
      ({ id, createdAt }) => {
        log.recordArrival(id);
        state.dispatch({ type: "ack", clientMsgId, id, createdAt });
      },
      () => state.dispatch({ type: "fail", clientMsgId }),
    );
  }

  function send(params: SendMessageParams): PendingMessage {
    const pending = client.sendMessage(channelId, params);
    state.dispatch({ type: "add_pending", message: pending.localMessage });
    track(pending.localMessage.clientMsgId, pending.promise);
    return pending;
  }

  /** Send a `failed` message again under the same `clientMsgId`. */
  function resend(clientMsgId: string): PendingMessage | undefined {
    const failed = state
      .get()
      .messages.find(
        (message) =>
          message.clientMsgId === clientMsgId &&
          message.sendingStatus === "failed",
      );
    // Only local sends fail, and those are never `system`.
    if (!failed || failed.type === "system") return undefined;
    state.dispatch({ type: "retry", clientMsgId });
    const { content, type, metadata, customType, parentId } = failed;
    const params = { content, type, metadata, customType, parentId };
    const pending = client.sendMessage(channelId, { ...params, clientMsgId });
    track(clientMsgId, pending.promise);
    return pending;
  }

  return { send, resend };
}
