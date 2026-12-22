import type { ChatClient } from "../client/types";
import { type ChannelState, toError } from "./channel-state";
import { MESSAGE_PAGE_SIZE } from "./latest-page";
import { oldestConfirmedId } from "./message-order";

/** Pages backwards from the oldest confirmed message, one request at a time. */
export function createOlderPageLoader(
  client: ChatClient,
  channelId: string,
  state: ChannelState,
) {
  let inFlight: Promise<void> | null = null;

  function fetchBefore(before: number): Promise<void> {
    state.update({ loadingMore: true });
    return client
      .getMessages(channelId, { before, limit: MESSAGE_PAGE_SIZE })
      .then(
        ({ messages, hasMore }) => {
          state.dispatch({ type: "prepend", messages });
          state.update({ hasMore, error: null });
        },
        (cause: unknown) => state.update({ error: toError(cause) }),
      )
      .finally(() => {
        inFlight = null;
        state.update({ loadingMore: false });
      });
  }

  /** Resolves once the page is applied or its failure recorded in `error`; never rejects. */
  return function loadMore(): Promise<void> {
    if (inFlight) return inFlight;
    const { status, hasMore, messages } = state.get();
    const before = oldestConfirmedId(messages);
    if (status !== "ready" || !hasMore || before === undefined)
      return Promise.resolve();
    inFlight = fetchBefore(before);
    return inFlight;
  };
}
