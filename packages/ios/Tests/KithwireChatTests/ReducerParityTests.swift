import XCTest

@testable import KithwireChat

/// Cases of core collection/message-reducer.ts the conformance vectors do not cover.
final class ReducerParityTests: XCTestCase {
  private func message(
    _ id: Int64, sender: String = "alice", clientMsgId: String? = nil, deleted: Bool = false,
    status: SendingStatus = .sent
  ) -> Message {
    var m = Message(
      channelId: "c", senderId: sender, content: "m\(id)",
      clientMsgId: clientMsgId ?? "client-\(id)")
    m.id = id
    m.isDeleted = deleted
    m.createdAt = "2026-10-05T00:00:00Z"
    m.updatedAt = "2026-10-05T00:00:00Z"
    m.sendingStatus = status
    return m
  }
  private func pending(_ clientMsgId: String, sender: String = "alice") -> Message {
    message(0, sender: sender, clientMsgId: clientMsgId, status: .pending)
  }
  @MainActor private func ids(_ c: MessageCollection) -> [String] {
    c.messages.map { "\($0.id):\($0.clientMsgId)" }
  }

  @MainActor func testAnAckConfirmsWithUpdatedAtEqualToCreatedAtAndReSorts() async {
    let c = MessageCollection()
    c.upsert(pending("a"))
    c.upsert(message(5))
    c.ack("a", id: 3, createdAt: "2026-10-05T01:00:00Z")
    XCTAssertEqual(ids(c), ["3:a", "5:client-5"])
    XCTAssertEqual(c.messages.first?.updatedAt, "2026-10-05T01:00:00Z")
  }

  @MainActor func testConfirmedMessagesAscendByIdWithUnconfirmedAfter() async {
    let c = MessageCollection()
    c.upsert(pending("p1"))
    c.upsert(message(9))
    c.upsert(pending("p2"))
    c.upsert(message(4))
    XCTAssertEqual(ids(c), ["4:client-4", "9:client-9", "0:p1", "0:p2"])
  }

  @MainActor func testOnlyTheSameSenderConfirmsAPendingSend() async {
    let c = MessageCollection()
    c.upsert(pending("shared"))
    c.upsert(message(7, sender: "mallory", clientMsgId: "shared"))
    XCTAssertEqual(ids(c), ["7:shared", "0:shared"])
    c.upsert(message(8, sender: "alice", clientMsgId: "shared"))
    XCTAssertEqual(ids(c), ["7:shared", "8:shared"])
  }

  @MainActor func testTombstonesAreDroppedFromEveryInput() async {
    let c = MessageCollection()
    c.set([message(1), message(2, deleted: true)])
    c.upsert(message(3, deleted: true))
    c.upsert(message(4, deleted: true), reconcile: true)
    let snapshot = c.beginLatestRefresh()
    c.reconcileLatest([message(1), message(5, deleted: true)], hasMore: false, snapshot: snapshot)
    XCTAssertEqual(c.messages.map(\.id), [1])
  }

  @MainActor func testARetriedSendNeverReplacesTheConfirmedMessage() async {
    let c = MessageCollection()
    c.upsert(message(6, clientMsgId: "sent"))
    c.upsert(pending("sent"), reconcile: true)
    XCTAssertEqual(ids(c), ["6:sent", "0:sent"])
    c.status("sent", .failed)
    XCTAssertEqual(c.messages.last?.sendingStatus, .failed)
  }
}
