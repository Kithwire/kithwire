import XCTest

@testable import KithwireChat

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

final class SessionResetTests: XCTestCase {
  private let channel = "11111111-1111-4111-8111-111111111111"
  private let now: Int64 = 1_791_158_400_000

  @MainActor private func client(
    _ storage: CacheStorage, token: @escaping () async throws -> String = { "token" }
  ) -> KithwireChatClient {
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, storage: storage, tokenProvider: token)
    client.now = { [now] in now }
    client.transport.newBackoff = { Backoff(base: 60, unit: { 1 }) }
    return client
  }

  @MainActor private func sends(_ sockets: [ScriptedSocket]) -> [String] {
    sockets.flatMap(\.sent).filter { $0["type"].string == "message.send" }.map {
      $0["content"].string
    }
  }

  /// The sends once the latest connection's sync and replay ran.
  @MainActor private func replayed(_ client: KithwireChatClient, _ sockets: [ScriptedSocket]) async
    -> [String]
  {
    await client.replayTask?.value
    return sends(sockets)
  }

  private func queued(_ content: String) -> JSONValue {
    .object([
      "type": .string("message.send"), "ref": .string("22222222-2222-4222-8222-222222222222"),
      "channel_id": .string(channel), "msg_type": .string("text"), "content": .string(content),
      "metadata": .object([:]), "client_msg_id": .string("33333333-3333-4333-8333-333333333333"),
    ])
  }

  @MainActor private func stored(_ owner: String?, savedAt: Int64, _ frames: [JSONValue]) throws
    -> MemoryStorage
  {
    let storage = MemoryStorage()
    if let owner {
      try SessionRecord.write(storage, scope: testScope(owner), now: savedAt)
      try storeSends(storage, scope: testScope(owner), at: savedAt, frames)
    }
    return storage
  }

  @MainActor func testAnExplicitDisconnectRejectsPendingSendsAndRemovesOnlyItsOwn() async throws {
    let storage = try stored("alice", savedAt: now, [queued("earlier run")])
    let client = client(storage)
    defer { client.close() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    await client.replayTask?.value
    log.last.fail(code: 1006)
    try await awaitCondition("reconnecting") { client.connectionState == .reconnecting }
    let pending = client.sendMessage(channelId: channel, content: "draft")
    try await awaitCondition("queued") { storedSendContents(storage).contains("draft") }
    client.disconnect()
    do {
      _ = try await pending.task.value
      XCTFail("Expected the disconnect to reject the send")
    } catch { XCTAssertEqual((error as? KithwireError)?.message, "Disconnected") }
    // The earlier run's send is not this client's to give up: it waits for alice's next sign-in.
    XCTAssertEqual(storedSendContents(storage), ["earlier run"])
    try await client.connect(userId: "alice")
    XCTAssertEqual(sends(Array(log.sockets.prefix(1))), ["earlier run"])
    let later = await replayed(client, Array(log.sockets.dropFirst()))
    XCTAssertEqual(later, ["earlier run"])
  }

  @MainActor func testADisconnectBeforeConnectingLeavesAnEarlierRunsSendsForTheNextSignIn()
    async throws
  {
    let client = client(try stored("alice", savedAt: now, [queued("earlier run")]))
    defer { client.close() }
    let log = ScriptedSocket.install(client)
    client.disconnect()
    try await client.connect(userId: "alice")
    let sent = await replayed(client, log.sockets)
    XCTAssertEqual(sent, ["earlier run"])
  }

  @MainActor func testTheNextUserSendsNothingOfThePreviousUsers() async throws {
    let storage = MemoryStorage()
    let client = client(storage)
    defer { client.close() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    await client.replayTask?.value
    log.last.deliver(
      .object([
        "type": .string("message.new"), "channel_id": .string(channel), "id": .integer(41),
        "sender_id": .string("carol"), "content": .string("seen by alice"),
        "msg_type": .string("text"), "metadata": .object([:]),
        "client_msg_id": .string("44444444-4444-4444-8444-444444444444"),
        "created_at": .string("2026-10-05T00:00:00Z"),
      ]))
    let messages = client.messages(channelId: channel)
    try await awaitCondition("message 41") { !messages.messages.isEmpty }
    try storage.setItem("kithwire_messages_alice", Data("cached for alice".utf8))
    log.last.fail(code: 1006)
    try await awaitCondition("reconnecting") { client.connectionState == .reconnecting }
    let note = client.sendMessage(channelId: channel, content: "alice's note")
    let firstBobSocket = log.sockets.count
    try await client.connect(userId: "bob")
    do {
      _ = try await note.task.value
      XCTFail("Expected the user change to reject alice's send")
    } catch { XCTAssertTrue(error is RequestSupersededError, "\(error)") }
    let bobs = Array(log.sockets.dropFirst(firstBobSocket))
    let sent = await replayed(client, bobs)
    XCTAssertEqual(sent, [])
    XCTAssertTrue(
      bobs.flatMap(\.sent).filter { $0["type"].string == "sync.request" }.allSatisfy {
        $0["channels"].array.isEmpty
      })
    XCTAssertNil(storage.values["kithwire_messages_alice"])
    XCTAssertTrue(client.messages(channelId: channel).messages.isEmpty)
  }

  @MainActor func testAnotherUsersStoredSendsAreNeitherSentNorRemoved() async throws {
    let storage = try stored("alice", savedAt: now, [queued("alice's offline note")])
    let client = client(storage)
    defer { client.close() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "bob")
    let sent = await replayed(client, log.sockets)
    XCTAssertEqual(sent, [])
    XCTAssertEqual(storedSendContents(storage), ["alice's offline note"])
  }

  @MainActor func testASendStoredLongerAgoThanTheStaleThresholdExpires() async throws {
    let storage = try stored("alice", savedAt: now - 25 * 3_600_000, [queued("yesterday's note")])
    let client = client(storage)
    defer { client.close() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    let sent = await replayed(client, log.sockets)
    XCTAssertEqual(sent, [])
    XCTAssertEqual(storedSendContents(storage), [])
  }

  @MainActor func testAQueuePersistedInTheSameUsersRecentSessionIsSent() async throws {
    let client = client(try stored("alice", savedAt: now, [queued("offline note")]))
    defer { client.close() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    let sent = await replayed(client, log.sockets)
    XCTAssertEqual(sent, ["offline note"])
  }

  @MainActor func testSendsMadeBeforeTheFirstConnectBelongToTheFirstUser() async throws {
    let client = client(MemoryStorage())
    defer { client.close() }
    let log = ScriptedSocket.install(client)
    let pending = client.sendMessage(channelId: channel, content: "before connect")
    try await client.connect(userId: "alice")
    let sent = await replayed(client, log.sockets)
    XCTAssertEqual(sent, ["before connect"])
    XCTAssertEqual(client.messages(channelId: channel).messages.map(\.senderId), ["alice"])
    pending.task.cancel()
  }

  @MainActor func testTheNextUsersSendsNeverLeaveOnThePreviousUsersSocket() async throws {
    var calls = 0
    var release: CheckedContinuation<Void, Never>?
    let storage = MemoryStorage()
    let client = client(storage) {
      calls += 1
      if calls == 2 { await withCheckedContinuation { release = $0 } }
      return "token"
    }
    defer {
      release?.resume()
      client.close()
    }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "bob")
    await client.replayTask?.value
    let switching = Task { try await client.connect(userId: "alice") }
    try await awaitCondition("alice's token requested") { release != nil }
    _ = client.sendMessage(channelId: channel, content: "alice's note")
    try await awaitCondition("queued") { storedSendContents(storage) == ["alice's note"] }
    XCTAssertEqual(sends(log.sockets), [])
    XCTAssertNotEqual(client.connectionState, .connected)
    release?.resume()
    release = nil
    try await switching.value
    let sent = await replayed(client, Array(log.sockets.dropFirst()))
    XCTAssertEqual(sent, ["alice's note"])
  }

  @MainActor func testReusingAPendingSendsClientMsgIdJoinsThatSend() async throws {
    let client = client(MemoryStorage())
    defer { client.close() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    let id = "44444444-4444-4444-8444-444444444444"
    let first = client.sendMessage(channelId: channel, content: "once", clientMsgId: id)
    let again = client.sendMessage(channelId: channel, content: "once", clientMsgId: id)
    XCTAssertEqual(first.task, again.task)
    try await awaitCondition("sent") { !sends(log.sockets).isEmpty }
    client.disconnect()
    XCTAssertEqual(sends(log.sockets), ["once"])
    XCTAssertEqual(client.messages(channelId: channel).messages.count, 1)
    let outcome = await again.task.result
    XCTAssertThrowsError(try outcome.get())
  }
}
