import Foundation

/// The time timers run on; tests substitute a manual clock instead of sleeping.
struct KithwireClock {
  /// Seconds on a monotonic scale.
  var now: @MainActor () -> TimeInterval
  /// Returns once `now()` reaches the deadline; throws CancellationError when cancelled.
  var sleep: @MainActor (_ until: TimeInterval) async throws -> Void

  static let system = KithwireClock(
    now: { ProcessInfo.processInfo.systemUptime },
    sleep: { until in
      let wait = until - ProcessInfo.processInfo.systemUptime
      if wait > 0 { try await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000)) }
    })

  /// Sleeps for `duration` from now.
  @MainActor func sleep(for duration: TimeInterval) async throws {
    try await sleep(now() + duration)
  }
}
