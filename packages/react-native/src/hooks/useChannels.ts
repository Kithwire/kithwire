import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ChannelListController,
  type ChannelListControllerOptions,
  type ChannelListSnapshot,
  type ChannelSummary,
  type ChatClient,
  createChannelListController,
} from "@kithwire/chat-core";
import { useKithwireChatContext } from "../providers/ChatProvider";

export interface UseChannelsResult {
  channels: ReadonlyArray<ChannelSummary>;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error: Error | null;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
  retry: () => Promise<void>;
}

const INITIAL_SNAPSHOT: ChannelListSnapshot = {
  channels: [],
  loading: true,
  loadingMore: false,
  hasMore: false,
  error: null,
};

interface ScopedState {
  client: ChatClient;
  scope: string;
  snapshot: ChannelListSnapshot;
}

/**
 * Live paginated channel list for the signed-in user, backed by
 * `createChannelListController`. Reorders and updates unread counts on live
 * WebSocket events, reconciles after reconnect, and clears state on identity
 * switch or revocation without flashing a prior user's channels.
 */
export function useChannels(
  options?: ChannelListControllerOptions,
): UseChannelsResult {
  const { client, currentUserId } = useKithwireChatContext();
  const status = options?.status;
  const type = options?.type;
  const limit = options?.limit;
  const refreshDebounceMs = options?.refreshDebounceMs;
  const scope = JSON.stringify([
    currentUserId,
    status ?? null,
    type ?? null,
    limit ?? null,
    refreshDebounceMs ?? null,
  ]);

  const [state, setState] = useState<ScopedState>(() => ({
    client,
    scope,
    snapshot: INITIAL_SNAPSHOT,
  }));
  const controllerRef = useRef<ChannelListController | null>(null);

  useEffect(() => {
    const controller = createChannelListController(client, {
      status,
      type,
      limit,
      refreshDebounceMs,
    });
    controllerRef.current = controller;
    setState({ client, scope, snapshot: controller.getSnapshot() });
    const unsubscribe = controller.subscribe(() => {
      setState({ client, scope, snapshot: controller.getSnapshot() });
    });
    return () => {
      unsubscribe();
      controller.destroy();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [client, currentUserId, status, type, limit, refreshDebounceMs, scope]);

  const refresh = useCallback(
    () => controllerRef.current?.refresh() ?? Promise.resolve(),
    [],
  );
  const loadMore = useCallback(
    () => controllerRef.current?.loadMore() ?? Promise.resolve(),
    [],
  );
  const retry = useCallback(
    () => controllerRef.current?.retry() ?? Promise.resolve(),
    [],
  );

  const snapshot =
    state.client === client && state.scope === scope
      ? state.snapshot
      : INITIAL_SNAPSHOT;

  return {
    channels: snapshot.channels,
    loading: snapshot.loading,
    loadingMore: snapshot.loadingMore,
    hasMore: snapshot.hasMore,
    error: snapshot.error,
    refresh,
    loadMore,
    retry,
  };
}
