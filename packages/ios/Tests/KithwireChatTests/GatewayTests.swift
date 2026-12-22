import XCTest

@testable import KithwireChat

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

final class GatewayTests: XCTestCase {
  @MainActor func testRealGatewayLifecycle() async throws {
    guard let url = Bundle.module.url(forResource: "seed", withExtension: "json") else {
      throw XCTSkip(
        "Run pnpm seed and node scripts/native/prepare-samples.mjs to enable gateway tests")
    }
    let seed = try JSONValue.parse(Data(contentsOf: url))
    let users = seed["users"].array
    let alice = KithwireChatClient(baseURL: URL(string: seed["gatewayUrl"].string)!) {
      users[0]["token"].string
    }
    let bob = KithwireChatClient(baseURL: URL(string: seed["gatewayUrl"].string)!) {
      users[1]["token"].string
    }
    // An un-jittered one-second reconnect wait keeps Bob offline while Alice sends.
    bob.transport.newBackoff = { Backoff(base: 1, unit: { 1 }) }
    defer {
      alice.disconnect()
      bob.disconnect()
    }
    // Create before connecting so both transports load the new membership.
    let channel = try await alice.createChannel(
      type: "native-test",
      participants: [
        ["user_id": .string("alice"), "role": .string("member")],
        ["user_id": .string("bob"), "role": .string("member")],
      ])
    try await alice.connect(userId: "alice")
    try await bob.connect(userId: "bob")
    var events: [ChatEvent] = []
    let observer = bob.onEvent { events.append($0) }
    defer { bob.removeObserver(observer) }
    let pending = alice.sendMessage(channelId: channel.id, content: "Swift integration \(UUID())")
    XCTAssertEqual(pending.localMessage.sendingStatus, .pending)
    let sent = try await pending.task.value
    XCTAssertGreaterThan(sent.id, 0)
    try await wait { bob.messages(channelId: channel.id).messages.contains { $0.id == sent.id } }
    let duplicate = try await alice.sendMessage(
      channelId: channel.id, content: sent.content, clientMsgId: sent.clientMsgId
    ).task.value
    XCTAssertEqual(duplicate.id, sent.id)
    let updated = try await alice.updateMessage(
      channel.id, id: sent.id, content: "Edited from Swift")
    XCTAssertEqual(updated.content, "Edited from Swift")
    try await wait {
      bob.messages(channelId: channel.id).messages.first { $0.id == sent.id }?.content
        == "Edited from Swift"
    }
    alice.startTyping(channel.id)
    try await wait {
      events.contains { $0.type == "typing.update" && $0.payload["is_typing"].bool }
    }
    alice.stopTyping(channel.id)
    alice.markAsRead(channel.id, id: sent.id)
    try await wait {
      events.contains { $0.type == "read.updated" && $0.payload["last_read_msg_id"].int == sent.id }
    }
    let streamId = UUID().uuidString
    try alice.streamMessage(channel.id, streamId: streamId, kind: .text, text: "working")
    try await wait {
      bob.messages(channelId: channel.id).messages.contains {
        $0.clientMsgId == streamId && $0.isStream
      }
    }
    try alice.streamMessage(channel.id, streamId: streamId, kind: .reasoning, text: "checking")
    let final = try await alice.sendMessage(
      channelId: channel.id, content: "finished", clientMsgId: streamId
    ).task.value
    try await wait {
      bob.messages(channelId: channel.id).messages.contains { $0.id == final.id && !$0.isStream }
    }
    XCTAssertEqual(
      bob.messages(channelId: channel.id).messages.filter { $0.clientMsgId == streamId }.count, 1)
    let cancelled = UUID().uuidString
    try alice.streamMessage(channel.id, streamId: cancelled, kind: .text, text: "cancel me")
    try await wait {
      bob.messages(channelId: channel.id).messages.contains { $0.clientMsgId == cancelled }
    }
    alice.endStream(channel.id, streamId: cancelled, status: .cancelled)
    try await wait {
      !bob.messages(channelId: channel.id).messages.contains { $0.clientMsgId == cancelled }
    }
    let card = try await alice.sendMessage(
      channelId: channel.id, content: "Approve?", type: "custom", customType: "action"
    ).task.value
    try await bob.sendCardAction(channel.id, messageId: card.id, action: "approve")
    try await wait {
      alice.messages(channelId: channel.id).messages.first { $0.id == card.id }?.metadata[
        "_actions"]?.array.count == 1
    }
    let uploadFile = FileManager.default.temporaryDirectory.appendingPathComponent(
      UUID().uuidString + ".pdf")
    try Data("%PDF-1.4\nnative integration".utf8).write(to: uploadFile)
    defer { try? FileManager.default.removeItem(at: uploadFile) }
    let file = try await alice.upload(
      channel.id, fileName: "native.pdf", mimeType: "application/pdf",
      fromFile: uploadFile)
    XCTAssertEqual(file.attachments.count, 1)
    let (download, response) = try await URLSession.shared.data(
      from: URL(string: file.attachments[0].url!)!)
    XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
    XCTAssertTrue(String(decoding: download, as: UTF8.self).contains("native integration"))
    bob.transport.reconnect()
    try await wait { bob.connectionState == .reconnecting }
    let queued = bob.sendMessage(channelId: channel.id, content: "queued during reconnect")
    let missed = try await awaitGatewayTask(
      alice.sendMessage(channelId: channel.id, content: "offline catchup").task,
      phase: "send during reconnect",
      diagnostic: { "Alice=\(alice.connectionState.rawValue), Bob=\(bob.connectionState.rawValue)" }
    )
    let replayed = try await awaitGatewayTask(
      queued.task, phase: "replay queued message",
      diagnostic: { "Alice=\(alice.connectionState.rawValue), Bob=\(bob.connectionState.rawValue)" }
    )
    XCTAssertGreaterThan(replayed.id, 0)
    try await wait { bob.messages(channelId: channel.id).messages.contains { $0.id == missed.id } }
    try await alice.deleteMessage(channel.id, id: sent.id)
    try await wait { !bob.messages(channelId: channel.id).messages.contains { $0.id == sent.id } }
    let bad = KithwireChatClient(baseURL: URL(string: seed["gatewayUrl"].string)!) { "invalid" }
    defer { bad.disconnect() }
    do {
      try await bad.connect(userId: "invalid")
      XCTFail("Bad token connected")
    } catch let e as KithwireError { XCTAssertEqual(e.code, 4001) }
  }
  @MainActor private func wait(
    file: StaticString = #filePath, line: UInt = #line, _ condition: () -> Bool
  ) async throws {
    let deadline = Date().addingTimeInterval(8)
    while !condition() {
      if Date() > deadline {
        XCTFail("Gateway event timed out", file: file, line: line)
        throw KithwireError(0, "Test timed out")
      }
      try await Task.sleep(nanoseconds: 20_000_000)
    }
  }
}
