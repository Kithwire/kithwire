import { useEffect, useState } from "react";
import type {
  ChatClient,
  ChatClientOptions,
  ConnectionState,
} from "@kithwire/chat-core";
import { toError } from "../to-error";

/**
 * Apply client options when their values change. Keyed on the values, not the
 * objects, so an inline `timeouts={{ ... }}` does not reconfigure each render.
 */
function useClientOptions(
  client: ChatClient,
  { timeouts, cache }: ChatClientOptions,
) {
  const key = JSON.stringify({ timeouts, cache });
  useEffect(() => {
    const options: ChatClientOptions = JSON.parse(key);
    if (options.timeouts || options.cache) client.configure?.(options);
  }, [client, key]);
}

/**
 * Connect `client` as `userId` for as long as the caller is mounted and track
 * its state. A failed `connect` is reported as `connectionError`.
 */
export function useClientConnection(
  client: ChatClient,
  userId: string,
  options: ChatClientOptions,
) {
  const [connectionState, setConnectionState] = useState<ConnectionState>(
    client.connectionState,
  );
  const [connectionError, setConnectionError] = useState<Error | null>(null);
  useClientOptions(client, options);

  useEffect(() => {
    let current = true;
    setConnectionState(client.connectionState);
    setConnectionError(null);
    const unsubscribe = client.onConnectionStateChange((state) => {
      setConnectionState(state);
      if (state === "connected") setConnectionError(null);
    });
    client.connect(userId).catch((cause: unknown) => {
      if (current) setConnectionError(toError(cause));
    });
    return () => {
      current = false;
      unsubscribe();
      void client.disconnect();
    };
  }, [client, userId]);

  return { connectionState, connectionError };
}
