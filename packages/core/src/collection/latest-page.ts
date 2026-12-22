import type { ChatClient } from "../client/types";
import type { MessagesRefresh } from "../types/message";
import { type ChannelState, toError } from "./channel-state";
import type { LiveMutationLog } from "./live-mutation-log";
import { pageRefresh } from "./page-refresh";

/** Messages per history request. */
export const MESSAGE_PAGE_SIZE = 50;

/**
 * Loads the latest page. A response applies only when no newer page (a later
 * request or a client recovery refresh) was adopted first; a reconnect
 * refresh also dies with its connection. Changes recorded after a request
 * started are overlaid on its page.
 */
export function createLatestPageLoader(
  client: ChatClient,
  channelId: string,
  log: LiveMutationLog,
  state: ChannelState,
) {
  let issued = 0;
  let adopted = 0;
  let connection = 0;
  // Live changes after the socket (re)connected outrank a client recovery refresh.
  let connectedAt = log.version;

  function adopt(sequence: number, refresh: MessagesRefresh, since: number) {
    adopted = sequence;
    state.dispatch({ type: "refresh", refresh: log.overlay(refresh, since) });
    state.update({ status: "ready", error: null, hasMore: refresh.hasMore });
  }

  function reject(cause: unknown) {
    const ready = state.get().status === "ready";
    state.update({ error: toError(cause), status: ready ? "ready" : "error" });
  }

  function request(diesWithConnection: boolean) {
    const sequence = ++issued;
    const since = log.version;
    const requestConnection = connection;
    const current = () =>
      sequence > adopted &&
      (!diesWithConnection || requestConnection === connection);
    client.getMessages(channelId, { limit: MESSAGE_PAGE_SIZE }).then(
      ({ messages, hasMore }) => {
        if (!current()) return;
        const protectedIds = log.changedSince(since);
        adopt(
          sequence,
          pageRefresh(channelId, messages, hasMore, protectedIds),
          since,
        );
      },
      (cause: unknown) => {
        if (current()) reject(cause);
      },
    );
  }

  return {
    /** The first page, or a retry: REST works without the socket, so connection changes do not cancel it. */
    load: () => request(false),
    reload() {
      if (state.get().status === "error") state.update({ status: "loading" });
      request(false);
    },
    /** After a reconnect, for changes made while offline. */
    refresh: () => request(true),
    connectionChanged(connected: boolean) {
      connection += 1;
      if (connected) connectedAt = log.version;
    },
    /** A recovery refresh the client fetched itself (`onMessagesRefreshed`). */
    adoptRecovery(refresh: MessagesRefresh) {
      adopt(++issued, refresh, connectedAt);
    },
  };
}

export type LatestPageLoader = ReturnType<typeof createLatestPageLoader>;
