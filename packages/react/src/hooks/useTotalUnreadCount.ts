import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ChatClient,
  type UnreadSummaryController,
  type UnreadSummaryControllerOptions,
  type UnreadSummarySnapshot,
  createUnreadSummaryController,
} from "@kithwire/chat-core";
import { useKithwireChatContext } from "../providers/KithwireChatProvider";

export interface UseTotalUnreadCountResult {
  readonly unreadChannels: number;
  readonly unreadMessages: number;
  readonly capped: boolean;
  readonly loading: boolean;
  readonly error: Error | null;
  readonly refresh: () => Promise<void>;
}

const INITIAL_SNAPSHOT: UnreadSummarySnapshot = {
  unreadChannels: 0,
  unreadMessages: 0,
  capped: false,
  loading: true,
  error: null,
};

interface ScopedState {
  client: ChatClient;
  scope: string;
  snapshot: UnreadSummarySnapshot;
}

/**
 * Live aggregate unread summary backed by `createUnreadSummaryController` in
 * `@kithwire/chat-core`. Stays current across incoming messages, read updates,
 * reconnects, and identity resets.
 */
export function useTotalUnreadCount(
  options: UnreadSummaryControllerOptions = {},
): UseTotalUnreadCountResult {
  const { client, currentUserId } = useKithwireChatContext();
  const { status, type, refreshDebounceMs } = options;
  const scope = JSON.stringify([
    currentUserId,
    status ?? null,
    type ?? null,
    refreshDebounceMs ?? null,
  ]);
  const [state, setState] = useState<ScopedState>(() => ({
    client,
    scope,
    snapshot: INITIAL_SNAPSHOT,
  }));
  const controllerRef = useRef<UnreadSummaryController | null>(null);

  useEffect(() => {
    const controller = createUnreadSummaryController(client, {
      status,
      type,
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
  }, [client, scope, status, type, refreshDebounceMs]);

  const refresh = useCallback(
    () => controllerRef.current?.refresh() ?? Promise.resolve(),
    [],
  );

  const snapshot =
    state.client === client && state.scope === scope
      ? state.snapshot
      : INITIAL_SNAPSHOT;

  return {
    unreadChannels: snapshot.unreadChannels,
    unreadMessages: snapshot.unreadMessages,
    capped: snapshot.capped,
    loading: snapshot.loading,
    error: snapshot.error,
    refresh,
  };
}
