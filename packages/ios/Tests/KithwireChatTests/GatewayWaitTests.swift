import XCTest

@testable import KithwireChat

// Offline message tasks can intentionally outlive a failed connection. Keep the
// integration phase bounded without changing that SDK contract or awaiting an
// unresponsive task's cancellation when the deadline expires.
@MainActor func awaitGatewayTask<Value>(
  _ task: Task<Value, Error>, phase: String, timeout: TimeInterval = 8,
  diagnostic: () -> String
) async throws -> Value {
  var result: Result<Value, Error>?
  let observer = Task { result = await task.result }
  defer { observer.cancel() }
  let deadline = Date().addingTimeInterval(timeout)
  while result == nil {
    guard Date() < deadline else {
      let failure = KithwireError(
        0, "Gateway phase '\(phase)' timed out after \(timeout)s: \(diagnostic())")
      // Keep the phase in CI output even if disconnect cleanup also rejects a
      // still-running offline request while XCTest records the failure.
      print(failure.message)
      throw failure
    }
    try await Task.sleep(nanoseconds: 10_000_000)
  }
  return try result!.get()
}

final class GatewayWaitTests: XCTestCase {
  @MainActor func testReconnectDeadlineDoesNotWaitForOfflineTaskCancellation() async throws {
    var continuation: CheckedContinuation<Int, Error>?
    let pending = Task<Int, Error> {
      try await withCheckedThrowingContinuation { continuation = $0 }
    }
    while continuation == nil { await Task.yield() }
    defer { continuation?.resume(returning: 7) }
    let start = Date()
    do {
      _ = try await awaitGatewayTask(
        pending, phase: "replay queued message", timeout: 0.05,
        diagnostic: { "Alice=connected, Bob=disconnected" })
      XCTFail("A still-pending offline request must reach its test deadline")
    } catch {
      XCTAssertTrue(error.localizedDescription.contains("replay queued message"))
      XCTAssertTrue(error.localizedDescription.contains("Bob=disconnected"))
      XCTAssertLessThan(Date().timeIntervalSince(start), 1)
      XCTAssertFalse(pending.isCancelled)
    }
  }
  @MainActor func testReconnectDeadlineReturnsAcknowledgementAndPreservesFailure() async throws {
    let acknowledged = Task<Int, Error> { 9 }
    let value = try await awaitGatewayTask(
      acknowledged, phase: "replay", diagnostic: { "connected" })
    XCTAssertEqual(value, 9)
    let rejected = Task<Int, Error> { throw KithwireError.unauthorized }
    do {
      _ = try await awaitGatewayTask(rejected, phase: "replay", diagnostic: { "disconnected" })
      XCTFail("The original acknowledgement error must propagate")
    } catch { XCTAssertEqual((error as? KithwireError)?.code, 4001) }
  }
}
