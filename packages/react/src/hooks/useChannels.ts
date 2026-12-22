import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ChannelListController,
  type ChannelListControllerOptions,
  type ChannelListSnapshot,
  type ChannelSummary,
  type ChatClient,
  createChannelListController,
} from "@kithwire/chat-core";
import { useKithwireChatContext } from "../providers/KithwireChatProvider";

export interface UseChannelsResult {
  readonly channels: ReadonlyArray<ChannelSummary>;
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly hasMore: boolean;
  readonly error: Error | null;
  readonly refresh: () => Promise<void>;
  readonly loadMore: () => Promise<void>;
  readonly retry: () => Promise<void>;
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
 * Live end-user channel list backed by `createChannelListController` in
 * `@kithwire/chat-core`. Paginates with `loadMore`, reconciles live WebSocket
 * deltas and reconnects, and never renders a previous identity's channels.
 */
export function useChannels(
  options: ChannelListControllerOptions = {},
): UseChannelsResult {
  const { client, currentUserId } = useKithwireChatContext();
  const { status, type, limit, refreshDebounceMs } = options;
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
    const unsub = controller.subscribe(() => {
      setState({ client, scope, snapshot: controller.getSnapshot() });
    });
    return () => {
      unsub();
      controllerRef.current = null;
      controller.destroy();
    };
  }, [client, scope, status, type, limit, refreshDebounceMs]);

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
