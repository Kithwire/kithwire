import XCTest

@testable import KithwireChat

final class ConformanceTests: XCTestCase {
  private func fixtures() throws -> JSONValue {
    return try JSONValue.parse(
      Data(contentsOf: Bundle.module.url(forResource: "fixtures", withExtension: "json")!))
  }
  func testTransitionsAndTypes() throws {
    let f = try fixtures()
    for v in f["clientFrames"].array {
      if v["valid"].bool {
        XCTAssertNoThrow(try ProtocolValidation.validate(v["frame"]))
      } else {
        XCTAssertThrowsError(try ProtocolValidation.validate(v["frame"]))
      }
    }
    for v in f["serverFrames"].array {
      XCTAssertNoThrow(try JSONDecoder().decode(ServerFrame.self, from: v.data()))
    }
    for v in f["connection"].array {
      XCTAssertEqual(
        nextConnectionState(ConnectionState(rawValue: v["state"].string)!, v["event"].string)
          .rawValue, v["expected"].string)
    }
    for v in f["sending"].array {
      XCTAssertEqual(
        nextMessageState(SendingStatus(rawValue: v["state"].string)!, v["event"].string).rawValue,
        v["expected"].string)
    }
    for v in f["types"].array {
      XCTAssertEqual(try message(v["message"]).resolvedType, v["expected"].string)
    }
    for v in f["grouping"].array {
      XCTAssertEqual(
        try shouldGroup(message(v["previous"]), message(v["current"])),
        v["expected"]["groupWithPrev"].bool)
    }
    for v in f["normalization"].array {
      XCTAssertEqual(Message(wire: v["raw"]), try message(v["expected"]))
    }
  }
  @MainActor func testEveryReducerVector() async throws {
    for v in try fixtures()["reducers"].array {
      let c = MessageCollection()
      c.set(try v["initial"].array.map(message))
      let a = v["action"]
      switch a["type"].string {
      case "add_pending", "new": c.upsert(try message(a["message"]))
      case "ack": c.ack(a["clientMsgId"].string, id: a["id"].int, createdAt: a["createdAt"].string)
      case "fail": c.status(a["clientMsgId"].string, .failed)
      case "retry": c.status(a["clientMsgId"].string, .pending)
      case "deleted": c.remove(a["id"].int)
      case "set": c.set(try a["messages"].array.map(message))
      case "prepend", "reconcile":
        for m in try a["messages"].array.map(message) {
          c.upsert(m, reconcile: a["type"].string == "reconcile")
        }
      case "clear_streams": c.clearStreams()
      default:
        var frame = a.object
        let kind = a["type"].string
        if kind == "stream" {
          frame = a["update"].object
          frame["type"] = .string("stream.updated")
        }
        if kind == "stream_ended" { frame["type"] = .string("stream.ended") }
        if kind == "updated" { frame["type"] = .string("message.updated") }
        if kind == "card_actioned" {
          frame = a["event"].object
          frame["type"] = .string("card.actioned")
        }
        for (x, y) in [
          ("channelId", "channel_id"), ("senderId", "sender_id"), ("streamId", "stream_id"),
          ("messageId", "message_id"), ("userId", "user_id"), ("updatedAt", "updated_at"),
        ] { if let val = frame[x] { frame[y] = val } }
        c.apply(.object(frame))
      }
      let expected = try v["expected"].array.map(message)
      XCTAssertEqual(c.messages.count, expected.count, v["name"].string)
      for (actual, e) in zip(c.messages, expected) {
        XCTAssertEqual(actual.id, e.id)
        XCTAssertEqual(actual.clientMsgId, e.clientMsgId)
        XCTAssertEqual(actual.channelId, e.channelId)
        XCTAssertEqual(actual.senderId, e.senderId)
        XCTAssertEqual(actual.content, e.content, v["name"].string)
        XCTAssertEqual(actual.metadata, e.metadata, v["name"].string)
        XCTAssertEqual(actual.sendingStatus, e.sendingStatus)
      }
    }
  }
  private func message(_ value: JSONValue) throws -> Message {
    try JSONDecoder().decode(Message.self, from: value.data())
  }
  private func channelSummary(_ value: JSONValue) throws -> ChannelSummary {
    try JSONDecoder().decode(ChannelSummary.self, from: value.data())
  }

  func testEveryChannelListReducerVector() throws {
    let vectors = try fixtures()["channelListReducers"].array
    XCTAssertEqual(vectors.count, 25)
    for v in vectors {
      let name = v["name"].string
      let initial = try v["initial"].array.map(channelSummary)
      let a = v["action"]
      let action: ChannelListAction
      switch a["type"].string {
      case "replace":
        action = .replace(try a["channels"].array.map(channelSummary))
      case "reconcile_page":
        action = .reconcilePage(try a["channels"].array.map(channelSummary))
      case "append_page":
        action = .appendPage(try a["channels"].array.map(channelSummary))
      case "upsert":
        action = .upsert(try channelSummary(a["channel"]))
      case "message_new":
        action = .messageNew(
          message: try message(a["message"]), currentUserId: a["currentUserId"].string)
      case "message_updated":
        action = .messageUpdated(
          channelId: a["channelId"].string,
          messageId: a["messageId"].int,
          content: a["content"].string,
          metadata: a["metadata"].object,
          updatedAt: a["updatedAt"].string)
      case "message_deleted":
        action = .messageDeleted(
          channelId: a["channelId"].string, messageId: a["messageId"].int)
      case "read_updated":
        action = .readUpdated(
          channelId: a["channelId"].string,
          userId: a["userId"].string,
          lastReadMsgId: a["lastReadMsgId"].int,
          currentUserId: a["currentUserId"].string)
      case "capabilities":
        action = .capabilities(
          channelId: a["channelId"].string,
          capabilities: a["capabilities"].array.map(\.string))
      case "participant_joined":
        action = .participantJoined(
          channelId: a["channelId"].string,
          participant: try JSONDecoder().decode(Participant.self, from: a["participant"].data()))
      case "participant_updated":
        action = .participantUpdated(
          channelId: a["channelId"].string,
          participant: try JSONDecoder().decode(Participant.self, from: a["participant"].data()))
      case "participant_left":
        action = .participantLeft(
          channelId: a["channelId"].string,
          userId: a["userId"].string,
          currentUserId: a["currentUserId"].string)
      case "remove":
        action = .remove(channelId: a["channelId"].string)
      case "reset":
        action = .reset
      default:
        XCTFail("Unknown channelListReducers action: \(a["type"].string) in \(name)")
        continue
      }
      let actual = channelListReducer(initial, action)
      let expected = try v["expected"].array.map(channelSummary)
      XCTAssertEqual(actual, expected, name)
    }
  }

  func testEveryChannelTitleVector() throws {
    let vectors = try fixtures()["channelTitles"].array
    XCTAssertEqual(vectors.count, 5)
    for v in vectors {
      let name = v["name"].string
      let participants = try v["participants"].array.map {
        try JSONDecoder().decode(Participant.self, from: $0.data())
      }
      let participantCount: Int?
      if case .integer(let n) = v["participantCount"] {
        participantCount = Int(n)
      } else {
        participantCount = nil
      }
      let summary = ChannelSummary(
        id: "c",
        type: "custom",
        participants: participants,
        participantCount: participantCount,
        metadata: v["metadata"].object)
      let currentUserId: String? = v["currentUserId"] == .null ? nil : v["currentUserId"].string
      let actual = resolveChannelTitle(summary, currentUserId: currentUserId)
      XCTAssertEqual(actual, v["expected"].string, name)
    }
  }

  func testMessageContentIsCountedInUTF16UnitsAsTheGatewayAndTypeScriptCountIt() throws {
    for v in try fixtures()["messageContent"]["cases"].array {
      let accepted =
        (try? MessageSendLimits.validate(content: v["content"].string, metadata: [:])) != nil
      XCTAssertEqual(accepted, v["accepted"].bool, v["name"].string)
    }
  }

  func testMessageSendBodiesAreRefusedAsTheGatewayRefusesThem() throws {
    let cases = try fixtures()["messageSendBodies"]["cases"].array
    XCTAssertFalse(cases.isEmpty)
    for v in cases {
      // As a restored send is read: from its JSON text.
      let frame = try JSONValue.parse(Data(v["json"].string.utf8))
      let accepted = (try? MessageSendLimits.validate(frame: frame)) != nil
      XCTAssertEqual(accepted, v["accepted"].bool, v["name"].string)
    }
  }

  func testInvalidChannelSummariesConformance() throws {
    let vectors = try fixtures()["invalidChannelSummaries"].array
    XCTAssertEqual(vectors.count, 16)
    for v in vectors {
      let name = v["name"].string
      XCTAssertThrowsError(
        try ChannelSummary.decode(v["payload"]),
        "Expected ChannelSummary.decode to reject \(name)")
    }
  }
}
