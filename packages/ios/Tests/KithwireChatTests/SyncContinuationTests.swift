import XCTest

@testable import KithwireChat

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

final class SyncContinuationTests: XCTestCase {
  private let channel = "11111111-1111-4111-8111-111111111111"

  private func message(_ id: Int64) -> JSONValue {
    .object([
      "id": .integer(id), "channel_id": .string(channel), "sender_id": .string("carol"),
      "content": .string("m\(id)"), "client_msg_id": .string("client-\(id)"),
      "type": .string("text"), "metadata": .object([:]),
      "created_at": .string("2026-10-05T00:00:00Z"),
    ])
  }

  /// A client whose REST history always answers `page` (a fourth request fails, ending a loop).
  @MainActor private func connected(page: [Int64]) async throws -> (KithwireChatClient, SocketLog) {
    let body = String(
      decoding: try JSONValue.object([
        "messages": .array(page.map(message)), "has_more": .bool(true),
      ]).data(), as: UTF8.self)
    let session = StubHTTP.session { _ in StubHTTP.requests.count < 4 ? (200, body) : (500, "{}") }
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, session: session
    ) { "token" }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    await client.replayTask?.value
    return (client, log)
  }

  private func syncResponse(_ ids: [Int64]) -> JSONValue {
    .object([
      "type": .string("sync.response"), "channel_id": .string(channel),
      "messages": .array(ids.map(message)), "has_more": .bool(true),
    ])
  }

  @MainActor func testAPageThatDoesNotAdvanceEndsTheCatchUp() async throws {
    let (client, log) = try await connected(page: [5])
    defer { client.disconnect() }
    log.last.deliver(syncResponse([5]))
    try await awaitCondition("catch-up started") { !StubHTTP.requests.isEmpty }
    for work in client.syncWork { await work.value }
    XCTAssertEqual(StubHTTP.requests.count, 1)
  }

  @MainActor func testASyncPageNotPastTheRequestedCursorAsksForNothingMore() async throws {
    let (client, log) = try await connected(page: [3])
    defer { client.disconnect() }
    client.transport.newBackoff = { Backoff(base: 0) }
    var seen = message(10).object
    seen["type"] = .string("message.new")
    seen["msg_type"] = .string("text")
    log.last.deliver(.object(seen))
    let messages = client.messages(channelId: channel)
    try await awaitCondition("message 10") { !messages.messages.isEmpty }
    log.last.fail(code: 1006)
    try await awaitCondition("reconnected") { log.sockets.count == 2 }
    await client.replayTask?.value
    let asked = log.last.sent.first { $0["type"].string == "sync.request" }
    XCTAssertEqual(asked?["channels"].array.first?["last_msg_id"].int, 10)
    log.last.deliver(syncResponse([3]))
    try await awaitCondition("page applied") { messages.messages.contains { $0.id == 3 } }
    for work in client.syncWork { await work.value }
    XCTAssertEqual(StubHTTP.requests.count, 0)
  }
}
