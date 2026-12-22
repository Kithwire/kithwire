import XCTest

@testable import KithwireChat

final class ReconnectTests: XCTestCase {
  private let channel = "aaaaaaaa-0000-4000-8000-000000000001"

  @MainActor func testASocketLostDuringReplayLeavesQueuedSendsQueued() async throws {
    let time = ManualClock()
    let storage = MemoryStorage()
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, storage: storage
    ) { "token" }
    defer { client.disconnect() }
    client.clock = time.clock
    client.transport.clock = time.clock
    client.transport.newBackoff = { Backoff(base: 60, unit: { 1 }) }
    var first = true
    let log = ScriptedSocket.install(client) { socket in
      if first { socket.holds = { $0["type"].string == "sync.request" } }
      first = false
    }
    let pending = client.sendMessage(channelId: channel, content: "durable")
    try await client.connect(userId: "alice")
    XCTAssertEqual(storedSendContents(storage), ["durable"])
    try await awaitCondition("sync in flight") { log.last.holding }
    log.last.fail(code: 1006)
    try await awaitCondition("reconnect wait") {
      client.connectionState == .reconnecting && time.sleeping == 1
    }
    let stale = client.replayTask
    log.last.releaseHeld()
    await stale?.value
    // Past the acknowledgement timeout and the reconnect wait: the second socket must replay.
    time.advance(by: 100)
    try await awaitCondition("second socket") { log.sockets.count == 2 }
    try await awaitCondition("replay") {
      log.sockets[1].sent.contains { $0["type"].string == "message.send" }
    }
    XCTAssertEqual(storedSendContents(storage), ["durable"])
    pending.task.cancel()
  }

  @MainActor func testADiscardedClientStopsReconnectingAndClosesItsSocket() async throws {
    var calls = 0
    var client: KithwireChatClient? = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!
    ) {
      calls += 1
      return "token"
    }
    let log = ScriptedSocket.install(client!)
    try await client!.connect(userId: "alice")
    await client!.replayTask?.value
    weak var discarded = client
    client = nil
    XCTAssertNil(discarded)
    try await awaitCondition("socket closed") { log.last.closed }
    XCTAssertEqual(calls, 1)
    XCTAssertEqual(log.sockets.count, 1)
  }

  @MainActor func testAClosedClientDisconnectsAndCannotConnectAgain() async throws {
    let client = KithwireChatClient(baseURL: URL(string: "https://example.invalid")!) { "token" }
    let log = ScriptedSocket.install(client)
    try await client.connect(userId: "alice")
    client.close()
    XCTAssertTrue(log.last.closed)
    XCTAssertEqual(client.connectionState, .disconnected)
    do {
      try await client.connect(userId: "alice")
      XCTFail("Expected a closed client to refuse connect")
    } catch { XCTAssertEqual((error as? KithwireError)?.message, "Client is closed") }
    XCTAssertEqual(log.sockets.count, 1)
  }
}
