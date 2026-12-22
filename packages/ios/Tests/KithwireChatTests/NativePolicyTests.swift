import XCTest

@testable import KithwireChat

final class NativePolicyTests: XCTestCase {
  private let complete =
    "{\"uploadExtensions\":[\"pdf\"],"
    + PolicyKey.allCases.map { "\"\($0.rawValue)\":7" }.joined(separator: ",") + "}"

  func testGeneratedPolicyResolvesEveryKey() {
    for key in PolicyKey.allCases { XCTAssertGreaterThan(NativePolicy.current.number(key), 0) }
    XCTAssertTrue(NativePolicy.current.uploadExtensions.contains("pdf"))
  }

  func testPolicyMissingOrMistypingAKeyFailsToLoad() throws {
    XCTAssertEqual(try NativePolicy.parse(Data(complete.utf8)).number(.streamRateLimit), 7)
    for broken in [
      complete.replacingOccurrences(of: "\"streamRateLimit\":7", with: "\"streamRatelimit\":7"),
      complete.replacingOccurrences(of: "\"fileBytes\":7", with: "\"fileBytes\":\"7\""),
      complete.replacingOccurrences(of: "\"videoBytes\":7", with: "\"videoBytes\":0"),
      complete.replacingOccurrences(of: "[\"pdf\"]", with: "[1]"),
    ] {
      XCTAssertThrowsError(try NativePolicy.parse(Data(broken.utf8)), broken)
    }
  }
}
