import type { CardActionEvent } from "../types/card";
import type { Message, MessagesRefresh, SendingStatus } from "../types/message";
import type { StreamUpdate } from "../types/stream";
import {
  acknowledgeSend,
  addPendingSend,
  setSendingStatus,
} from "./send-transitions";
import {
  applyEdit,
  applyRefresh,
  type MessageEdit,
  prependHistory,
  receiveMessage,
  recordCardAction,
  removeMessage,
} from "./server-transitions";
import {
  applyStreamUpdate,
  clearStreams,
  endStream,
  type StreamKey,
} from "./stream-transitions";

/** Every change to one channel's message list. Time enters only through `at`. */
export type MessageAction =
  | { type: "add_pending"; message: Message }
  | { type: "ack"; clientMsgId: string; id: number; createdAt: string }
  | { type: "fail"; clientMsgId: string }
  | { type: "retry"; clientMsgId: string }
  | { type: "new"; message: Message }
  | ({ type: "updated" } & MessageEdit)
  | { type: "deleted"; id: number }
  | { type: "prepend"; messages: Message[] }
  | { type: "refresh"; refresh: MessagesRefresh }
  | { type: "stream"; update: StreamUpdate; at: string }
  | ({ type: "stream_ended" } & StreamKey)
  | { type: "clear_streams" }
  | { type: "card_actioned"; event: CardActionEvent };

const SENDING_STATUS_BY_ACTION: Record<"fail" | "retry", SendingStatus> = {
  fail: "failed",
  retry: "pending",
};

export function messageReducer(
  state: Message[],
  action: MessageAction,
): Message[] {
  switch (action.type) {
    case "add_pending":
      return addPendingSend(state, action.message);
    case "ack":
      return acknowledgeSend(
        state,
        action.clientMsgId,
        action.id,
        action.createdAt,
      );
    case "fail":
    case "retry":
      return setSendingStatus(
        state,
        action.clientMsgId,
        SENDING_STATUS_BY_ACTION[action.type],
      );
    case "new":
      return receiveMessage(state, action.message);
    case "updated":
      return applyEdit(state, action);
    case "deleted":
      return removeMessage(state, action.id);
    case "prepend":
      return prependHistory(state, action.messages);
    case "refresh":
      return applyRefresh(state, action.refresh);
    case "stream":
      return applyStreamUpdate(state, action.update, action.at);
    case "stream_ended":
      return endStream(state, action);
    case "clear_streams":
      return clearStreams(state);
    case "card_actioned":
      return recordCardAction(state, action.event);
  }
}
