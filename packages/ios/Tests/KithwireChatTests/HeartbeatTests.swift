import XCTest

@testable import KithwireChat

final class HeartbeatTests: XCTestCase {
  @MainActor private func client(answersPings: Bool) async throws -> (
    KithwireChatClient, SocketLog, ManualClock
  ) {
    let time = ManualClock()
    let client = KithwireChatClient(baseURL: URL(string: "https://example.invalid")!) { "token" }
    client.transport.clock = time.clock
    client.transport.newBackoff = { Backoff(base: 0) }
    let log = ScriptedSocket.install(client) { $0.answersPings = answersPings }
    try await client.connect(userId: "alice")
    return (client, log, time)
  }

  @MainActor func testAConnectionThatStopsAnsweringPingsIsReplaced() async throws {
    let (client, log, time) = try await client(answersPings: false)
    defer { client.disconnect() }
    try await awaitCondition("first ping scheduled") { time.sleeping == 1 }
    time.advance(by: 15)
    try await awaitCondition("first ping") { log.last.pings == 1 && time.sleeping == 1 }
    time.advance(by: 15)
    try await awaitCondition("replacement socket") {
      log.sockets.count == 2 && client.connectionState == .connected
    }
    XCTAssertTrue(log.sockets[0].closed)
  }

  @MainActor func testAConnectionThatAnswersPingsIsKept() async throws {
    let (client, log, time) = try await client(answersPings: true)
    defer { client.disconnect() }
    for round in 1...3 {
      try await awaitCondition("ping \(round) scheduled") { time.sleeping == 1 }
      time.advance(by: 15)
      try await awaitCondition("ping \(round)") { log.last.pings == round }
    }
    XCTAssertEqual(log.sockets.count, 1)
    XCTAssertFalse(log.last.closed)
  }
}
