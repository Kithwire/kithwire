import XCTest

@testable import KithwireChat

final class FrameHandlingTests: XCTestCase {
  private let channel = "aaaaaaaa-0000-4000-8000-000000000001"

  private func message(_ id: Int64) -> JSONValue {
    .object([
      "type": .string("message.new"), "channel_id": .string(channel), "id": .integer(id),
      "sender_id": .string("fixture-user"), "msg_type": .string("text"),
      "content": .string("message \(id)"), "metadata": .object([:]),
      "client_msg_id": .string("00000000-0000-4000-8000-\(String(format: "%012d", id))"),
      "created_at": .string("2026-10-05T00:00:00Z"),
    ])
  }

  /// A connected client on scripted sockets, recording its error events.
  @MainActor private func connected(storage: CacheStorage? = nil) async throws -> (
    KithwireChatClient, SocketLog, () -> [ChatEvent]
  ) {
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, storage: storage
    ) { "token" }
    let log = ScriptedSocket.install(client)
    var errors: [ChatEvent] = []
    _ = client.onEvent { if $0.type == "error" { errors.append($0) } }
    try await client.connect(userId: "fixture-user")
    return (client, log, { errors })
  }

  @MainActor func testMalformedFrameIsReportedAndTheSocketKeepsDelivering() async throws {
    let (client, log, errors) = try await connected()
    defer { client.disconnect() }
    let messages = client.messages(channelId: channel)
    log.last.deliver(text: #"{"type":"message.new","#)
    log.last.deliver(
      text:
        #"{"type":"stream.updated","channel_id":"c","stream_id":"s","sender_id":"x","kind":"text","text":"\ud800"}"#
    )
    log.last.deliver(message(1))
    try await awaitCondition("message 1") { !messages.messages.isEmpty }
    XCTAssertEqual(log.sockets.count, 1)
    XCTAssertEqual(client.connectionState, .connected)
    XCTAssertFalse(errors().isEmpty)
  }

  @MainActor func testSocketsAcceptFramesLargerThanOneMebibyte() async throws {
    let client = KithwireChatClient(baseURL: URL(string: "https://example.invalid")!) { "token" }
    let socket = client.transport.openSocket(URL(string: "wss://example.invalid/ws")!, ["kithwire"])
    defer { socket.close(.normalClosure) }
    let task = try XCTUnwrap((socket as? URLSessionSocket)?.task)
    XCTAssertEqual(task.maximumMessageSize, 16 * 1024 * 1024)
  }

  @MainActor func testUnknownFrameTypesAreReportedAndChangeNothing() async throws {
    let storage = MemoryStorage()
    let other = "bbbbbbbb-0000-4000-8000-000000000002"
    let (client, log, errors) = try await connected(storage: storage)
    defer { client.disconnect() }
    var types: [String] = []
    _ = client.onEvent { types.append($0.type) }
    log.last.deliver(.object(["type": .string("future.frame"), "channel_id": .string(other)]))
    log.last.deliver(message(1))
    try await awaitCondition("message.new event") { types.contains("message.new") }
    // Refused like the TS decoder (unknown_type): reported, never applied.
    XCTAssertEqual(types, ["error", "message.new"])
    XCTAssertEqual(errors().count, 1)
    XCTAssertFalse(storage.values.keys.contains { $0.hasSuffix(other) })
  }

  @MainActor func testFramesMissingTheFieldsTheyActOnAreDroppedAndReported() async throws {
    let (client, log, errors) = try await connected()
    defer { client.disconnect() }
    let pending = client.sendMessage(channelId: channel, content: "pending")
    try await awaitCondition("message.send") { !log.last.sent.isEmpty }
    let ref = log.last.sent[0]["ref"]
    log.last.deliver(
      .object([
        "type": .string("stream.updated"), "channel_id": .string(channel),
        "stream_id": .string("cccccccc-0000-4000-8000-000000000003"),
        "sender_id": .string("agent"), "kind": .string("text"), "text": .string("thinking"),
      ]))
    let messages = client.messages(channelId: channel)
    try await awaitCondition("stream placeholder") { messages.messages.count == 2 }
    let before = messages.messages
    let ch = JSONValue.string(channel)
    for frame: JSONObject in [
      ["type": .string("message.deleted"), "channel_id": ch],
      ["type": .string("message.updated"), "channel_id": ch, "content": .string("forged")],
      ["type": .string("message.ack"), "ref": ref, "channel_id": ch],
      ["type": .string("message.deleted"), "channel_id": ch, "id": .string("x")],
      ["type": .string("card.actioned"), "channel_id": ch, "user_id": .string("bob")],
    ] {
      log.last.deliver(.object(frame))
    }
    log.last.deliver(message(1))
    try await awaitCondition("message 1") { messages.messages.contains { $0.id == 1 } }
    XCTAssertEqual(messages.messages.filter { $0.id != 1 }, before)
    XCTAssertEqual(errors().count, 5)
    pending.task.cancel()
  }

  @MainActor func testAFrameTheSocketRefusesFailsItsRequestOrIsReported() async throws {
    var options = ChatClientOptions()
    options.sendTimeout = 60
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, options: options
    ) { "token" }
    defer { client.disconnect() }
    let log = ScriptedSocket.install(client)
    var errors: [ChatEvent] = []
    _ = client.onEvent { if $0.type == "error" { errors.append($0) } }
    try await client.connect(userId: "alice")
    log.last.accepts = false
    var deleted: Result<Void, Error>?
    Task { deleted = await Task { try await client.deleteMessage(channel, id: 1) }.result }
    try await awaitCondition("delete outcome") { deleted != nil }
    XCTAssertThrowsError(try deleted?.get())
    let pending = client.sendMessage(channelId: channel, content: "queued")
    try await awaitCondition("error event") { !errors.isEmpty }
    pending.task.cancel()
  }

  private final class FailingStorage: CacheStorage {
    func getItem(_ key: String) throws -> Data? { nil }
    func setItem(_ key: String, _ value: Data) throws { throw KithwireError(5000, "Disk full") }
    func removeItem(_ key: String) throws {}
    func getAllKeys() throws -> [String] { [] }
  }

  /// Records the session; every other write fails.
  private final class CacheFailingStorage: CacheStorage {
    var values: [String: Data] = [:]
    func getItem(_ key: String) throws -> Data? { values[key] }
    func setItem(_ key: String, _ value: Data) throws {
      guard key == "kithwire_meta" else { throw KithwireError(5000, "Disk full") }
      values[key] = value
    }
    func removeItem(_ key: String) throws { values.removeValue(forKey: key) }
    func getAllKeys() throws -> [String] { Array(values.keys) }
  }

  @MainActor func testACacheWriteFailureIsReported() async throws {
    // Rows are cached only once the session is recorded, so recording it succeeds.
    let (client, log, errors) = try await connected(storage: CacheFailingStorage())
    defer { client.disconnect() }
    let messages = client.messages(channelId: channel)
    let before = errors().count
    log.last.deliver(message(1))
    try await awaitCondition("message 1") { !messages.messages.isEmpty }
    try await awaitCondition("error event") { errors().count > before }
    XCTAssertEqual(errors().dropFirst(before).map { $0.payload["message"].string }, ["Disk full"])
  }

  @MainActor func testADuplicateAnswerWithoutTheStoredMessageFailsTheSendWithItsCode() async throws
  {
    let (client, log, _) = try await connected()
    defer { client.disconnect() }
    let send = client.sendMessage(channelId: channel, content: "replayed")
    try await awaitCondition("message.send") {
      log.last.sent.contains { $0["type"].string == "message.send" }
    }
    let ref = log.last.sent.first { $0["type"].string == "message.send" }?["ref"] ?? .null
    log.last.deliver(
      .object([
        "type": .string("error"), "ref": ref, "code": .integer(4090),
        "message": .string("Duplicate"),
      ]))
    let outcome = await send.task.result
    XCTAssertThrowsError(try outcome.get()) { XCTAssertEqual(($0 as? KithwireError)?.code, 4090) }
    XCTAssertEqual(client.messages(channelId: channel).messages.map(\.sendingStatus), [.failed])
  }
}
