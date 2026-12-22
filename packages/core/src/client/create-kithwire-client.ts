import { MemoryCacheAdapter } from "../storage/memory-cache-adapter";
import type { CacheStorage } from "../storage/types";
import type { Transport } from "../transport/types";
import { ChatClientImpl } from "./chat-client-impl";
import type { ClientDeps } from "./deps";
import { gatewayRoot } from "./gateway-url";
import type { ChatClientOptions } from "./options";
import type { ChatClient } from "./types";

/** What every `createKithwireClient` takes, on any platform. */
export interface KithwireClientOptions extends ChatClientOptions {
  /**
   * The gateway root, such as `https://chat.example.com`: no path, query or
   * WebSocket scheme. Anything else throws a `TypeError` at once.
   */
  url: string;
  /**
   * Returns a Kithwire session token your backend issued for the signed-in
   * user. Called for each connection, before each reconnect, and once more
   * when the gateway refuses a token. Throw `AuthError` when the user is
   * signed out: the session then ends instead of retrying.
   */
  getToken: () => string | Promise<string>;
  /**
   * Where unanswered message sends are kept until the gateway answers them.
   * Defaults to memory: they survive reconnects, not a restart.
   */
  storage?: CacheStorage;
  /**
   * Clock, timers, ids, `fetch` and `reportError`, which receives what has
   * no caller to reject: a storage call or a subscriber that threw. By
   * default such an error is rethrown outside the call stack, as an uncaught
   * error. Tests replace the others.
   */
  deps?: Partial<ClientDeps>;
}

/** `createKithwireClient` of `@kithwire/chat-core`: the caller brings the transport. */
export interface CoreKithwireClientOptions extends KithwireClientOptions {
  transport: Transport;
}

/**
 * A client for one gateway. It connects when a provider mounts with it, or
 * when `connect(userId)` is called. `@kithwire/chat-react` and
 * `@kithwire/chat-react-native` export the same function with their platform's
 * transport already chosen.
 */
export function createKithwireClient({
  url,
  getToken,
  transport,
  storage,
  deps,
  ...options
}: CoreKithwireClientOptions): ChatClient {
  if (typeof getToken !== "function")
    throw new TypeError(
      "createKithwireClient needs getToken: a function returning the user's Kithwire session token",
    );
  return new ChatClientImpl(
    transport,
    gatewayRoot(url),
    async () => getToken(),
    storage ?? new MemoryCacheAdapter(),
    options,
    deps,
  );
}
