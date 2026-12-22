import Foundation

public struct UserInfo: Sendable {
  public let userId: String
  public var id: String { userId }
  public let nickname: String
  public let name: String
  public let profileURL: URL?
  public init(wire: JSONValue) {
    userId = wire["userId"].string.isEmpty ? wire["user_id"].string : wire["userId"].string
    nickname = wire["nickname"].string
    name = wire["name"].string
    profileURL = URL(
      string: wire["profileUrl"].string.isEmpty
        ? wire["profile_url"].string : wire["profileUrl"].string)
  }
}
public struct ReadReceipt: Sendable {
  public let userId: String
  public let lastReadMsgId: Int64
  public init(wire: JSONValue) {
    userId = wire["user_id"].string
    lastReadMsgId = wire["last_read_msg_id"].int
  }
}
public struct PresenceUpdate: Sendable {
  public let userId: String
  public let status: String
  public init(wire: JSONValue) {
    userId = wire["user_id"].string
    status = wire["status"].string
  }
}
public struct TypingUpdate: Sendable {
  public let channelId: String
  public let userId: String
  public let isTyping: Bool
  public init(wire: JSONValue) {
    channelId = wire["channel_id"].string
    userId = wire["user_id"].string
    isTyping = wire["is_typing"].bool
  }
}
public struct StreamUpdate: Sendable {
  public let channelId: String
  public let streamId: String
  public let senderId: String
  public let kind: StreamKind
  public let text: String
  public init?(wire: JSONValue) {
    guard let kind = StreamKind(rawValue: wire["kind"].string) else { return nil }
    channelId = wire["channel_id"].string
    streamId = wire["stream_id"].string
    senderId = wire["sender_id"].string
    self.kind = kind
    text = wire["text"].string
  }
}
public struct StreamEnd: Sendable {
  public let channelId: String
  public let streamId: String
  public let senderId: String
  public let status: StreamEndStatus
  public init?(wire: JSONValue) {
    guard let status = StreamEndStatus(rawValue: wire["status"].string) else { return nil }
    channelId = wire["channel_id"].string
    streamId = wire["stream_id"].string
    senderId = wire["sender_id"].string
    self.status = status
  }
}
public struct CardActionEvent: Sendable {
  public let channelId: String
  public let messageId: Int64
  public let userId: String
  public let action: String
  public let data: JSONObject
  public let at: String
  public init(wire: JSONValue) {
    channelId = wire["channel_id"].string
    messageId = wire["message_id"].int
    userId = wire["user_id"].string
    action = wire["action"].string
    data = wire["data"].object
    at = wire["at"].string
  }
}
/// participant.joined or participant.updated: the participant as stored (joined_at, metadata).
public struct ParticipantChange: Sendable, Equatable {
  public let channelId: String
  public let participant: Participant
  public init(wire: JSONValue) {
    channelId = wire["channel_id"].string
    participant = Participant(wire: wire)
  }
}
public struct ParticipantLeft: Sendable, Equatable {
  public let channelId: String
  public let userId: String
  public init(wire: JSONValue) {
    channelId = wire["channel_id"].string
    userId = wire["user_id"].string
  }
}
@MainActor extension KithwireChatClient {
  @discardableResult public func onMessage(_ handler: @escaping (Message) -> Void) -> UUID {
    onEvent { if $0.type == "message.new" { handler(Message(wire: $0.payload)) } }
  }
  @discardableResult public func onTypingUpdate(_ handler: @escaping (TypingUpdate) -> Void) -> UUID
  { onEvent { if $0.type == "typing.update" { handler(TypingUpdate(wire: $0.payload)) } } }
  @discardableResult public func onPresenceUpdate(_ handler: @escaping (PresenceUpdate) -> Void)
    -> UUID
  { onEvent { if $0.type == "presence.update" { handler(PresenceUpdate(wire: $0.payload)) } } }
  @discardableResult public func onParticipantJoined(
    _ handler: @escaping (ParticipantChange) -> Void
  ) -> UUID {
    onEvent { if $0.type == "participant.joined" { handler(ParticipantChange(wire: $0.payload)) } }
  }
  @discardableResult public func onParticipantUpdated(
    _ handler: @escaping (ParticipantChange) -> Void
  ) -> UUID {
    onEvent { if $0.type == "participant.updated" { handler(ParticipantChange(wire: $0.payload)) } }
  }
  @discardableResult public func onParticipantLeft(_ handler: @escaping (ParticipantLeft) -> Void)
    -> UUID
  { onEvent { if $0.type == "participant.left" { handler(ParticipantLeft(wire: $0.payload)) } } }
  @discardableResult public func onReadUpdate(_ handler: @escaping (String, ReadReceipt) -> Void)
    -> UUID
  {
    onEvent {
      if $0.type == "read.updated" {
        handler($0.payload["channel_id"].string, ReadReceipt(wire: $0.payload))
      }
    }
  }
  @discardableResult public func onStreamUpdated(_ handler: @escaping (StreamUpdate) -> Void)
    -> UUID
  {
    onEvent {
      if $0.type == "stream.updated", let value = StreamUpdate(wire: $0.payload) { handler(value) }
    }
  }
  @discardableResult public func onStreamEnded(_ handler: @escaping (StreamEnd) -> Void) -> UUID {
    onEvent {
      if $0.type == "stream.ended", let value = StreamEnd(wire: $0.payload) { handler(value) }
    }
  }
  @discardableResult public func onCardActioned(_ handler: @escaping (CardActionEvent) -> Void)
    -> UUID
  { onEvent { if $0.type == "card.actioned" { handler(CardActionEvent(wire: $0.payload)) } } }
  @discardableResult public func onConnectionClosing(_ handler: @escaping (String) -> Void) -> UUID
  { onEvent { if $0.type == "connection.closing" { handler($0.payload["reason"].string) } } }
  @discardableResult public func onConnectionStateChange(
    _ handler: @escaping (ConnectionState) -> Void
  ) -> UUID {
    onEvent {
      if $0.type == "connection.state", let state = ConnectionState(rawValue: $0.payload.string) {
        handler(state)
      }
    }
  }
  public func readReceipts(_ channelId: String) async throws -> [ReadReceipt] {
    try await getReadReceipts(channelId)["receipts"].array.map(ReadReceipt.init)
  }
}
