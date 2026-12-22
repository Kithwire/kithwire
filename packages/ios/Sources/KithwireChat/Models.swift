import Foundation

/// Lossless JSON representation: integers remain Int64, including BIGSERIAL IDs.
public enum JSONValue: Codable, Equatable, Sendable {
  case null
  case bool(Bool)
  case integer(Int64)
  case number(Double)
  case string(String)
  case array([JSONValue])
  case object([String: JSONValue])
  public init(from decoder: Decoder) throws {
    let c = try decoder.singleValueContainer()
    if c.decodeNil() {
      self = .null
    } else if let v = try? c.decode(Bool.self) {
      self = .bool(v)
    } else if let v = try? c.decode(Int64.self) {
      self = .integer(v)
    } else if let v = try? c.decode(Double.self) {
      self = .number(v)
    } else if let v = try? c.decode(String.self) {
      self = .string(v)
    } else if let v = try? c.decode([JSONValue].self) {
      self = .array(v)
    } else {
      self = .object(try c.decode([String: JSONValue].self))
    }
  }
  public func encode(to encoder: Encoder) throws {
    var c = encoder.singleValueContainer()
    switch self {
    case .null: try c.encodeNil()
    case .bool(let v): try c.encode(v)
    case .integer(let v): try c.encode(v)
    case .number(let v): try c.encode(v)
    case .string(let v): try c.encode(v)
    case .array(let v): try c.encode(v)
    case .object(let v): try c.encode(v)
    }
  }
  public var string: String {
    if case .string(let v) = self { return v }
    return ""
  }
  public var int: Int64 {
    switch self {
    case .integer(let v): return v
    case .string(let v): return Int64(v) ?? 0
    default: return 0
    }
  }
  public var bool: Bool { self == .bool(true) }
  public var object: [String: JSONValue] {
    if case .object(let v) = self { return v }
    return [:]
  }
  public var array: [JSONValue] {
    if case .array(let v) = self { return v }
    return []
  }
  public subscript(_ key: String) -> JSONValue { object[key] ?? .null }
  public static func parse(_ data: Data) throws -> JSONValue {
    try JSONParser.parse(data)
  }
  public func data() throws -> Data {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes]
    return try encoder.encode(self)
  }
}
public typealias JSONObject = [String: JSONValue]
public enum ConnectionState: String, Codable, Sendable {
  case disconnected, connecting, connected, reconnecting, unauthorized
}
public enum SendingStatus: String, Codable, Sendable { case pending, sent, failed }
public enum StreamKind: String, Codable, Sendable { case text, reasoning, activity }
public enum StreamEndStatus: String, Codable, Sendable { case cancelled, failed }
public struct KithwireError: Error, LocalizedError, Sendable {
  public let code: Int
  public let message: String
  let httpStatusCode: Int?
  public var errorDescription: String? { message }
  public init(_ code: Int, _ message: String) {
    self.code = code
    self.message = message
    httpStatusCode = nil
  }
  init(_ code: Int, _ message: String, httpStatusCode: Int) {
    self.code = code
    self.message = message
    self.httpStatusCode = httpStatusCode
  }
  public static let unauthorized = KithwireError(4001, "Authentication failed")
}
public struct ChatClientOptions: Sendable {
  public var connectTimeout: TimeInterval = 10
  public var sendTimeout: TimeInterval = 5
  public var maxMessagesPerChannel = 200
  public var maxChannels = 100
  public var staleThreshold: TimeInterval = 86400
  /// The Application the client's users belong to: part of the identity whose sends and cache are
  /// kept apart in storage, for hosts that sign users of several Applications into one gateway.
  public var applicationId: String?
  public init() {}
}
public struct Attachment: Codable, Equatable, Sendable {
  public var id: Int64 = 0
  public var storageKey: String
  public var fileName: String
  public var mimeType: String
  public var fileSize: Int64
  public var url: String?
  public init(_ wire: JSONValue) {
    id = wire["id"].int
    storageKey = wire["storage_key"].string
    fileName = wire["file_name"].string
    mimeType = wire["mime_type"].string
    fileSize = wire["file_size"].int
    url = wire["url"].string.isEmpty ? nil : wire["url"].string
  }
  public var wire: JSONValue {
    .object([
      "id": .integer(id), "storage_key": .string(storageKey), "file_name": .string(fileName),
      "mime_type": .string(mimeType), "file_size": .integer(fileSize),
      "url": url.map(JSONValue.string) ?? .null,
    ])
  }
}
public struct Message: Codable, Equatable, Sendable, Identifiable {
  public var id: Int64 = 0
  public var channelId: String
  public var senderId: String
  public var type: String = "text"
  public var content: String
  public var metadata: JSONObject = [:]
  public var customType: String?
  public var clientMsgId: String
  public var parentId: Int64?
  public var isDeleted = false
  public var createdAt: String = ISO8601DateFormatter().string(from: Date())
  public var updatedAt: String = ""
  public var sender: JSONObject = [:]
  public var attachments: [Attachment] = []
  public var sendingStatus: SendingStatus = .sent
  public init(
    channelId: String, senderId: String, content: String,
    clientMsgId: String = UUID().uuidString.lowercased()
  ) {
    self.channelId = channelId
    self.senderId = senderId
    self.content = content
    self.clientMsgId = clientMsgId
  }
  public init(wire: JSONValue) {
    self.init(
      channelId: wire["channel_id"].string, senderId: wire["sender_id"].string,
      content: wire["content"].string, clientMsgId: wire["client_msg_id"].string)
    id = wire["id"].int
    type = wire["msg_type"].string.isEmpty ? wire["type"].string : wire["msg_type"].string
    metadata = wire["metadata"].object
    customType = wire["custom_type"].string.isEmpty ? nil : wire["custom_type"].string
    parentId = wire["parent_id"].int == 0 ? nil : wire["parent_id"].int
    isDeleted = wire["is_deleted"].bool
    createdAt = wire["created_at"].string
    updatedAt = wire["updated_at"].string.isEmpty ? createdAt : wire["updated_at"].string
    sender = wire["sender"].object
    attachments = wire["attachments"].array.map(Attachment.init)
  }
  public init(from decoder: Decoder) throws {
    let domain = try JSONValue(from: decoder)
    var wire = domain.object
    for (camel, snake) in [
      ("channelId", "channel_id"), ("senderId", "sender_id"), ("customType", "custom_type"),
      ("clientMsgId", "client_msg_id"), ("parentId", "parent_id"), ("isDeleted", "is_deleted"),
      ("createdAt", "created_at"), ("updatedAt", "updated_at"),
    ] { wire[snake] = domain[camel] }
    wire["attachments"] = .array(
      domain["attachments"].array.map { a in
        .object([
          "id": a["id"], "storage_key": a["storageKey"], "file_name": a["fileName"],
          "mime_type": a["mimeType"], "file_size": a["fileSize"], "url": a["url"],
        ])
      })
    self.init(wire: .object(wire))
    sendingStatus = SendingStatus(rawValue: domain["sendingStatus"].string) ?? .sent
  }
  public var isStream: Bool {
    id == 0 && metadata["agent"] == .bool(true) && metadata["stream"]?.object != nil
  }
  public var resolvedType: String {
    guard type == "file" else {
      return ["text", "system", "custom"].contains(type) ? type : "text"
    }
    let mime = attachments.first?.mimeType.lowercased() ?? ""
    return mime.hasPrefix("image/")
      ? "file.image" : mime.hasPrefix("video/") ? "file.video" : "file"
  }
}
/// A channel member as stored. `isOnline` comes from the channel read; a member who joined since
/// is offline until a presence update says otherwise.
public struct Participant: Sendable, Equatable {
  public let userId: String
  public let role: String
  public let metadata: JSONObject
  public let joinedAt: String
  public let isOnline: Bool
  /// The channel snapshot includes a user profile. Membership events can omit it.
  public internal(set) var nickname: String?
  public var isAgent: Bool { metadata["agent"] == .bool(true) }
  public init(wire: JSONValue) {
    userId = wire["user_id"].string
    role = wire["role"].string
    metadata = wire["metadata"].object
    joinedAt = wire["joined_at"].string
    isOnline = wire["is_online"].bool
    if case .string(let name) = wire["nickname"] { nickname = name }
  }
}
public struct Channel: Sendable {
  public let id: String
  public let type: String
  public let status: String
  public let metadata: JSONObject
  public let participants: [Participant]
  public let myCapabilities: [String]
  public init(wire: JSONValue) {
    id = wire["id"].string
    type = wire["type"].string
    status = wire["status"].string
    metadata = wire["metadata"].object
    participants = wire["participants"].array.map(Participant.init)
    myCapabilities = wire["my_capabilities"].array.compactMap {
      if case .string(let capability) = $0 { capability } else { nil }
    }
  }
  /// A channel read; a capability outside CLIENT_ACTIONS fails it, as in TS.
  static func decode(_ wire: JSONValue) throws -> Channel {
    let capabilities = wire["my_capabilities"].array
    guard
      capabilities.allSatisfy({
        if case .string(let action) = $0 {
          return ServerFrameDecoder.clientActions.contains(action)
        }
        return false
      })
    else { throw KithwireError(5000, "Invalid capabilities") }
    return Channel(wire: wire)
  }
}
public struct MessagePage: Sendable {
  public let messages: [Message]
  public let hasMore: Bool
  /// A REST page; anything without a `messages` array is a failed response, not history.
  init(wire: JSONValue) throws {
    guard case .array(let messages) = wire["messages"] else {
      throw KithwireError(5000, "Invalid message page")
    }
    guard messages.allSatisfy({ $0["id"].wireId != nil }) else {
      throw KithwireError(5000, "Invalid message id in page")
    }
    self.messages = messages.map { Message(wire: $0) }
    hasMore = wire["has_more"].bool
  }
}
public struct PendingMessage {
  public let localMessage: Message
  public let task: Task<Message, Error>
}
public struct ChatEvent: Sendable {
  public let type: String
  public let payload: JSONValue
}
/// What can happen to a transport (core client/connection-state.ts): `connect` opens a socket (a
/// retry while reconnecting stays reconnecting), `open` completes it, `drop` is a close the
/// transport retries, `refresh` a 4001 it retries once with a new token, `authRejected` a refusal
/// it will not retry, and `disconnect` the client closing on purpose.
public enum ConnectionEvent: String, CaseIterable, Sendable {
  case connect, open, drop, refresh, authRejected, disconnect
}
/// The connection state table; the transport changes state only through it.
public func nextConnectionState(_ state: ConnectionState, _ event: ConnectionEvent)
  -> ConnectionState
{
  let live: Set<ConnectionState> = [.connecting, .connected, .reconnecting]
  switch event {
  case .connect: return state == .reconnecting ? state : .connecting
  case .open: return live.contains(state) ? .connected : state
  case .drop, .refresh: return live.contains(state) ? .reconnecting : state
  case .authRejected: return live.contains(state) ? .unauthorized : state
  case .disconnect: return .disconnected
  }
}
/// By event name; a name that is no `ConnectionEvent` leaves the state as it is.
public func nextConnectionState(_ state: ConnectionState, _ event: String) -> ConnectionState {
  ConnectionEvent(rawValue: event).map { nextConnectionState(state, $0) } ?? state
}
public func nextMessageState(_ state: SendingStatus, _ event: String) -> SendingStatus {
  if state == .pending { return event == "ack" ? .sent : event == "timeout" ? .failed : state }
  return state == .failed && event == "retry" ? .pending : state
}
public func shouldGroup(_ a: Message?, _ b: Message?) -> Bool {
  guard let a, let b, a.senderId == b.senderId, a.type != "system", b.type != "system",
    a.parentId == nil, b.parentId == nil, !a.isDeleted, !b.isDeleted,
    a.sendingStatus == .sent, b.sendingStatus == .sent
  else { return false }
  guard let x = GroupingTimestamp.date(a.createdAt), let y = GroupingTimestamp.date(b.createdAt)
  else { return false }
  return Calendar.current.isDate(x, inSameDayAs: y) && y.timeIntervalSince(x) >= 0
    && y.timeIntervalSince(x) < 300
}
/// Formatters are created once: `shouldGroup` runs for every visible row. Parsing with
/// `ISO8601DateFormatter` is thread-safe.
private enum GroupingTimestamp {
  static let fractional: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter
  }()
  static let plain = ISO8601DateFormatter()
  static func date(_ value: String) -> Date? {
    fractional.date(from: value) ?? plain.date(from: value)
  }
}
