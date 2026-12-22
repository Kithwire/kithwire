import XCTest

@testable import KithwireChat

final class ParticipantEventsTests: XCTestCase {
  @MainActor func testParticipantChangesCarryTheStoredRowAndStartOffline() async throws {
    let client = KithwireChatClient(baseURL: URL(string: "https://example.invalid")!) { "token" }
    defer { client.disconnect() }
    let log = ScriptedSocket.install(client)
    var joined: [ParticipantChange] = []
    var updated: [ParticipantChange] = []
    client.onParticipantJoined { joined.append($0) }
    client.onParticipantUpdated { updated.append($0) }
    try await client.connect(userId: "alice")
    func row(_ type: String, _ role: String) -> JSONValue {
      .object([
        "type": .string(type), "channel_id": .string("c"), "user_id": .string("bob"),
        "role": .string(role), "joined_at": .string("2026-10-06T09:00:00Z"),
        "metadata": .object(["agent": .bool(true)]),
      ])
    }
    log.last.deliver(row("participant.joined", "member"))
    log.last.deliver(row("participant.updated", "moderator"))
    try await awaitCondition("events") { !joined.isEmpty && !updated.isEmpty }
    XCTAssertEqual(joined.first?.participant.joinedAt, "2026-10-06T09:00:00Z")
    XCTAssertEqual(joined.first?.participant.isOnline, false)
    XCTAssertEqual(joined.first?.participant.isAgent, true)
    XCTAssertEqual(updated.first?.participant.role, "moderator")
    XCTAssertEqual(updated.first?.channelId, "c")
  }
  func testParticipantEventsKeepTheChannelsAgentsCurrent() {
    func event(_ type: String, _ user: String, agent: Bool?, channel: String = "c") -> ChatEvent {
      var payload: JSONObject = [
        "type": .string(type), "channel_id": .string(channel), "user_id": .string(user),
      ]
      if let agent { payload["metadata"] = .object(["agent": .bool(agent)]) }
      return ChatEvent(type: type, payload: .object(payload))
    }
    var ids: AgentSet = ["eve"]
    ids = AgentExtras.agentIds(ids, after: event("participant.joined", "bot", agent: true), in: "c")
    XCTAssertEqual(ids, ["eve", "bot"])
    ids = AgentExtras.agentIds(ids, after: event("participant.joined", "ann", agent: nil), in: "c")
    XCTAssertEqual(ids, ["eve", "bot"])
    ids = AgentExtras.agentIds(
      ids, after: event("participant.updated", "bot", agent: false), in: "c")
    XCTAssertEqual(ids, ["eve"])
    ids = AgentExtras.agentIds(
      ids, after: event("participant.joined", "x", agent: true, channel: "d"), in: "c")
    XCTAssertEqual(ids, ["eve"])
    ids = AgentExtras.agentIds(ids, after: event("participant.left", "eve", agent: nil), in: "c")
    XCTAssertEqual(ids, [])
  }
  func testAgentsAreKeptApartByTheBytesOfTheirIds() {
    let composed = "jos\u{E9}"
    let decomposed = "jose\u{301}"
    let left = ChatEvent(
      type: "participant.left",
      payload: .object([
        "type": .string("participant.left"), "channel_id": .string("c"),
        "user_id": .string(decomposed),
      ]))
    let ids = AgentExtras.agentIds([composed], after: left, in: "c")
    XCTAssertTrue(ids.contains(composed))
    XCTAssertFalse(ids.contains(decomposed))
    let joined = ChatEvent(
      type: "participant.joined",
      payload: .object([
        "type": .string("participant.joined"), "channel_id": .string("c"),
        "user_id": .string(decomposed), "metadata": .object(["agent": .bool(false)]),
      ]))
    XCTAssertTrue(AgentExtras.agentIds(ids, after: joined, in: "c").contains(composed))
  }

  private func participant(_ user: String, agent: Bool) -> Participant {
    Participant(
      wire: .object(["user_id": .string(user), "metadata": .object(["agent": .bool(agent)])]))
  }
  private func updated(_ user: String, agent: Bool) -> ChatEvent {
    ChatEvent(
      type: "participant.updated",
      payload: .object([
        "type": .string("participant.updated"), "channel_id": .string("c"),
        "user_id": .string(user), "metadata": .object(["agent": .bool(agent)]),
      ]))
  }

  func testMemberProfilesFollowSnapshotOrderingAndNeverCrossUserIDs() {
    let composed = "Jos\u{e9}"
    let decomposed = "Jose\u{301}"
    var channel = ChannelAgents(channelId: "c")
    let older = channel.beginLoad()
    let newer = channel.beginLoad()
    channel.apply(updated(decomposed, agent: true))
    let members = [(composed, "First"), (decomposed, "Second")].map { user, name in
      Participant(wire: .object(["user_id": .string(user), "nickname": .string(name)]))
    }
    XCTAssertTrue(channel.finishLoad(newer, participants: members))
    XCTAssertFalse(channel.finishLoad(older, participants: []))
    XCTAssertEqual(channel.participants.map(\.nickname), ["First", "Second"])
    XCTAssertTrue(channel.participants[1].isAgent)
    channel.apply(
      ChatEvent(
        type: "participant.left",
        payload: .object(["channel_id": .string("c"), "user_id": .string(composed)])))
    XCTAssertEqual(channel.participants.map(\.nickname), ["Second"])
    let reload = channel.beginLoad()
    channel.finishLoad(reload, participants: [participant(decomposed, agent: true)])
    XCTAssertNil(channel.participants.first?.nickname)
  }

  func testAChannelSnapshotOlderThanAnAgentUpdateKeepsTheAgent() {
    var agents = ChannelAgents(channelId: "c")
    let load = agents.beginLoad()
    agents.apply(updated("bot", agent: true))
    // The GET answered from before the update.
    agents.finishLoad(load, participants: [participant("bot", agent: false)])
    XCTAssertTrue(agents.ids.contains("bot"))
  }

  func testAChannelSnapshotOlderThanARevocationDoesNotRestoreTheBadge() {
    var agents = ChannelAgents(channelId: "c")
    let load = agents.beginLoad()
    agents.apply(updated("bot", agent: false))
    agents.finishLoad(load, participants: [participant("bot", agent: true)])
    XCTAssertFalse(agents.ids.contains("bot"))
  }

  func testOverlappingSnapshotsEachReplayTheEventsSinceTheyBegan() {
    var agents = ChannelAgents(channelId: "c")
    let first = agents.beginLoad()
    agents.apply(updated("bot", agent: true))
    let second = agents.beginLoad()
    agents.apply(updated("eve", agent: true))
    agents.finishLoad(second, participants: [participant("bot", agent: true)])
    XCTAssertTrue(agents.ids.contains("bot") && agents.ids.contains("eve"))
    agents.finishLoad(first, participants: [])
    XCTAssertTrue(agents.ids.contains("bot") && agents.ids.contains("eve"))
    // With no read on its way, a snapshot alone decides; a failed read changes nothing.
    let third = agents.beginLoad()
    agents.finishLoad(third, participants: nil)
    XCTAssertTrue(agents.ids.contains("bot"))
    agents.finishLoad(third, participants: [])
    XCTAssertTrue(agents.ids.contains("bot"))
  }
  func testAReplacedTrackersReadNeverEndsTheReadOfItsReplacement() {
    var first = ChannelAgents(channelId: "c")
    let old = first.beginLoad()
    var replacement = ChannelAgents(channelId: "c")
    let current = replacement.beginLoad()
    // The first screen's GET answers after the tracker was replaced.
    replacement.finishLoad(old, participants: nil)
    replacement.apply(updated("eve", agent: true))
    replacement.finishLoad(current, participants: [participant("bot", agent: true)])
    XCTAssertTrue(replacement.ids.contains("bot") && replacement.ids.contains("eve"))
  }

  func testVisibilityAndAuthorshipCompareUserIdsByTheirBytes() {
    let precomposed = "Jos\u{E9}"
    let decomposed = "Jose\u{301}"
    var message = Message(channelId: "c", senderId: precomposed, content: "hi")
    XCTAssertTrue(message.isSent(by: precomposed))
    XCTAssertFalse(message.isSent(by: decomposed))
    XCTAssertTrue(message.isVisible(to: decomposed))
    message.metadata["visible_to"] = .array([.string(precomposed)])
    XCTAssertTrue(message.isVisible(to: precomposed))
    XCTAssertFalse(message.isVisible(to: decomposed))
    // A list holding anything but user ids restricts nobody, as in the TypeScript SDK.
    message.metadata["visible_to"] = .array([.string(precomposed), .integer(1)])
    XCTAssertTrue(message.isVisible(to: decomposed))
    XCTAssertTrue(KithwireKeys.same(precomposed, precomposed))
    XCTAssertFalse(KithwireKeys.same(precomposed, decomposed))
  }

  func testAgentRendererKeysAreNotCustomCardTypes() {
    XCTAssertEqual(AgentExtras.rendererKeys, ["agent.reasoning", "agent.activity"])
    XCTAssertNil(AgentExtras.cardType(of: "agent.reasoning"))
    XCTAssertNil(AgentExtras.cardType(of: "agent.activity"))
    XCTAssertNil(AgentExtras.cardType(of: String?.none))
    XCTAssertEqual(AgentExtras.cardType(of: "review.summary"), "review.summary")
  }
}
