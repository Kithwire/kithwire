import XCTest

@testable import KithwireChat

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

final class PushTests: XCTestCase {
  func testReadsEveryPushAsTheOtherSDKsDo() throws {
    let vectors = try JSONValue.parse(
      Data(contentsOf: Bundle.module.url(forResource: "fixtures", withExtension: "json")!))[
        "pushes"
      ].array
    XCTAssertEqual(vectors.count, 12)
    for vector in vectors {
      let name = vector["name"].string
      let push = KithwirePush(userInfo: [
        "kithwire": vector["kithwire"].string, "gcm.message_id": "1",
      ])
      let expected = vector["expected"]
      if expected == .null {
        XCTAssertNil(push, name)
        continue
      }
      XCTAssertEqual(push?.type, expected["type"].string, name)
      XCTAssertEqual(push?.applicationId, expected["applicationId"].string, name)
      XCTAssertEqual(push?.userId, expected["userId"].string, name)
      XCTAssertEqual(push?.title, expected["title"].string, name)
      XCTAssertEqual(push?.body, expected["body"].string, name)
      XCTAssertEqual(push?.channelId ?? "", expected["channelId"].string, name)
      XCTAssertEqual(push?.messageId ?? 0, expected["messageId"].int, name)
      XCTAssertEqual(push?.senderId ?? "", expected["senderId"].string, name)
    }
  }

  func testAPushFromElsewhereIsNotKithwires() {
    XCTAssertNil(KithwirePush(userInfo: [:]))
    XCTAssertNil(KithwirePush(userInfo: ["aps": ["alert": "Sale"], "kithwire": 7]))
  }

  @MainActor func testRegistersAndUnregistersTheDevice() async throws {
    let session = StubHTTP.session { _ in (200, #"{"ok":true}"#) }
    defer { session.invalidateAndCancel() }
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid")!, session: session
    ) { "token" }
    try await client.registerPushDevice(token: "device-1")
    try await client.unregisterPushDevice(token: "device-1")
    // The token is in the body: a URL is logged on the way.
    XCTAssertEqual(
      StubHTTP.requests.map { "\($0.httpMethod ?? "") \($0.url?.absoluteString ?? "")" },
      [
        "POST https://example.invalid/push/devices",
        "POST https://example.invalid/push/devices/unregister",
      ])
  }
}
