import type { Message } from "../types/message";
import type { StreamUpdate } from "../types/stream";
import { messageReducer, type MessageAction } from "./message-reducer";
import { orderMessages, withoutTombstones } from "./message-order";
import { pageRefresh } from "./page-refresh";

/**
 * The reducer vocabulary of `packages/core/conformance/fixtures.json`
 * (version 1), which the Swift and Kotlin ports replay. It predates the
 * reducer's `refresh` action and its `at` clock input; both are mapped here so
 * the vectors stay byte-identical (`pnpm conformance:check`).
 */
export type VectorAction =
  | Exclude<MessageAction, { type: "stream" } | { type: "refresh" }>
  | { type: "stream"; update: StreamUpdate }
  | { type: "set"; messages: Message[] }
  | { type: "reconcile"; messages: Message[] };

/** Vectors carry no time; their expected outputs omit both timestamps. */
const VECTOR_TIME = "1970-01-01T00:00:00.000Z";

/** `reconcile`: a fetched page with older history behind it, like a recovery refresh. */
function reconcilePage(state: Message[], page: Message[]): Message[] {
  const channelId = page[0]?.channelId;
  if (channelId === undefined) return state;
  return messageReducer(state, {
    type: "refresh",
    refresh: pageRefresh(channelId, page, true, []),
  });
}

export function applyVectorAction(
  state: Message[],
  action: VectorAction,
): Message[] {
  switch (action.type) {
    case "set":
      return orderMessages(withoutTombstones(action.messages));
    case "reconcile":
      return reconcilePage(state, action.messages);
    case "stream":
      return messageReducer(state, { ...action, at: VECTOR_TIME });
    default:
      return messageReducer(state, action);
  }
}
