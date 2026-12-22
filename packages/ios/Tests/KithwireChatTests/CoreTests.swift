import XCTest

@testable import KithwireChat

final class CoreTests: XCTestCase {
  func testEmbeddedUserProfileUsesCamelCase() {
    let profile = UserInfo(
      wire: .object([
        "userId": .string("alice"), "nickname": .string("Alice"),
        "profileUrl": .string("https://example.com/alice.png"),
      ]))
    XCTAssertEqual(profile.userId, "alice")
    XCTAssertEqual(profile.profileURL?.absoluteString, "https://example.com/alice.png")
  }
  func testLosslessIdentifiers() throws {
    let v = try JSONValue.parse(Data("{\"id\":9223372036854775806}".utf8))
    XCTAssertEqual(v["id"].int, 9_223_372_036_854_775_806)
    XCTAssertEqual(try JSONValue.parse(v.data()), v)
  }
  @MainActor func testRenderingCanCoalesceHistoryWithoutDroppingPublicUpdates() async {
    let collection = MessageCollection()
    var ui = collection.updates(bufferingPolicy: .bufferingNewest(1)).makeAsyncIterator()
    var all = collection.updates().makeAsyncIterator()
    for id in 1...3 {
      var message = Message(channelId: "c", senderId: "alice", content: "Message \(id)")
      message.id = Int64(id)
      collection.upsert(message)
    }
    let latest = await ui.next()
    XCTAssertEqual(latest?.map(\.id), [1, 2, 3])
    for count in 0...3 {
      let snapshot = await all.next()
      XCTAssertEqual(snapshot?.count, count)
    }
  }
  @MainActor func testStreamOwnershipAndReplacement() async {
    let c = MessageCollection()
    let id = UUID().uuidString
    func frame(_ sender: String, _ type: String = "stream.updated") -> JSONValue {
      .object([
        "type": .string(type), "channel_id": .string("channel"), "stream_id": .string(id),
        "sender_id": .string(sender), "kind": .string("text"), "text": .string(sender),
      ])
    }
    c.apply(frame("alice"))
    c.apply(frame("bob"))
    XCTAssertEqual(c.messages.first?.content, "alice")
    c.apply(frame("bob", "stream.ended"))
    XCTAssertEqual(c.messages.count, 1)
    var m = Message(channelId: "channel", senderId: "alice", content: "final", clientMsgId: id)
    m.id = 12
    c.upsert(m)
    c.apply(frame("alice"))
    XCTAssertEqual(c.messages, [m])
    c.clearStreams()
    XCTAssertEqual(c.messages, [m])
  }
  @MainActor func testQueueSurvivesRestart() async throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: dir) }
    let storage = try FileCacheStorage(directory: dir)
    func queue() -> OfflineQueue {
      let queue = OfflineQueue(
        storage: storage, now: { 1 }, lifetime: { 1_000 }, reportError: { XCTFail("\($0)") })
      queue.open(testScope("alice"))
      return queue
    }
    let first = queue()
    let f = sendFrame("hello", channel: "aaaaaaaa-0000-4000-8000-000000000001")
    try first.enqueue(f)
    try first.enqueue(f)
    XCTAssertEqual(queue().frames, [f])
    XCTAssertThrowsError(try first.enqueue(.object(["type": .string("stream.update")])))
    first.remove(f)
    XCTAssertTrue(queue().frames.isEmpty)
  }

  func testChannelCapabilitiesKeepOnlyStrings() {
    let channel = Channel(
      wire: .object([
        "id": .string("c"),
        "my_capabilities": .array([.object([:]), .integer(1), .string("message.send")]),
      ]))
    XCTAssertEqual(channel.myCapabilities, ["message.send"])
  }
}
