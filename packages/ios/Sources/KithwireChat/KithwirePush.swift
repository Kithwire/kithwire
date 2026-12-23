import Foundation

/// What a push from Kithwire says (docs/push-notifications.md). Without a `channelId` it is an
/// Operator's test.
public struct KithwirePush: Equatable, Sendable {
  public static let dataKey = "kithwire"

  /// `message.new`, `test`, or a type from a newer gateway.
  public let type: String
  public let applicationId: String
  /// Who it is for. Open nothing while someone else is signed in.
  public let userId: String
  public let title: String
  /// Empty when the Application's notifications carry no content.
  public let body: String
  public let channelId: String?
  public let messageId: Int64?
  public let senderId: String?

  /// Reads a notification's `userInfo`; nil when it is not Kithwire's, so an app that gets pushes
  /// from elsewhere too can hand it all of them.
  public init?(userInfo: [AnyHashable: Any]) {
    guard let raw = userInfo[Self.dataKey] as? String,
      let wire = try? JSONValue.parse(Data(raw.utf8)),
      let type = Self.text(wire["type"]),
      let applicationId = Self.text(wire["application_id"]),
      let userId = Self.text(wire["user_id"]),
      let title = Self.text(wire["title"])
    else { return nil }
    self.type = type
    self.applicationId = applicationId
    self.userId = userId
    self.title = title
    body = Self.text(wire["body"]) ?? ""
    channelId = Self.text(wire["channel_id"])
    if case .integer(let id) = wire["message_id"], id > 0 {
      messageId = id
    } else {
      messageId = nil
    }
    senderId = Self.text(wire["sender_id"])
  }

  private static func text(_ value: JSONValue) -> String? {
    guard case .string(let text) = value, !text.isEmpty else { return nil }
    return text
  }
}
