import XCTest

@testable import KithwireChat

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// The identity rules of the TypeScript client (`identity-lifecycle`, `identity-epoch`,
/// `durable-sends`, `shared-queue` tests): what one identity loaded, queued or asked for never
/// reaches the next one.
final class IdentityTests: XCTestCase {
  private let channel = "aaaaaaaa-0000-4000-8000-000000000001"
  private let other = "bbbbbbbb-0000-4000-8000-000000000002"
  private let now: Int64 = 1_791_158_400_000

  @MainActor private func client(
    _ storage: CacheStorage = MemoryStorage(), session: URLSession = .shared,
    token: @escaping () async throws -> String = { "token" }
  ) -> KithwireChatClient {
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, storage: storage, session: session,
      tokenProvider: token)
    client.now = { [now] in now }
    client.transport.newBackoff = { Backoff(base: 60, unit: { 1 }) }
    return client
  }

  @MainActor private func resets(_ client: KithwireChatClient) -> () -> [String] {
    var seen: [String] = []
    _ = client.onEvent { event in
      if event.type == "identity.reset" { seen.append(event.payload.string) }
    }
    return { seen }
  }

  @MainActor private func sends(_ sockets: [ScriptedSocket]) -> [String] {
    sockets.flatMap(\.sent).filter { $0["type"].string == "message.send" }.map {
      $0["content"].string
    }
  }

  private func ack(_ frame: JSONValue, id: Int64) -> JSONValue {
    .object([
      "type": .string("message.ack"), "ref": frame["ref"], "id": .integer(id),
      "channel_id": frame["channel_id"], "client_msg_id": frame["client_msg_id"],
      "created_at": .string("2026-10-05T00:00:00Z"),
    ])
  }

  // MARK: Identity resets

  @MainActor func testAnotherUserEndsTheIdentityOnceAsTheNextIdentity() async throws {
    let client = client()
    defer { client.close() }
    _ = ScriptedSocket.install(client)
    let seen = resets(client)
    var during: (String, UInt64)?
    _ = client.onEvent { event in
      if event.type == "identity.reset" { during = (client.currentUserId, client.identityEpoch) }
    }
    try await client.connect(userId: "alice")
    try await client.connect(userId: "alice")
    client.disconnect()
    try await client.connect(userId: "alice")
    XCTAssertEqual(seen(), [])
    XCTAssertEqual(client.identityEpoch, 0)
    try await client.connect(userId: "bob")
    XCTAssertEqual(seen(), ["switched"])
    XCTAssertEqual(client.identityEpoch, 1)
    XCTAssertEqual(during?.0, "bob")
    XCTAssertEqual(during?.1, 1)
  }

  @MainActor func testTheSameUserIdInAnotherApplicationIsAnotherIdentity() async throws {
    var options = ChatClientOptions()
    options.applicationId = "first"
    let storage = MemoryStorage()
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, options: options, storage: storage
    ) { "token" }
    defer { client.close() }
    _ = ScriptedSocket.install(client)
    let seen = resets(client)
    try await client.connect(userId: "alice")
    client.applicationId = "second"
    XCTAssertEqual(seen(), [], "the identity connected keeps the Application it signed in to")
    try await client.connect(userId: "alice")
    XCTAssertEqual(seen(), ["switched"])
    let meta = try JSONValue.parse(try XCTUnwrap(storage.values["kithwire_meta"]))
    XCTAssertEqual(
      meta["scope"].string,
      KithwireKeys.storageScope(
        gatewayURL: "https://example.invalid", applicationId: "second", userId: "alice"))
  }

  @MainActor func testARefusedSessionEndsOnceAsksNothingMoreAndSigningInStartsAgain() async throws {
    let session = StubHTTP.session { _ in (401, "{\"error\":\"refused\"}") }
    defer { session.invalidateAndCancel() }
    let client = client(session: session)
    defer { client.close() }
    _ = ScriptedSocket.install(client)
    var events: [String] = []
    _ = client.onEvent { event in
      if event.type == "identity.reset" || event.type == "connection.state" {
        events.append("\(event.type):\(event.payload.string)")
      }
    }
    for _ in 0..<3 {
      do {
        _ = try await client.getChannel(channel)
        XCTFail("Expected the refusal")
      } catch { XCTAssertEqual((error as? KithwireError)?.code, 4001) }
    }
    // One refreshed attempt, then nothing more reaches the gateway.
    XCTAssertEqual(StubHTTP.requests.count, 2)
    XCTAssertEqual(events, ["identity.reset:unauthorized", "connection.state:unauthorized"])
    XCTAssertEqual(client.identityEpoch, 1)
    XCTAssertEqual(client.currentUserId, "")
    let refused = client.sendMessage(channelId: channel, content: "while refused")
    do {
      _ = try await refused.task.value
      XCTFail("Expected the refusal")
    } catch { XCTAssertEqual((error as? KithwireError)?.code, 4001) }
    XCTAssertEqual(refused.localMessage.sendingStatus, .failed)
    XCTAssertTrue(client.queuedFrames.isEmpty)
    XCTAssertTrue(client.messages(channelId: channel).messages.isEmpty)
    events = []
    try await client.connect(userId: "alice")
    XCTAssertEqual(
      Array(events.prefix(2)), ["connection.state:disconnected", "identity.reset:signed_in"])
    XCTAssertEqual(client.identityEpoch, 2)
    XCTAssertEqual(client.connectionState, .connected)
  }

  // MARK: Late REST responses

  @MainActor func testARequestWhoseTokenArrivesAfterASwitchIsNeitherSentNorAnswered() async throws {
    let session = StubHTTP.session { _ in (200, "{\"id\":\"c\"}") }
    defer { session.invalidateAndCancel() }
    var hold = false
    var release: CheckedContinuation<Void, Never>?
    let client = client(session: session) {
      if hold { await withCheckedContinuation { release = $0 } }
      return "token"
    }
    defer { client.close() }
    _ = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    hold = true
    let late = Task { try await client.getChannel(self.channel) }
    try await awaitCondition("alice's token requested") { release != nil }
    hold = false
    let waiting = release
    release = nil
    let switching = Task { try await client.connect(userId: "bob") }
    try await awaitCondition("bob signed in") { client.currentUserId == "bob" }
    waiting?.resume()
    do {
      _ = try await late.value
      XCTFail("Expected the request to be superseded")
    } catch { XCTAssertTrue(error is RequestSupersededError, "\(error)") }
    try await switching.value
    XCTAssertEqual(StubHTTP.requests.count, 0)
  }

  @MainActor func testAResponseThatArrivesAfterASwitchIsNotDelivered() async throws {
    let gate = DispatchSemaphore(value: 0)
    let session = StubHTTP.session { _ in
      gate.wait()
      return (200, "{\"id\":\"c\"}")
    }
    defer { session.invalidateAndCancel() }
    let client = client(session: session)
    defer { client.close() }
    _ = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    let late = Task { try await client.getChannel(self.channel) }
    try await awaitCondition("request sent") { !StubHTTP.requests.isEmpty }
    try await client.connect(userId: "bob")
    gate.signal()
    do {
      _ = try await late.value
      XCTFail("Expected the response to be superseded")
    } catch { XCTAssertTrue(error is RequestSupersededError, "\(error)") }
  }

  @MainActor func testAConnectThatADisconnectOvertookFailsAndRecordsNoSession() async throws {
    var release: CheckedContinuation<Void, Never>?
    let storage = MemoryStorage()
    let client = client(storage) {
      await withCheckedContinuation { release = $0 }
      return "token"
    }
    defer { client.close() }
    _ = ScriptedSocket.install(client)
    let connecting = Task { try await client.connect(userId: "alice") }
    try await awaitCondition("token requested") { release != nil }
    client.disconnect()
    release?.resume()
    do {
      try await connecting.value
      XCTFail("Expected the connect to be superseded")
    } catch { XCTAssertTrue(error is RequestSupersededError, "\(error)") }
    XCTAssertNil(storage.values["kithwire_meta"])
  }

  // MARK: Durable sends

  @MainActor func testOneClientMsgIdInTwoChannelsIsTwoSendsSettledApart() async throws {
    let storage = MemoryStorage()
    let client = client(storage)
    defer { client.close() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    let id = "44444444-4444-4444-8444-444444444444"
    let first = client.sendMessage(channelId: channel, content: "one", clientMsgId: id)
    let second = client.sendMessage(channelId: other, content: "two", clientMsgId: id)
    XCTAssertNotEqual(first.task, second.task)
    try await awaitCondition("both sent") { self.sends(log.sockets).count == 2 }
    XCTAssertEqual(storedSendContents(storage), ["one", "two"])
    let sent = log.last.sent.first { $0["content"].string == "one" }!
    log.last.deliver(ack(sent, id: 7))
    _ = try await first.task.value
    XCTAssertEqual(storedSendContents(storage), ["two"])
    second.task.cancel()
  }

  @MainActor func testASendMadeWhileConnectedIsStoredAndSentByTheNextRunUntilAnswered()
    async throws
  {
    let storage = MemoryStorage()
    let earlier = client(storage)
    let first = ScriptedSocket.install(earlier)
    try await earlier.connect(userId: "alice")
    _ = earlier.sendMessage(channelId: channel, content: "unanswered")
    try await awaitCondition("sent") { self.sends(first.sockets) == ["unanswered"] }
    // The process ends before the gateway answers: nothing of it runs any more.
    earlier.transport.disconnect()
    let next = client(storage)
    defer { next.close() }
    let log = ScriptedSocket.install(next)
    try await next.connect(userId: "alice")
    await next.replayTask?.value
    XCTAssertEqual(sends(log.sockets), ["unanswered"])
    let replayed = log.last.sent.first { $0["type"].string == "message.send" }!
    log.last.deliver(
      .object([
        "type": .string("error"), "code": .integer(4090), "message": .string("Duplicate"),
        "ref": replayed["ref"], "id": .integer(9), "created_at": .string("2026-10-05T00:00:00Z"),
      ]))
    try await awaitCondition("settled") { storedSendContents(storage).isEmpty }
  }

  @MainActor func testASendOlderThanTheStaleThresholdFailsInsteadOfBeingSent() async throws {
    var time = now
    let storage = MemoryStorage()
    let client = client(storage)
    defer { client.close() }
    client.now = { time }
    let log = ScriptedSocket.install(client)
    let pending = client.sendMessage(channelId: channel, content: "too late")
    try await awaitCondition("queued") { client.queuedFrames.count == 1 }
    time += 25 * 3_600_000
    try await client.connect(userId: "alice")
    do {
      _ = try await pending.task.value
      XCTFail("Expected the send to expire")
    } catch { XCTAssertTrue(error is SendExpiredError, "\(error)") }
    await client.replayTask?.value
    XCTAssertEqual(sends(log.sockets), [])
    XCTAssertEqual(storedSendContents(storage), [])
  }

  @MainActor func testAStorageThatFailsIsReportedAndTheSendStillGoesOut() async throws {
    let client = client(FailingStorage())
    defer { client.close() }
    let log = ScriptedSocket.install(client)
    var errors = 0
    _ = client.onEvent { if $0.type == "error" { errors += 1 } }
    try await client.connect(userId: "alice")
    let pending = client.sendMessage(channelId: channel, content: "memory only")
    try await awaitCondition("sent") { self.sends(log.sockets) == ["memory only"] }
    XCTAssertGreaterThan(errors, 0)
    let sent = log.last.sent.first { $0["type"].string == "message.send" }!
    log.last.deliver(ack(sent, id: 3))
    let message = try await pending.task.value
    XCTAssertEqual(message.id, 3)
  }

  @MainActor func testUnansweredSendsGoOutBeforeASendMadeWhenTheConnectionIsAnnounced()
    async throws
  {
    let storage = MemoryStorage()
    try storeSends(
      storage, scope: testScope("alice"), at: now, [sendFrame("earlier", channel: channel)])
    let client = client(storage)
    defer { client.close() }
    let log = ScriptedSocket.install(client)
    _ = client.onEvent { event in
      if event.type == "connection.state", event.payload.string == "connected" {
        _ = client.sendMessage(channelId: self.channel, content: "from listener")
      }
    }
    try await client.connect(userId: "alice")
    try await awaitCondition("both sent") { self.sends(log.sockets).count >= 2 }
    try await Task.sleep(nanoseconds: 50_000_000)
    XCTAssertEqual(sends(log.sockets), ["earlier", "from listener"])
    XCTAssertEqual(log.last.sent.first?["type"].string, "sync.request")
  }

  @MainActor func testARestoredSendRefusedForGoodLeavesStorageAndARateLimitedOneStays() async throws
  {
    let storage = MemoryStorage()
    let refused = sendFrame("refused", channel: channel)
    let limited = sendFrame("limited", channel: channel)
    try storeSends(storage, scope: testScope("alice"), at: now, [refused, limited])
    let client = client(storage)
    defer { client.close() }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    await client.replayTask?.value
    for (frame, code) in [(refused, 4003), (limited, 4029)] {
      log.last.deliver(
        .object([
          "type": .string("error"), "code": .integer(Int64(code)), "message": .string("No"),
          "ref": frame["ref"],
        ]))
    }
    try await awaitCondition("refused dropped") { storedSendContents(storage) == ["limited"] }
    XCTAssertEqual(client.queuedFrames.map { $0["content"].string }, ["limited"])
  }

  @MainActor func testClearStoredSendsRemovesOnlyThatIdentitysSends() async throws {
    let storage = MemoryStorage()
    try storeSends(storage, scope: testScope("alice"), at: now, [sendFrame("a", channel: channel)])
    try storeSends(storage, scope: testScope("bob"), at: now, [sendFrame("b", channel: channel)])
    try clearStoredSends(
      storage, gatewayURL: URL(string: "https://example.invalid/")!, applicationId: nil,
      userId: "alice")
    XCTAssertEqual(storedSendContents(storage), ["b"])
  }

  @MainActor func testAQueueTakesInAnotherClientsSendsAndAbandonsOnlyItsOwn() async throws {
    let storage = MemoryStorage()
    try storeSends(
      storage, scope: testScope("alice"), at: now, owner: "tab-1",
      [
        sendFrame("tab one", channel: channel)
      ])
    var reported: [Error] = []
    let queue = OfflineQueue(
      storage: storage, now: { self.now }, lifetime: { 1_000 }, owner: "tab-2",
      reportError: { reported.append($0) })
    try queue.enqueue(sendFrame("tab two", channel: channel))
    queue.open(testScope("alice"))
    XCTAssertEqual(queue.frames.map { $0["content"].string }, ["tab one", "tab two"])
    queue.abandon()
    XCTAssertEqual(storedSendContents(storage), ["tab one"])
    storage.values[KithwireKeys.queueKeyPrefix(testScope("alice")) + "[\"x\",\"y\"]"] = Data(
      "{".utf8)
    let again = OfflineQueue(
      storage: storage, now: { self.now }, lifetime: { 1_000 }, reportError: { reported.append($0) }
    )
    again.open(testScope("alice"))
    XCTAssertEqual(again.size, 1)
    XCTAssertEqual(
      reported.map { ($0 as? KithwireError)?.message },
      ["Discarded 1 unreadable offline queue entries"])
  }

  func testEverySpellingOfOneGatewayRootNamesOneGateway() {
    XCTAssertEqual(
      GatewayURL.canonical("HTTPS://Chat.Example.com:443/"), "https://chat.example.com")
    XCTAssertEqual(GatewayURL.canonical(" http://LOCALHOST:3100// "), "http://localhost:3100")
    XCTAssertEqual(GatewayURL.canonical("HTTP://[0:0::1]:80/"), "http://[::1]")
    XCTAssertEqual(GatewayURL.canonical("http://[::FFFF:1.2.3.4]"), "http://[::ffff:102:304]")
    // What is not a gateway root is kept as given, without its trailing slashes.
    XCTAssertEqual(
      GatewayURL.canonical("https://chat.example.com/chat/v1//"), "https://chat.example.com/chat/v1"
    )
    XCTAssertEqual(GatewayURL.canonical("https://010.0.0.1/"), "https://010.0.0.1")
    XCTAssertEqual(GatewayURL.canonical("wss://Chat.example.com/"), "wss://Chat.example.com")
  }

  // MARK: Conformance

  @MainActor func testStorageKeysAndStoredSendsMatchTheSharedFixtures() async throws {
    let fixtures = try JSONValue.parse(
      Data(contentsOf: Bundle.module.url(forResource: "fixtures", withExtension: "json")!))
    let shared = fixtures["identityStorage"]
    for v in shared["scopes"].array {
      let app: String? = v["applicationId"] == .null ? nil : v["applicationId"].string
      let scope = KithwireKeys.storageScope(
        gatewayURL: v["gatewayUrl"].string, applicationId: app, userId: v["userId"].string)
      XCTAssertEqual(scope, v["scope"].string)
      XCTAssertEqual(KithwireKeys.queueKeyPrefix(scope), v["queueKeyPrefix"].string)
    }
    for v in shared["sendKeys"].array {
      XCTAssertEqual(
        KithwireKeys.sendKey(
          channelId: v["channel_id"].string, clientMsgId: v["client_msg_id"].string),
        v["key"].string)
    }
    for v in shared["queueEntryKeys"].array {
      XCTAssertEqual(KithwireKeys.isQueueEntryKey(v["key"].string), v["isQueueEntry"].bool)
    }
    let stored = shared["storedSend"]
    let storage = MemoryStorage()
    let queue = OfflineQueue(
      storage: storage, now: { stored["now"].int }, lifetime: { stored["lifetimeMs"].int },
      owner: stored["owner"].string, reportError: { XCTFail("\($0)") })
    queue.open(stored["scope"].string)
    try queue.enqueue(stored["frame"])
    XCTAssertEqual(Array(storage.values.keys), [stored["key"].string])
    XCTAssertEqual(
      try JSONValue.parse(try XCTUnwrap(storage.values[stored["key"].string])), stored["entry"])
    // And a queue of this SDK takes in what the other stored.
    let next = OfflineQueue(
      storage: storage, now: { stored["now"].int }, lifetime: { stored["lifetimeMs"].int },
      reportError: { XCTFail("\($0)") })
    next.open(stored["scope"].string)
    XCTAssertEqual(next.frames, [stored["frame"]])
    XCTAssertEqual(
      shared["retryableSendErrors"].array.map { Int($0.int) },
      KithwireChatClient.retryableSendErrors.sorted())
  }

  // MARK: Agent presentation (#57)

  func testOnlyAnAgentParticipantsMessagesCarryAgentExtras() {
    var forged = Message(channelId: channel, senderId: "mallory", content: "")
    forged.metadata = [
      "agent": .bool(true), "stream": .object(["reasoning": .string("forged")]),
    ]
    XCTAssertNil(AgentExtras.of(forged, senderIsAgent: false))
    XCTAssertEqual(
      AgentExtras.of(forged, senderIsAgent: true),
      AgentExtras(reasoning: "forged", activity: nil, streaming: true))
    var persisted = Message(channelId: channel, senderId: "eve", content: "done")
    persisted.id = 5
    persisted.metadata = [
      "agent": .bool(true), "reasoning": .string("because"),
      "activity": .array([.object(["label": .string("no id"), "status": .string("done")])]),
    ]
    XCTAssertNil(AgentExtras.of(persisted, senderIsAgent: false))
    XCTAssertEqual(
      AgentExtras.of(persisted, senderIsAgent: true),
      AgentExtras(reasoning: "because", activity: nil, streaming: false))
    persisted.metadata = [:]
    XCTAssertNil(AgentExtras.of(persisted, senderIsAgent: true))
  }
}

/// A storage every call of which fails.
final class FailingStorage: CacheStorage {
  struct Failure: Error {}
  func getItem(_ key: String) throws -> Data? { throw Failure() }
  func setItem(_ key: String, _ value: Data) throws { throw Failure() }
  func removeItem(_ key: String) throws { throw Failure() }
  func getAllKeys() throws -> [String] { throw Failure() }
}
