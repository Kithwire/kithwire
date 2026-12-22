import Foundation

/// Exponential backoff with full jitter: each wait is uniform between zero and a ceiling that
/// starts at `base`, doubles per attempt and stops at `cap` (docs/protocol.md), so clients
/// dropped together do not reconnect together.
struct Backoff {
  private let base: TimeInterval
  private let cap: TimeInterval
  private let unit: () -> Double
  private var ceiling: TimeInterval

  /// `unit` returns a uniform value in 0...1.
  init(
    base: TimeInterval, cap: TimeInterval = 30,
    unit: @escaping () -> Double = { Double.random(in: 0...1) }
  ) {
    self.base = base
    self.cap = cap
    self.unit = unit
    ceiling = base
  }

  mutating func next() -> TimeInterval {
    let wait = ceiling * unit()
    ceiling = min(ceiling * 2, cap)
    return wait
  }

  mutating func reset() { ceiling = base }
}
