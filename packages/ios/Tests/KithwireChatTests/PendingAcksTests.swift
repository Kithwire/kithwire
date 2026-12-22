import XCTest

@testable import KithwireChat

final class PendingAcksTests: XCTestCase {
  @MainActor func testAnOlderTimerNeverSettlesARearmedEntry() async throws {
    let time = ManualClock()
    let acks = PendingAcks(timeout: { 5 }, clock: { time.clock }, settled: { _ in })
    let frame = JSONValue.object(["type": .string("message.send"), "ref": .string("r")])
    var outcome: Result<JSONValue, Error>?
    Task {
      outcome = await Task { @MainActor in
        try await withCheckedThrowingContinuation { acks.add(frame, $0) }
      }.result
    }
    try await awaitCondition("entry") { acks.refs == ["r"] }
    acks.arm("r")
    try await awaitCondition("first timer asleep") { time.sleeping == 1 }
    time.advance(by: 5)
    acks.arm("r")
    for _ in 0..<10 { await Task.yield() }
    XCTAssertNil(outcome)
    time.advance(by: 5)
    try await awaitCondition("second timer") { outcome != nil }
    XCTAssertThrowsError(try outcome?.get())
  }
}
