import XCTest

@testable import KithwireChat

final class BackoffTests: XCTestCase {
  func testCeilingStartsAtTheBaseDoublesAndStopsAtTheCap() {
    var backoff = Backoff(base: 1, cap: 30, unit: { 1 })
    XCTAssertEqual((0..<7).map { _ in backoff.next() }, [1, 2, 4, 8, 16, 30, 30])
    backoff.reset()
    XCTAssertEqual(backoff.next(), 1)
  }

  func testWaitsAreSpreadBetweenZeroAndTheCeiling() {
    let waits = (0..<200).map { _ in
      var backoff = Backoff(base: 1)
      return backoff.next()
    }
    XCTAssertTrue(waits.allSatisfy { (0...1).contains($0) })
    XCTAssertTrue(waits.contains { $0 < 0.5 } && waits.contains { $0 >= 0.5 })
  }
}
