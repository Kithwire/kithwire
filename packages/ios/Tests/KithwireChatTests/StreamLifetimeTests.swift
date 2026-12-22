import XCTest

@testable import KithwireChat

final class StreamLifetimeTests: XCTestCase {
  private func update(
    _ id: String = "stream", sender: String = "agent", kind: String = "text",
    text: String = "working"
  ) -> JSONValue {
    .object([
      "type": .string("stream.updated"), "channel_id": .string("channel"),
      "stream_id": .string(id), "sender_id": .string(sender), "kind": .string(kind),
      "text": .string(text),
    ])
  }
  /// A collection on a manual clock, and a step that advances it and lets due timers run.
  @MainActor private func collection(idle: TimeInterval) -> (
    MessageCollection, (TimeInterval) async -> Void
  ) {
    let time = ManualClock()
    let collection = MessageCollection()
    collection.clock = time.clock
    collection.streamIdleTimeout = idle
    return (
      collection,
      { seconds in
        await Task.yield()
        time.advance(by: seconds)
        for _ in 0..<5 { await Task.yield() }
      }
    )
  }
  @MainActor func testMissingTerminalExpiresLocallyAndValidUpdatesResetIdleDeadline() async throws {
    let (collection, advance) = collection(idle: 0.25)
    collection.apply(update())
    await advance(0.15)
    collection.apply(update(kind: "reasoning", text: "still thinking"))
    await advance(0.15)
    XCTAssertEqual(collection.messages.first?.content, "working")
    XCTAssertEqual(
      collection.messages.first?.metadata["stream"]?["reasoning"].string, "still thinking")
    await advance(0.1)
    try await awaitCondition("expiry") { collection.messages.isEmpty }
  }
  @MainActor func testInvalidUpdatesAndWrongSenderDoNotExtendReceiverLifetime() async throws {
    for invalid in [
      update(sender: "other"), update(kind: "unknown"),
      update(kind: "activity", text: "[{\"label\":\"bad\",\"status\":\"invalid\"}]"),
    ] {
      let (collection, advance) = collection(idle: 0.2)
      collection.apply(update())
      await advance(0.12)
      collection.apply(invalid)
      await advance(0.12)
      try await awaitCondition("expiry") { collection.messages.isEmpty }
    }
  }
  @MainActor func testTerminalFinalMessageAndDisconnectCleanupPreservePersistedRows() async throws {
    let (collection, advance) = collection(idle: 0.08)
    collection.apply(update("final", kind: "reasoning", text: "thinking"))
    XCTAssertTrue(collection.messages.first?.isStream == true)
    var final = Message(
      channelId: "channel", senderId: "agent", content: "complete", clientMsgId: "final")
    final.id = 10
    collection.upsert(final, reconcile: true)
    collection.apply(update("ended"))
    collection.apply(
      .object([
        "type": .string("stream.ended"), "stream_id": .string("ended"),
        "sender_id": .string("other"),
      ]))
    XCTAssertTrue(collection.messages.contains { $0.clientMsgId == "ended" })
    collection.apply(
      .object([
        "type": .string("stream.ended"), "stream_id": .string("ended"),
        "sender_id": .string("agent"),
      ]))
    collection.apply(update("ack"))
    // An acknowledgement confirms this client's own sends, never a Stream placeholder.
    collection.ack("ack", id: 11, createdAt: "now")
    collection.apply(update("disconnect"))
    collection.clearStreams()
    await advance(0.16)
    XCTAssertEqual(collection.messages.map(\.id), [10])
    XCTAssertEqual(collection.messages.first?.content, "complete")
    XCTAssertFalse(collection.messages.contains { $0.isStream })
  }
  @MainActor func testCollectionReleaseCancelsReceiverTimer() async throws {
    let time = ManualClock()
    var collection: MessageCollection? = MessageCollection()
    weak var released = collection
    collection?.clock = time.clock
    collection?.streamIdleTimeout = 0.05
    collection?.apply(update())
    collection = nil
    XCTAssertNil(released)
    time.advance(by: 1)
    await Task.yield()
    XCTAssertNil(released)
  }
  @MainActor func testActivityItemsWithoutAnIdAreRejectedLikeTheSenderRejectsThem() async throws {
    let withoutId = #"[{"label":"Search","status":"running"}]"#
    let collection = MessageCollection()
    collection.apply(update(kind: "activity", text: withoutId))
    XCTAssertTrue(collection.messages.isEmpty)
    collection.apply(
      update(kind: "activity", text: #"[{"id":"1","label":"Search","status":"done"}]"#))
    XCTAssertEqual(collection.messages.count, 1)
    let client = KithwireChatClient(baseURL: URL(string: "https://example.invalid")!) { "token" }
    XCTAssertThrowsError(
      try client.streamMessage(
        "channel", streamId: "cccccccc-0000-4000-8000-000000000003", kind: .activity,
        text: withoutId))
  }
}
