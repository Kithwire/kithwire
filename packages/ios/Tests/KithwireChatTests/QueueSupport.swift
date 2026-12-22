import Foundation

@testable import KithwireChat

/// The scope of `userId` on the tests' gateway, without an Application.
func testScope(_ userId: String, gateway: String = "https://example.invalid", app: String? = nil)
  -> String
{
  KithwireKeys.storageScope(gatewayURL: gateway, applicationId: app, userId: userId)
}

/// The frames of every queued send in `storage`, of any identity, by content.
func storedSendContents(_ storage: MemoryStorage) -> [String] {
  storage.values.filter { KithwireKeys.isQueueEntryKey($0.key) }.compactMap {
    (try? JSONValue.parse($0.value))?["frame"]["content"].string
  }.sorted()
}

/// Stores `frames` as queued sends of `scope`, made `at` by another client (`owner`).
@MainActor func storeSends(
  _ storage: CacheStorage, scope: String, at: Int64, owner: String = "earlier-run",
  _ frames: [JSONValue]
) throws {
  let queue = OfflineQueue(
    storage: storage, now: { at }, lifetime: { 86_400_000 }, owner: owner,
    reportError: { _ in })
  queue.open(scope)
  for frame in frames { try queue.enqueue(frame) }
}

/// A message.send frame with its own ref and client_msg_id.
func sendFrame(
  _ content: String, channel: String, clientMsgId: String = UUID().uuidString.lowercased()
) -> JSONValue {
  .object([
    "type": .string("message.send"), "ref": .string(UUID().uuidString),
    "channel_id": .string(channel), "msg_type": .string("text"), "content": .string(content),
    "metadata": .object([:]), "client_msg_id": .string(clientMsgId),
  ])
}
