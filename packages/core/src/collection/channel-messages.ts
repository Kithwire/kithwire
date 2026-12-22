import { AuthError } from "../client/auth-error";
import type { IdentityReset } from "../client/chat-events";
import type { ChatClient } from "../client/types";
import type { ConnectionState } from "../transport/types";
import type { Unsubscribe } from "../types/common";
import type {
  Message,
  PendingMessage,
  SendMessageParams,
} from "../types/message";
import { createChannelSends } from "./channel-sends";
import {
  type ChannelMessagesSnapshot,
  type ChannelMessagesStatus,
  type ChannelState,
  createChannelState,
  holdChannelState,
} from "./channel-state";
import type { Clock } from "./clock";
import { createIdentityWatch } from "./identity-watch";
import { createLatestPageLoader, type LatestPageLoader } from "./latest-page";
import { createLiveMutationLog } from "./live-mutation-log";
import { bindMessageEvents } from "./message-events";
import { createOlderPageLoader } from "./older-pages";
import {
  createReconnectTracker,
  type ReconnectTracker,
} from "./reconnect-tracker";
import { bindStreamEvents } from "./stream-events";
import { shouldClearStreams } from "./stream-snapshot";

export type {
  ChannelMessagesSnapshot,
  ChannelMessagesStatus,
} from "./channel-state";
export { MESSAGE_PAGE_SIZE } from "./latest-page";

/** One channel's message list, live while subscribed. Framework-free; the SDK hooks wrap it. */
export interface ChannelMessages {
  subscribe(listener: () => void): Unsubscribe;
  getSnapshot(): ChannelMessagesSnapshot;
  send(params: SendMessageParams): PendingMessage;
  /**
   * Send a `failed` message again under the same `clientMsgId`; undefined
   * when there is no such failed message.
   */
  resend(clientMsgId: string): PendingMessage | undefined;
  /** Fetch the page before the oldest message; failures land in `error`, never reject. */
  loadMore(): Promise<void>;
  /** Fetch the latest page again, e.g. to retry after `status: "error"`. */
  reload(): void;
  dispose(): void;
}

function followConnection(
  client: ChatClient,
  state: ChannelState,
  latest: LatestPageLoader,
  reconnects: ReconnectTracker,
): Unsubscribe {
  return client.onConnectionStateChange((connection: ConnectionState) => {
    latest.connectionChanged(connection === "connected");
    if (shouldClearStreams(connection))
      state.dispatch({ type: "clear_streams" });
    if (reconnects.next(connection)) latest.refresh();
  });
}

/** What one signed-in identity loads and sends in the channel. */
function openIdentity(
  client: ChatClient,
  channelId: string,
  shared: ChannelState,
) {
  const state = holdChannelState(shared);
  const log = createLiveMutationLog();
  return {
    state,
    log,
    latest: createLatestPageLoader(client, channelId, log, state),
    sends: createChannelSends(client, channelId, log, state),
    loadMore: createOlderPageLoader(client, channelId, state),
  };
}

export function createChannelMessages(
  client: ChatClient,
  channelId: string,
  clock: Clock,
): ChannelMessages {
  const state = createChannelState(channelId, activate);
  let identity = openIdentity(client, channelId, state);
  /** True while someone is subscribed: only then is anything followed or loaded. */
  let active = false;
  let stopFollowing: Unsubscribe | undefined;
  const identities = createIdentityWatch(client, (reason) => {
    startOver(reason);
    // A refused session has nothing to load until someone signs in again.
    if (active) start(reason !== "unauthorized");
  });

  /** Applies live events and connection changes for the current identity. */
  function follow(): Unsubscribe {
    const { log, latest, state: held } = identity;
    const subscriptions = [
      bindMessageEvents(client, channelId, log, held.dispatch),
      bindStreamEvents(client, channelId, clock, held.dispatch),
      followConnection(client, held, latest, createReconnectTracker()),
      client.onMessagesRefreshed?.((refresh) => {
        if (refresh.channelId === channelId) latest.adoptRecovery(refresh);
      }),
    ];
    return () => {
      for (const unsubscribe of subscriptions) unsubscribe?.();
    };
  }

  /**
   * The identity ended: its messages, its unsent sends and whatever still
   * answers its requests are dropped, so the next one starts from nothing.
   */
  function startOver(reason: IdentityReset) {
    identity.state.release();
    identity = openIdentity(client, channelId, state);
    state.reset(
      reason === "unauthorized"
        ? { status: "error", error: new AuthError() }
        : undefined,
    );
  }

  function start(load: boolean) {
    stopFollowing?.();
    stopFollowing = follow();
    if (load) identity.latest.load();
  }

  function activate(): Unsubscribe {
    active = true;
    // First reports an identity that ended while nobody was subscribed.
    const stopWatching = identities.watch();
    if (!stopFollowing) start(true);
    return () => {
      active = false;
      stopFollowing?.();
      stopFollowing = undefined;
      stopWatching();
    };
  }

  /** Whatever is read or asked is the current identity's, subscribed or not. */
  const current = () => {
    identities.reconcile();
    return identity;
  };

  return {
    subscribe: state.subscribe,
    getSnapshot: () => {
      identities.reconcile();
      return state.get();
    },
    send: (params) => current().sends.send(params),
    resend: (clientMsgId) => current().sends.resend(clientMsgId),
    loadMore: () => current().loadMore(),
    reload: () => current().latest.reload(),
    dispose: state.close,
  };
}

/** What the SDKs' `useMessages` hooks return: a snapshot plus the controller's commands. */
export interface ChannelMessagesView {
  messages: Message[];
  /** `status === "loading"`; kept for hooks written before `status`. */
  loading: boolean;
  status: ChannelMessagesStatus;
  error: Error | null;
  hasMore: boolean;
  loadingMore: boolean;
  sendMessage: ChannelMessages["send"];
  resend: ChannelMessages["resend"];
  loadMore: ChannelMessages["loadMore"];
  reload: ChannelMessages["reload"];
}

export function viewChannelMessages(
  channel: ChannelMessages,
  snapshot: ChannelMessagesSnapshot,
): ChannelMessagesView {
  const { messages, status, error, hasMore, loadingMore } = snapshot;
  return {
    messages,
    loading: status === "loading",
    status,
    error,
    hasMore,
    loadingMore,
    sendMessage: channel.send,
    resend: channel.resend,
    loadMore: channel.loadMore,
    reload: channel.reload,
  };
}
