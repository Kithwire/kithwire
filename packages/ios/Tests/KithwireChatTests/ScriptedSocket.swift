import XCTest

@testable import KithwireChat

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// An in-process WebSocket for transport tests: frames are delivered with `deliver`, sends are
/// recorded (or refused while `accepts` is false) and closing fails the pending receive.
@MainActor final class ScriptedSocket: WebSocketConnection {
  private var inbox: [Result<URLSessionWebSocketTask.Message, Error>] = []
  private var waiter: CheckedContinuation<URLSessionWebSocketTask.Message, Error>?
  var sent: [JSONValue] = []
  var accepts = true
  var closeCode = 0
  var closeReason: Data?
  var httpStatus: Int?
  private(set) var closed = false

  func receive() async throws -> URLSessionWebSocketTask.Message {
    if !inbox.isEmpty { return try inbox.removeFirst().get() }
    return try await withCheckedThrowingContinuation { waiter = $0 }
  }
  /// Frames for which `holds` is true wait in `send` until `releaseHeld()`.
  var holds: (JSONValue) -> Bool = { _ in false }
  private var held: [CheckedContinuation<Void, Never>] = []
  var holding: Bool { !held.isEmpty }

  func send(_ data: Data) async throws {
    guard accepts, !closed else { throw URLError(.networkConnectionLost) }
    let frame = try JSONValue.parse(data)
    if holds(frame) { await withCheckedContinuation { held.append($0) } }
    sent.append(frame)
  }
  func releaseHeld() {
    let waiting = held
    held = []
    for continuation in waiting { continuation.resume() }
  }
  func close(_ code: URLSessionWebSocketTask.CloseCode) {
    closed = true
    push(.failure(URLError(.cancelled)))
  }
  /// Whether pings are answered; `pings` counts the pings sent.
  var answersPings = true
  private(set) var pings = 0
  func ping(_ pong: @escaping @Sendable (Error?) -> Void) {
    pings += 1
    if answersPings { pong(nil) }
  }
  var abort: @Sendable () -> Void {
    { [weak self] in Task { @MainActor in self?.close(.goingAway) } }
  }

  func deliver(_ frame: JSONValue) {
    deliver(text: String(decoding: try! frame.data(), as: UTF8.self))
  }
  func deliver(text: String) { push(.success(.string(text))) }
  /// The peer closes with `code` and `reason`.
  func fail(code: Int, reason: String = "") {
    closeCode = code
    closeReason = Data(reason.utf8)
    push(.failure(URLError(.networkConnectionLost)))
  }
  private func push(_ item: Result<URLSessionWebSocketTask.Message, Error>) {
    if let waiter {
      self.waiter = nil
      waiter.resume(with: item)
    } else {
      inbox.append(item)
    }
  }

  /// Makes `client` open scripted sockets that are established at once and have already
  /// received `preload`; returns the list the sockets are appended to.
  static func install(
    _ client: KithwireChatClient, preload: [JSONValue] = [],
    configure: @escaping (ScriptedSocket) -> Void = { _ in }
  ) -> SocketLog {
    let log = SocketLog()
    client.transport.openSocket = { _, _ in
      let socket = ScriptedSocket()
      configure(socket)
      log.sockets.append(socket)
      socket.deliver(established())
      for frame in preload { socket.deliver(frame) }
      return socket
    }
    return log
  }
}

@MainActor final class SocketLog {
  var sockets: [ScriptedSocket] = []
  var last: ScriptedSocket { sockets.last! }
}

/// Polls `condition` on the main actor until it holds; fails after five seconds.
@MainActor func awaitCondition(
  _ message: String = "condition", file: StaticString = #filePath, line: UInt = #line,
  _ condition: () -> Bool
) async throws {
  let deadline = Date().addingTimeInterval(5)
  while !condition() {
    guard Date() < deadline else {
      XCTFail("Timed out waiting for \(message)", file: file, line: line)
      throw KithwireError(0, "Timed out waiting for \(message)")
    }
    try await Task.sleep(nanoseconds: 2_000_000)
  }
}

/// A clock tests advance by hand; sleepers whose deadline is reached resume in deadline order.
@MainActor final class ManualClock {
  private(set) var now: TimeInterval = 0
  private var sleepers:
    [UUID: (until: TimeInterval, continuation: CheckedContinuation<Void, Error>)] =
      [:]
  var sleeping: Int { sleepers.count }

  var clock: KithwireClock {
    KithwireClock(now: { self.now }, sleep: { until in try await self.sleep(until: until) })
  }

  func sleep(until: TimeInterval) async throws {
    if until <= now { return }
    let id = UUID()
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation {
        (continuation: CheckedContinuation<Void, Error>) in
        if Task.isCancelled {
          continuation.resume(throwing: CancellationError())
        } else {
          sleepers[id] = (until, continuation)
        }
      }
    } onCancel: {
      Task { @MainActor in
        self.sleepers.removeValue(forKey: id)?.continuation.resume(throwing: CancellationError())
      }
    }
  }

  func advance(by duration: TimeInterval) {
    now += duration
    let due = sleepers.filter { $0.value.until <= now }.sorted { $0.value.until < $1.value.until }
    for (id, sleeper) in due {
      sleepers.removeValue(forKey: id)
      sleeper.continuation.resume()
    }
  }
}

/// A valid connection.established frame (the decoder refuses one without its fields).
func established() -> JSONValue {
  .object([
    "type": .string("connection.established"), "user_id": .string("fixture-user"),
    "connected_at": .string("2026-10-05T00:00:00Z"),
  ])
}
