import Foundation

/// Frames waiting for their acknowledgement by `ref`, each with a timeout armed while connected.
/// `settled` runs for every entry that completes, so a settled send can leave the durable queue.
@MainActor final class PendingAcks {
  private struct Entry {
    let frame: JSONValue
    let continuation: CheckedContinuation<JSONValue, Error>
    var timer: Task<Void, Never>?
    /// Identifies the arming whose timer may settle the entry; re-arming retires older timers.
    var arming: UUID?
  }
  private var entries: [String: Entry] = [:]
  private let timeout: () -> TimeInterval
  private let clock: () -> KithwireClock
  private let settled: (JSONValue) -> Void

  init(
    timeout: @escaping () -> TimeInterval, clock: @escaping () -> KithwireClock,
    settled: @escaping (JSONValue) -> Void
  ) {
    self.timeout = timeout
    self.clock = clock
    self.settled = settled
  }

  var refs: [String] { Array(entries.keys) }

  func add(_ frame: JSONValue, _ continuation: CheckedContinuation<JSONValue, Error>) {
    entries[frame["ref"].string] = Entry(frame: frame, continuation: continuation)
  }

  func frame(_ ref: String) -> JSONValue? { entries[ref]?.frame }

  func arm(_ ref: String) {
    guard entries[ref] != nil else { return }
    entries[ref]?.timer?.cancel()
    let arming = UUID()
    let clock = clock()
    let deadline = clock.now() + timeout()
    entries[ref]?.arming = arming
    // A timer whose sleep already ended still runs after cancel(): it checks it is current.
    entries[ref]?.timer = Task { [weak self] in
      do { try await clock.sleep(deadline) } catch { return }
      guard let self, self.entries[ref]?.arming == arming else { return }
      self.finish(ref, .failure(KithwireError(0, "Acknowledgement timed out")))
    }
  }

  func armAll() { for ref in refs { arm(ref) } }

  func finish(_ ref: String, _ result: Result<JSONValue, Error>) {
    guard let entry = entries.removeValue(forKey: ref) else { return }
    entry.timer?.cancel()
    settled(entry.frame)
    entry.continuation.resume(with: result)
  }

  func finishWhere(_ result: Result<JSONValue, Error>, _ matches: (JSONValue) -> Bool) {
    for (ref, entry) in entries where matches(entry.frame) { finish(ref, result) }
  }

  func finishAll(_ result: Result<JSONValue, Error>) { finishWhere(result) { _ in true } }

  /// Fails every entry with `error` without settling it: a session that ends gives its sends up,
  /// and the durable queue decides which of them leave storage.
  func rejectAll(_ error: Error) {
    let all = entries
    entries = [:]
    for entry in all.values {
      entry.timer?.cancel()
      entry.continuation.resume(throwing: error)
    }
  }

  /// Timers stop; sends wait for the next connection and every other request fails.
  func connectionLost() {
    for ref in refs {
      entries[ref]?.timer?.cancel()
      entries[ref]?.arming = nil
    }
    finishWhere(.failure(KithwireError(0, "Connection lost"))) {
      $0["type"].string != "message.send"
    }
  }
}
