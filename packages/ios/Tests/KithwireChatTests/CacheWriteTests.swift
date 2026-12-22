import XCTest

@testable import KithwireChat

final class CacheWriteTests: XCTestCase {
  private let channel = "aaaaaaaa-0000-4000-8000-000000000001"
  private let streaming = "bbbbbbbb-0000-4000-8000-000000000002"

  private final class CountingStorage: CacheStorage {
    var values: [String: Data] = [:]
    var writes: [String: Int] = [:]
    func getItem(_ key: String) throws -> Data? { values[key] }
    func setItem(_ key: String, _ value: Data) throws {
      writes[key, default: 0] += 1
      values[key] = value
    }
    func removeItem(_ key: String) throws { values.removeValue(forKey: key) }
    func getAllKeys() throws -> [String] { Array(values.keys) }
  }

  private func message(_ id: Int64) -> JSONValue {
    .object([
      "type": .string("message.new"), "channel_id": .string(channel), "id": .integer(id),
      "sender_id": .string("fixture-user"), "content": .string("message \(id)"),
      "msg_type": .string("text"), "metadata": .object([:]),
      "client_msg_id": .string(String(format: "00000000-0000-4000-8000-%012d", id)),
      "created_at": .string("2026-10-05T00:00:00Z"),
    ])
  }

  private func ephemeral(_ index: Int) -> [JSONValue] {
    [
      .object([
        "type": .string("stream.updated"), "channel_id": .string(streaming),
        "stream_id": .string("cccccccc-0000-4000-8000-000000000003"),
        "sender_id": .string("agent"), "kind": .string("text"), "text": .string("token \(index)"),
      ]),
      .object([
        "type": .string("typing.update"), "channel_id": .string(streaming),
        "user_id": .string("user-\(index)"), "is_typing": .bool(true),
      ]),
    ]
  }

  @MainActor func testRestHistoryIsCachedForItsOwnerWhileTheFirstHandshakeIsBlocked() async throws {
    let storage = MemoryStorage()
    let page = JSONValue.object(["messages": .array([message(1)]), "has_more": .bool(false)])
    let body = String(decoding: try page.data(), as: UTF8.self)
    let session = StubHTTP.session { _ in (200, body) }
    defer { session.invalidateAndCancel() }
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, storage: storage, session: session
    ) { "token" }
    defer { client.close() }
    let socket = ScriptedSocket()
    client.transport.openSocket = { _, _ in socket }
    let connecting = Task { try await client.connect(userId: "alice") }
    try await awaitCondition("first connect") { client.currentUserId == "alice" }
    XCTAssertNil(storage.values["kithwire_meta"])
    _ = try await client.getMessages(channel)
    XCTAssertEqual(
      try SessionRecord.classify(
        storage, scope: testScope("alice"), now: client.now(), staleAfter: 60),
      .reusable)
    XCTAssertEqual(try MessageCache(storage: storage).load(channel).map(\.id), [1])

    client.disconnect()
    _ = await connecting.result
    _ = ScriptedSocket.install(client)
    try await client.connect(userId: "bob")
    XCTAssertTrue(client.messages(channelId: channel).messages.isEmpty)
    XCTAssertTrue(try MessageCache(storage: storage).load(channel).isEmpty)
  }

  @MainActor func testABurstOfMessagesIsWrittenOnceAndEphemeralFramesNever() async throws {
    let time = ManualClock()
    let storage = CountingStorage()
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, storage: storage
    ) { "token" }
    defer { client.disconnect() }
    client.clock = time.clock
    _ = ScriptedSocket.install(
      client, preload: (1...20).map(message) + (1...50).flatMap(ephemeral))
    let messages = client.messages(channelId: channel)
    let streams = client.messages(channelId: streaming)
    try await client.connect(userId: "alice")
    try await awaitCondition("burst") { messages.messages.count == 20 && !streams.messages.isEmpty }
    time.advance(by: 1)
    try await awaitCondition("cache write") {
      storage.writes["kithwire_messages_" + channel] != nil
    }
    XCTAssertEqual(storage.writes["kithwire_messages_" + channel], 1)
    XCTAssertNil(storage.writes["kithwire_messages_" + streaming])
    XCTAssertEqual(try MessageCache(storage: storage).load(channel).count, 20)
  }

  @MainActor func testScheduledWritesAreFlushedWhenTheConnectionEnds() async throws {
    let time = ManualClock()
    let storage = CountingStorage()
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, storage: storage
    ) { "token" }
    client.clock = time.clock
    _ = ScriptedSocket.install(client, preload: [message(1)])
    let messages = client.messages(channelId: channel)
    try await client.connect(userId: "alice")
    try await awaitCondition("message 1") { !messages.messages.isEmpty }
    client.disconnect()
    XCTAssertEqual(try MessageCache(storage: storage).load(channel).map(\.id), [1])
  }
}
