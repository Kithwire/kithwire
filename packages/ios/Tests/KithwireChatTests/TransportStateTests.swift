import XCTest

@testable import KithwireChat

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

final class TransportStateTests: XCTestCase {
  @MainActor func testAFailedFirstConnectReconnectsAndAProviderRefusalStopsForGood() async throws {
    var calls = 0
    let transport = WebSocketTransport(
      http: HttpClient(baseURL: URL(string: "https://example.invalid")!) {
        calls += 1
        if calls == 1 { throw URLError(.notConnectedToInternet) }
        throw KithwireError(4001, "Session denied")
      })
    transport.newBackoff = { Backoff(base: 0) }
    var states: [ConnectionState] = []
    transport.onState = { states.append($0) }
    defer { transport.disconnect() }
    transport.connect()
    try await awaitCondition("unauthorized") { transport.state == .unauthorized }
    XCTAssertEqual(states, [.connecting, .reconnecting, .unauthorized])
    XCTAssertFalse(transport.isRunning)
    XCTAssertEqual(calls, 2)
    // Every change is a row of the table.
    let pairs = zip([ConnectionState.disconnected] + states, states)
    XCTAssertTrue(
      pairs.allSatisfy { from, to in
        ConnectionEvent.allCases.contains { nextConnectionState(from, $0) == to }
      })
  }

  @MainActor func testARestRefusalLeavesTheClientUnauthorizedWithoutASocket() async throws {
    let client = KithwireChatClient(baseURL: URL(string: "https://example.invalid")!) {
      throw KithwireError(4001, "Session denied")
    }
    do {
      _ = try await client.getChannel("c")
      XCTFail("Expected the refusal")
    } catch {}
    XCTAssertEqual(client.connectionState, .unauthorized)
    XCTAssertEqual(client.transport.state, .disconnected)
  }

  /// Cancelling a task runs its cancellation handlers at once, on the cancelling thread. One that
  /// reaches the stopper again (as its owner's teardown does) must not find the lock still held.
  func testStoppingRunsTheLoopsCancellationHandlersOutsideItsLock() {
    let stopper = LoopStopper()
    let waiting = DispatchSemaphore(value: 0)
    let stopped = DispatchSemaphore(value: 0)
    let loop = Task {
      await withTaskCancellationHandler {
        waiting.signal()
        try? await Task.sleep(nanoseconds: 30_000_000_000)
      } onCancel: {
        stopper.track(abortSocket: nil)
      }
    }
    stopper.track(loop: loop)
    XCTAssertEqual(waiting.wait(timeout: .now() + 5), .success)
    Thread.detachNewThread {
      stopper.stop()
      stopped.signal()
    }
    XCTAssertEqual(stopped.wait(timeout: .now() + 5), .success, "stop() never returned")
    loop.cancel()
  }
}
