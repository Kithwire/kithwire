import XCTest

@testable import KithwireChat

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

final class RestRequestTests: XCTestCase {
  @MainActor func testRemoveParticipantEncodesTheUserIdAsOnePathSegment() async throws {
    let session = StubHTTP.session { _ in (204, "") }
    defer { session.invalidateAndCancel() }
    let client = KithwireChatClient(
      baseURL: URL(string: "https://example.invalid/api")!, session: session
    ) {
      "token"
    }
    try await client.removeParticipant("channel", userId: "a+b@x.com/ c")
    XCTAssertEqual(
      StubHTTP.requests.map {
        URLComponents(url: $0.url!, resolvingAgainstBaseURL: false)!.percentEncodedPath
      },
      ["/api/channels/channel/participants/a+b@x.com%2F%20c"])
  }

  @MainActor func testSuccessfulResponsesThatAreNotMessagePagesFailAndKeepCachedHistory()
    async throws
  {
    let channel = "aaaaaaaa-0000-4000-8000-000000000001"
    for body in ["<html>Captive portal</html>", #"{"has_more":false}"#] {
      let session = StubHTTP.session { _ in (200, body) }
      defer { session.invalidateAndCancel() }
      let storage = MemoryStorage()
      var cached = Message(channelId: channel, senderId: "alice", content: "saved")
      cached.id = 1
      try MessageCache(storage: storage).save(channel, messages: [cached])
      let client = KithwireChatClient(
        baseURL: URL(string: "https://example.invalid")!, storage: storage, session: session
      ) { "token" }
      do {
        _ = try await client.getMessages(channel)
        XCTFail("Expected an invalid page failure for \(body)")
      } catch { XCTAssertEqual((error as? KithwireError)?.code, 5000, body) }
      XCTAssertEqual(client.messages(channelId: channel).messages.map(\.id), [1])
      XCTAssertEqual(try MessageCache(storage: storage).load(channel).map(\.id), [1])
    }
  }

  @MainActor func testChannelCapabilitiesOutsideClientActionsFailTheRead() async throws {
    for (capabilities, valid) in [
      (#"["message.send","member.leave"]"#, true), (#"["message.send","message.pin"]"#, false),
      (#"["message.send",1]"#, false),
    ] {
      let session = StubHTTP.session { _ in (200, #"{"id":"c","my_capabilities":\#(capabilities)}"#)
      }
      defer { session.invalidateAndCancel() }
      let client = KithwireChatClient(
        baseURL: URL(string: "https://example.invalid")!, session: session
      ) {
        "token"
      }
      do {
        let channel = try await client.getChannel("c")
        XCTAssertTrue(valid, capabilities)
        XCTAssertEqual(channel.myCapabilities, ["message.send", "member.leave"])
      } catch {
        XCTAssertFalse(valid, capabilities)
        XCTAssertEqual((error as? KithwireError)?.code, 5000)
      }
    }
  }

  func testANullCustomTypeIsAbsent() throws {
    let message = Message(
      wire: try JSONValue.parse(Data(#"{"id":1,"custom_type":null,"content":"x"}"#.utf8)))
    XCTAssertNil(message.customType)
  }
}
