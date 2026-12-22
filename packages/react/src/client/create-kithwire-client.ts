import {
  type ChatClient,
  createKithwireClient as createCoreClient,
  type KithwireClientOptions,
  WebSocketTransport,
} from "@kithwire/chat-core";

/**
 * A client for one gateway, over the browser's WebSocket. Create it once,
 * outside your components, and hand it to `KithwireChatProvider`, which
 * connects it as the signed-in user.
 *
 * `storage` defaults to memory: unanswered sends survive reconnects, not a
 * reload. Pass `new LocalStorageCacheAdapter()` to send them again after one.
 * Safe to call during server rendering: no socket opens before `connect`.
 */
export function createKithwireClient(
  options: KithwireClientOptions,
): ChatClient {
  return createCoreClient({ ...options, transport: new WebSocketTransport() });
}
