import { useCallback, useEffect, useRef, useState } from "react";
import {
  type Channel,
  type ChannelTracking,
  type ChatClient,
  trackChannel,
} from "@kithwire/chat-core";
import { useKithwireChatContext } from "../providers/KithwireChatProvider";

interface Tracked {
  /** The client this was loaded from, and the user and channel it was for. */
  client: ChatClient;
  scope: string;
  channel: Channel | null;
  loading: boolean;
  error: Error | null;
}

const loading = (client: ChatClient, scope: string): Tracked => ({
  client,
  scope,
  channel: null,
  loading: true,
  error: null,
});

/**
 * The channel with live participants, capabilities, last message and unread
 * count; `error` when it cannot load, and `reload` to try again. A load
 * that failed on the network is tried again when the connection returns.
 * What one user loaded, or one client, is never returned for another.
 */
export function useChannel(channelId: string) {
  const { client, currentUserId } = useKithwireChatContext();
  const scope = JSON.stringify([currentUserId, channelId]);
  const [state, setState] = useState(() => loading(client, scope));
  const tracking = useRef<ChannelTracking | null>(null);

  useEffect(() => {
    setState(loading(client, scope));
    const tracked = trackChannel(client, channelId, currentUserId, {
      onChannel(channel) {
        setState({ client, scope, channel, loading: false, error: null });
      },
      onError(error, refused) {
        // A refusal takes down what was shown; another failure keeps it.
        setState((prev) => ({
          ...prev,
          channel: refused ? null : prev.channel,
          error,
          loading: false,
        }));
      },
      onReset() {
        setState(loading(client, scope));
      },
    });
    tracking.current = tracked;
    return () => {
      tracking.current = null;
      tracked();
    };
  }, [client, channelId, currentUserId, scope]);
  const reload = useCallback(() => tracking.current?.reload(), []);

  const {
    channel,
    loading: isLoading,
    error,
  } = state.client === client && state.scope === scope
    ? state
    : loading(client, scope);
  return { channel, loading: isLoading, error, reload };
}
