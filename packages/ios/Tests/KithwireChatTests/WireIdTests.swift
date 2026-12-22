import XCTest

@testable import KithwireChat

final class WireIdTests: XCTestCase {
  private func decodes(_ id: JSONValue) -> Bool {
    if case .frame = ServerFrameDecoder.decode(
      .object(["type": .string("message.deleted"), "channel_id": .string("c"), "id": id]),
      channelScoped: true)
    {
      return true
    }
    return false
  }

  func testIdsAreExactlyWhatTheGatewayEmits() {
    let accepted: [JSONValue] = [
      .integer(1), .integer(9_007_199_254_740_991), .string("1"), .string("999999999999999"),
    ]
    let refused: [JSONValue] = [
      .integer(0), .integer(-3), .integer(9_007_199_254_740_992), .number(1.5), .string("0"),
      .string("007"), .string("+7"), .string("1e3"), .string("9007199254740991"), .bool(true),
    ]
    XCTAssertEqual(accepted.map(decodes), accepted.map { _ in true })
    XCTAssertEqual(refused.map(decodes), refused.map { _ in false })
  }

  func testARestPageWithAnIdTheGatewayNeverSendsIsRefused() {
    let page = JSONValue.object([
      "messages": .array([.object(["id": .string("007"), "client_msg_id": .string("x")])])
    ])
    XCTAssertThrowsError(try MessagePage(wire: page)) {
      XCTAssertEqual(($0 as? KithwireError)?.code, 5000)
    }
  }
}
