import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ChatClient,
  createUnreadSummaryController,
  type UnreadSummaryController,
  type UnreadSummaryControllerOptions,
  type UnreadSummarySnapshot,
} from "@kithwire/chat-core";
import { useKithwireChatContext } from "../providers/ChatProvider";

export interface UseTotalUnreadCountResult {
  unreadChannels: number;
  unreadMessages: number;
  capped: boolean;
  loading: boolean;
  error: Error | null;
  refresh: () => Promise<void>;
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
 * Live total unread badge counts across the signed-in user's channels, backed
 * by `createUnreadSummaryController`. Stays fresh across incoming messages,
 * read updates, reconnects, and identity resets.
 */
export function useTotalUnreadCount(
  options?: UnreadSummaryControllerOptions,
): UseTotalUnreadCountResult {
  const { client, currentUserId } = useKithwireChatContext();
  const status = options?.status;
  const type = options?.type;
  const refreshDebounceMs = options?.refreshDebounceMs;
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
  }, [client, currentUserId, status, type, refreshDebounceMs, scope]);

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
