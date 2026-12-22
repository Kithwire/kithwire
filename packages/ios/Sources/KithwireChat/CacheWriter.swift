import Foundation

/// Coalesces cache writes for live frames: a channel is written `delay` after the first change
/// since its last write, so a burst of messages costs one write.
@MainActor final class CacheWriter {
  static let delay: TimeInterval = 0.25
  private var scheduled: [String: Task<Void, Never>] = [:]
  private let clock: () -> KithwireClock
  private let write: (String) -> Void

  init(clock: @escaping () -> KithwireClock, write: @escaping (String) -> Void) {
    self.clock = clock
    self.write = write
  }

  func schedule(_ channel: String) {
    guard scheduled[channel] == nil else { return }
    let clock = clock()
    let deadline = clock.now() + Self.delay
    scheduled[channel] = Task { [weak self] in
      do { try await clock.sleep(deadline) } catch { return }
      guard let self, self.scheduled.removeValue(forKey: channel) != nil else { return }
      self.write(channel)
    }
  }

  /// Writes every scheduled channel now; for when the connection ends.
  func flush() {
    let channels = Array(scheduled.keys)
    discard()
    channels.forEach(write)
  }

  /// Forgets scheduled writes, for when the cache has been cleared.
  func discard() {
    for task in scheduled.values { task.cancel() }
    scheduled.removeAll()
  }
}
