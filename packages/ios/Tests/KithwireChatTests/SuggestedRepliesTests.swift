import XCTest

@testable import KithwireChat

final class SuggestedRepliesTests: XCTestCase {
  private let agents: AgentSet = ["agent"]

  private func message(
    _ id: Int64, sender: String = "agent",
    replies: JSONValue = .array([.string("Yes"), .string("No")])
  ) -> Message {
    var message = Message(channelId: "c", senderId: sender, content: "Shall I book it?")
    message.id = id
    message.metadata = ["suggested_replies": replies]
    return message
  }

  func testTheNewestAgentMessageOffersItsReplies() {
    XCTAssertEqual(SuggestedReplies.of([message(1)], agentIds: agents), ["Yes", "No"])
  }

  func testAnAnswerStillBeingSentTakesTheRepliesAway() {
    let answer = Message(channelId: "c", senderId: "alice", content: "Yes")
    XCTAssertEqual(SuggestedReplies.of([message(1), answer], agentIds: agents), [])
  }

  func testAMemberWhoIsNoAgentCannotOfferReplies() {
    XCTAssertEqual(SuggestedReplies.of([message(1, sender: "mallory")], agentIds: agents), [])
  }

  func testADeletedMessageAndAStreamOfferNone() {
    var deleted = message(1)
    deleted.isDeleted = true
    XCTAssertEqual(SuggestedReplies.of([deleted], agentIds: agents), [])
    XCTAssertEqual(SuggestedReplies.of([message(0)], agentIds: agents), [])
    XCTAssertEqual(SuggestedReplies.of([], agentIds: agents), [])
  }

  func testMalformedBlankAndRepeatedEntriesAreLeftOut() {
    let mixed: JSONValue = .array([
      .string(" Yes "), .string(""), .integer(7), .null, .string("Yes"), .string("No"),
    ])
    XCTAssertEqual(
      SuggestedReplies.of([message(1, replies: mixed)], agentIds: agents), ["Yes", "No"])
    XCTAssertEqual(
      SuggestedReplies.of([message(1, replies: .string("Yes"))], agentIds: agents), [])
  }

  func testALongListIsCut() {
    let many = (0..<25).map { "Reply \($0)" }
    XCTAssertEqual(
      SuggestedReplies.of(
        [message(1, replies: .array(many.map { .string($0) }))], agentIds: agents),
      Array(many.prefix(10)))
  }
}
