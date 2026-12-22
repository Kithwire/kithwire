import XCTest

@testable import KithwireChat

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// Findings of Neon's review of #100.
final class NeonReviewTests: XCTestCase {
  private let channel = "aaaaaaaa-0000-4000-8000-000000000001"
  private let now: Int64 = 1_791_158_400_000

  @MainActor private func client(
    _ storage: CacheStorage = MemoryStorage(), session: URLSession = .shared
  ) -> KithwireChatClient {
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, storage: storage, session: session
    ) { "token" }
    client.now = { [now] in now }
    client.transport.newBackoff = { Backoff(base: 60, unit: { 1 }) }
    return client
  }

  // MARK: 1. History read before connect, over another identity's record

  @MainActor func testHistoryReadBeforeConnectingIsNeverCachedUnderAnotherIdentitysRecord()
    async throws
  {
    let storage = MemoryStorage()
    let bob = client(storage)
    _ = ScriptedSocket.install(bob)
    try await bob.connect(userId: "bob")
    bob.close()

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
    let alice = client(storage, session: session)
    let loaded = try await alice.getMessages(channel)
    XCTAssertEqual(loaded.messages.map(\.content), ["alice's history"])
    alice.close()

    let bobAgain = client(storage)
    defer { bobAgain.close() }
    XCTAssertEqual(bobAgain.messages(channelId: channel).messages.map(\.content), [])
    _ = ScriptedSocket.install(bobAgain)
    try await bobAgain.connect(userId: "bob")
    XCTAssertEqual(bobAgain.messages(channelId: channel).messages.map(\.content), [])
  }

  // MARK: F2. Non-finite numbers

  @MainActor func testASendWhoseMetadataHoldsANonFiniteNumberFailsWithoutBeingQueued()
    async throws
  {
    let client = client()
    defer { client.close() }
    _ = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    for value in [Double.nan, .infinity, -.infinity] {
      let pending = client.sendMessage(
        channelId: channel, content: "hi", metadata: ["x": .number(value)])
      do {
        _ = try await pending.task.value
        XCTFail("Expected metadata \(value) to be refused")
      } catch { XCTAssertEqual((error as? KithwireError)?.code, 4000, "\(error)") }
    }
    XCTAssertTrue(client.queuedFrames.isEmpty)
  }

  // MARK: F3. Card Action data measured as the gateway measures it

  @MainActor func testCardActionDataIsMeasuredAsJavaScriptWritesIt() async throws {
    let client = client()
    defer { client.close() }
    // 600 x 1e20 is 13,201 bytes as JSON.stringify writes it (1e20 is 21 digits there).
    let data: JSONObject = [
      "samples": .array(Array(repeating: .number(1e20), count: 600))
    ]
    do {
      try await client.sendCardAction(channel, messageId: 1, action: "confirm", data: data)
      XCTFail("Expected the Card Action to be refused")
    } catch { XCTAssertEqual((error as? KithwireError)?.code, 4000, "\(error)") }
    // 2,000 x 1e-7 are 10,007 bytes as JSON.stringify writes them ("1e-7"), within the cap; a
    // writer that pads the exponent ("1e-07") counts 12,007. The action goes on to the
    // connection check.
    let small: JSONObject = ["s": .array(Array(repeating: .number(1e-7), count: 2_000))]
    XCTAssertEqual(JavaScriptJSON.byteCount(.object(small)), 10_007)
    do {
      try await client.sendCardAction(channel, messageId: 1, action: "confirm", data: small)
      XCTFail("Expected the unconnected client to refuse")
    } catch { XCTAssertEqual((error as? KithwireError)?.message, "Not connected", "\(error)") }
  }

  // MARK: F5. Whether a read's answer was applied

  func testFinishLoadSaysWhetherTheAnswerWasApplied() {
    var agents = ChannelAgents(channelId: "c")
    let older = agents.beginLoad()
    let newer = agents.beginLoad()
    XCTAssertTrue(agents.finishLoad(newer, participants: []))
    XCTAssertFalse(agents.finishLoad(older, participants: []))
    let failed = agents.beginLoad()
    XCTAssertFalse(agents.finishLoad(failed, participants: nil))
  }
}
