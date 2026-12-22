import { useCallback, useSyncExternalStore } from "react";
import type { ChatClient } from "@kithwire/chat-core";

const NOT_SUBSCRIBED = () => {};

const clientNumbers = new WeakMap<ChatClient, number>();
let clientsSeen = 0;

/** Tells client instances apart: two fresh ones both start at epoch 0. */
function numberOf(client: ChatClient): number {
  const known = clientNumbers.get(client);
  if (known !== undefined) return known;
  clientsSeen += 1;
  clientNumbers.set(client, clientsSeen);
  return clientsSeen;
}

/**
 * Names the identity `client` is signed in as. It changes when the provider
 * is given another user or another client, and when the client ends an
 * identity itself (another identity connected, the gateway refused the
 * session for good, or someone signed in after that), so state keyed by it
 * is never shown to anyone but the identity it was loaded for.
 */
export function useIdentityKey(client: ChatClient, userId: string): string {
  const subscribe = useCallback(
    (notify: () => void) => client.onIdentityReset?.(notify) ?? NOT_SUBSCRIBED,
    [client],
  );
  const epoch = useCallback(() => client.identityEpoch ?? 0, [client]);
  return JSON.stringify([
    numberOf(client),
    userId,
    useSyncExternalStore(subscribe, epoch, epoch),
  ]);
}
