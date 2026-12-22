import {
  type ChatClient,
  createKithwireClient as createCoreClient,
  type KithwireClientOptions,
  WebSocketTransport,
} from "@kithwire/chat-core";

/**
 * A client for one gateway, over React Native's WebSocket. Create it once,
 * outside your components, and hand it to `KithwireChatProvider`, which
 * connects it as the signed-in user.
 *
 * `storage` defaults to memory: unanswered sends survive reconnects, not an
 * app restart. Pass `new MMKVCacheAdapter(mmkv)` to send them again after one.
 */
export function createKithwireClient(
  options: KithwireClientOptions,
): ChatClient {
  return createCoreClient({ ...options, transport: new WebSocketTransport() });
}
