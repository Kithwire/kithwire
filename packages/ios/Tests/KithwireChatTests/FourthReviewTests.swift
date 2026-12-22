import XCTest

@testable import KithwireChat

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// Findings of the fourth review of #100.
final class FourthReviewTests: XCTestCase {
  private let channel = "aaaaaaaa-0000-4000-8000-000000000001"
  private let now: Int64 = 1_791_158_400_000

  @MainActor private func client(
    _ storage: CacheStorage = MemoryStorage(), session: URLSession = .shared,
    baseURL: String = "https://example.invalid"
  ) -> KithwireChatClient {
    let client = KithwireChatClient(
      baseURL: URL(string: baseURL)!, storage: storage, session: session
    ) { "token" }
    client.now = { [now] in now }
    client.transport.newBackoff = { Backoff(base: 60, unit: { 1 }) }
    return client
  }

  // MARK: 1. History loaded before the first sign-in

  @MainActor func testHistoryLoadedBeforeTheFirstSignInIsNotKeptForAnotherIdentityAfterARestart()
    async throws
  {
    let storage = MemoryStorage()
    let page = JSONValue.object([
      "messages": .array([
        .object([
          "id": .integer(7), "channel_id": .string(channel), "sender_id": .string("alice"),
          "content": .string("alice's history"), "type": .string("text"),
          "created_at": .string("2026-12-05T00:00:00Z"),
        ])
      ]),
      "has_more": .bool(false),
    ])
    let session = StubHTTP.session { _ in (200, String(decoding: try! page.data(), as: UTF8.self)) }
    let first = client(storage, session: session)
    let loaded = try await first.getMessages(channel)
    XCTAssertEqual(loaded.messages.map(\.content), ["alice's history"])
    first.close()

    let next = client(storage)
    defer { next.close() }
    _ = ScriptedSocket.install(next)
    try await next.connect(userId: "bob")
    XCTAssertEqual(next.messages(channelId: channel).messages.map(\.content), [])
  }

  @MainActor func testTheSignedInIdentitysHistoryIsKeptForItsNextRun() async throws {
    let storage = MemoryStorage()
    let page = JSONValue.object([
      "messages": .array([
        .object([
          "id": .integer(7), "channel_id": .string(channel), "sender_id": .string("alice"),
          "content": .string("alice's history"), "type": .string("text"),
          "created_at": .string("2026-12-05T00:00:00Z"),
        ])
      ]),
      "has_more": .bool(false),
    ])
    let session = StubHTTP.session { _ in (200, String(decoding: try! page.data(), as: UTF8.self)) }
    let first = client(storage, session: session)
    _ = ScriptedSocket.install(first)
    try await first.connect(userId: "alice")
    _ = try await first.getMessages(channel)
    first.close()

    let next = client(storage)
    defer { next.close() }
    XCTAssertEqual(next.messages(channelId: channel).messages.map(\.content), ["alice's history"])
  }

  // MARK: 2. Numbering again never writes back another client's send

  @MainActor func testNumberingAgainNeverWritesBackOverAnotherClientsNewerSend() async throws {
    let storage = MemoryStorage()
    let scope = testScope("alice")
    let queue = { [now] (owner: String) in
      OfflineQueue(
        storage: storage, now: { [now] in now }, lifetime: { 60_000 }, owner: owner,
        reportError: { _ in })
    }
    let first = queue("first")
    let second = queue("second")
    let clientMsgId = "bbbbbbbb-1111-4111-8111-111111111111"
    first.open(scope)
    try first.enqueue(sendFrame("first", channel: channel, clientMsgId: clientMsgId))
    second.open(scope)
    try second.enqueue(sendFrame("second", channel: channel, clientMsgId: clientMsgId))
    let other = sendFrame("another", channel: channel)
    try second.enqueue(other)
    let otherKey = KithwireKeys.queueKeyPrefix(scope) + KithwireKeys.sendKey(other)
    var raw = try JSONValue.parse(storage.values[otherKey]!).object
    raw["order"] = .integer(9_007_199_254_740_991)
    storage.values[otherKey] = try JSONValue.object(raw).data()
    let key =
      KithwireKeys.queueKeyPrefix(scope)
      + KithwireKeys.sendKey(channelId: channel, clientMsgId: clientMsgId)
    let stored = { try JSONValue.parse(storage.values[key]!) }

    first.open(scope)
    XCTAssertEqual(try stored()["owner"], .string("second"))
    XCTAssertEqual(try stored()["frame"]["content"], .string("second"))
    first.abandon()
    XCTAssertNotNil(storage.values[key])
  }

  // MARK: 8. The public queue refuses what no run could send

  @MainActor func testTheQueueRefusesASendNoRunCouldSend() async throws {
    let storage = MemoryStorage()
    let queue = OfflineQueue(
      storage: storage, now: { [now] in now }, lifetime: { 60_000 }, reportError: { _ in })
    queue.open(testScope("alice"))
    XCTAssertThrowsError(try queue.enqueue(sendFrame("", channel: channel)))
    XCTAssertEqual(queue.size, 0)
    XCTAssertTrue(storedSendContents(storage).isEmpty)
  }

  // MARK: 9. An older read never overwrites a newer one

  func testAnOlderReadNeverOverwritesANewerOneThatCompleted() {
    var agents = ChannelAgents(channelId: "c")
    let older = agents.beginLoad()
    let newer = agents.beginLoad()
    agents.finishLoad(newer, participants: [participant("bob", agent: true)])
    agents.finishLoad(older, participants: [])
    XCTAssertTrue(agents.ids.contains("bob"))
  }

  // MARK: 4. Sizes as the gateway's JSON.stringify writes them

  func testNumbersAreWrittenAsJavaScriptWritesThem() throws {
    let cases: [(String, String)] = [
      ("1.0", "1"), ("1e20", "100000000000000000000"), ("1e21", "1e+21"), ("-0.0", "0"),
      ("0.1", "0.1"), ("1.5e-7", "1.5e-7"), ("0.000001", "0.000001"), ("123.456", "123.456"),
      ("-2.5e+30", "-2.5e+30"), ("5e-324", "5e-324"),
      ("12345678901234567890", "12345678901234567000"),
      ("9007199254740993", "9007199254740992"), ("100", "100"), ("-7", "-7"),
    ]
    for (text, written) in cases {
      let value = try JSONValue.parse(Data(text.utf8))
      XCTAssertEqual(JavaScriptJSON.text(value), written, text)
    }
    XCTAssertEqual(
      JavaScriptJSON.text(.object(["a\"\\\n\u{1}é/": .string("\u{7F}\u{2028}")])),
      "{\"a\\\"\\\\\\n\\u0001é/\":\"\u{7F}\u{2028}\"}")
  }

  // MARK: 10. Read receipts keyed by the bytes of the user id

  func testUserKeysKeepIdsApartByTheirBytes() {
    let precomposed = "Jos\u{E9}"
    let decomposed = "Jose\u{301}"
    var readers: [UserKey: Int64] = [:]
    readers[UserKey(precomposed)] = 4
    readers[UserKey(decomposed)] = 9
    XCTAssertEqual(readers.count, 2)
    XCTAssertEqual(readers[UserKey(precomposed)], 4)
    XCTAssertEqual(UserKey(decomposed).userId, decomposed)
    XCTAssertNotEqual(UserKey(precomposed), UserKey(decomposed))
  }

  // MARK: 12. The scheme of the gateway URL in any case

  @MainActor func testAGatewayURLSpelledInUpperCaseReachesTheGateway() async throws {
    let session = StubHTTP.session { _ in (200, #"{"messages":[],"has_more":false}"#) }
    let client = client(session: session, baseURL: "HTTPS://Chat.Example.com:443/")
    defer { client.close() }
    _ = try await client.getMessages(channel)
    let requested = StubHTTP.requests.compactMap(\.url)
    XCTAssertEqual(requested.first?.scheme, "https")
    XCTAssertEqual(requested.first?.host, "chat.example.com")
    var opened: [URL] = []
    let log = ScriptedSocket.install(client)
    let scripted = client.transport.openSocket
    client.transport.openSocket = { url, protocols in
      opened.append(url)
      return scripted(url, protocols)
    }
    try await client.connect(userId: "alice")
    XCTAssertEqual(opened.map(\.absoluteString), ["wss://chat.example.com/ws"])
    XCTAssertEqual(log.sockets.count, 1)
  }

  private func participant(_ user: String, agent: Bool) -> Participant {
    Participant(
      wire: .object(["user_id": .string(user), "metadata": .object(["agent": .bool(agent)])]))
  }
}
