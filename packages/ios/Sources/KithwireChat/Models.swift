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
  static func decodeAnyJSON(_ value: JSONValue) -> Message {
    let obj = value.object
    if obj["channel_id"] != nil || obj["sender_id"] != nil || obj["client_msg_id"] != nil {
      return Message(wire: value)
    }
    var wire = obj
    for (camel, snake) in [
      ("channelId", "channel_id"), ("senderId", "sender_id"), ("customType", "custom_type"),
      ("clientMsgId", "client_msg_id"), ("parentId", "parent_id"), ("isDeleted", "is_deleted"),
      ("createdAt", "created_at"), ("updatedAt", "updated_at"),
    ] {
      if let v = obj[camel] { wire[snake] = v }
    }
    if case .array(let items)? = obj["attachments"] {
      wire["attachments"] = .array(
        items.map { a in
          .object([
            "id": a["id"], "storage_key": a["storageKey"], "file_name": a["fileName"],
            "mime_type": a["mimeType"], "file_size": a["fileSize"], "url": a["url"],
          ])
        })
    }
    var message = Message(wire: .object(wire))
    if let status = SendingStatus(rawValue: obj["sendingStatus"]?.string ?? "") {
      message.sendingStatus = status
    }
    return message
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
public struct Participant: Codable, Sendable, Equatable {
  public let userId: String
  public let role: String
  public let metadata: JSONObject
  public let joinedAt: String
  public let isOnline: Bool
  /// The channel snapshot includes a user profile. Membership events can omit it.
  public internal(set) var nickname: String?
  /// The user's avatar URL, when the channel snapshot carries a profile.
  public internal(set) var profileUrl: String?
  public var isAgent: Bool { metadata["agent"] == .bool(true) }
  public init(
    userId: String, role: String = "member", metadata: JSONObject = [:], joinedAt: String = "",
    isOnline: Bool = false, nickname: String? = nil, profileUrl: String? = nil
  ) {
    self.userId = userId
    self.role = role
    self.metadata = metadata
    self.joinedAt = joinedAt
    self.isOnline = isOnline
    self.nickname = nickname
    self.profileUrl = profileUrl
  }
  public init(wire: JSONValue) {
    userId = wire["user_id"].string
    role = wire["role"].string
    metadata = wire["metadata"].object
    joinedAt = wire["joined_at"].string
    isOnline = wire["is_online"].bool
    if case .string(let name) = wire["nickname"] { nickname = name }
    if case .string(let url) = wire["profile_url"], !url.isEmpty { profileUrl = url }
  }
  init(anyJSON value: JSONValue) {
    let obj = value.object
    userId = (obj["user_id"] ?? obj["userId"])?.string ?? ""
    role = obj["role"]?.string ?? ""
    metadata = obj["metadata"]?.object ?? [:]
    joinedAt = (obj["joined_at"] ?? obj["joinedAt"])?.string ?? ""
    isOnline = (obj["is_online"] ?? obj["isOnline"])?.bool ?? false
    if case .string(let name) = obj["nickname"] { nickname = name }
    if case .string(let url) = (obj["profile_url"] ?? obj["profileUrl"]), !url.isEmpty {
      profileUrl = url
    }
  }
  private enum CodingKeys: String, CodingKey {
    case userId = "user_id"
    case role
    case metadata
    case joinedAt = "joined_at"
    case isOnline = "is_online"
    case nickname
    case profileUrl = "profile_url"
  }
  public init(from decoder: Decoder) throws {
    self.init(anyJSON: try JSONValue(from: decoder))
  }
  public func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(userId, forKey: .userId)
    try container.encode(role, forKey: .role)
    try container.encode(metadata, forKey: .metadata)
    try container.encode(joinedAt, forKey: .joinedAt)
    try container.encode(isOnline, forKey: .isOnline)
    try container.encodeIfPresent(nickname, forKey: .nickname)
    try container.encodeIfPresent(profileUrl, forKey: .profileUrl)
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
    participants = wire["participants"].array.map(Participant.init(wire:))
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
/// One entry of the signed-in user's channel inbox (`GET /chat/v1/channels`).
public struct ChannelSummary: Codable, Equatable, Sendable, Identifiable {
  public let id: String
  public let type: String
  public var status: String
  public var participants: [Participant]
  public var participantCount: Int
  public var metadata: JSONObject
  public let createdAt: String
  public var updatedAt: String
  public var lastActivityAt: String
  public var lastMessage: Message?
  public var lastReadMsgId: Int64?
  public var unreadCount: Int
  public var unreadCountCapped: Bool
  public var myCapabilities: [String]
  public init(
    id: String, type: String, status: String = "active",
    participants: [Participant] = [], participantCount: Int? = nil, metadata: JSONObject = [:],
    createdAt: String = "", updatedAt: String = "", lastActivityAt: String? = nil,
    lastMessage: Message? = nil, lastReadMsgId: Int64? = nil, unreadCount: Int = 0,
    unreadCountCapped: Bool = false, myCapabilities: [String] = []
  ) {
    self.id = id
    self.type = type
    self.status = status
    self.participants = participants
    self.participantCount = participantCount ?? participants.count
    self.metadata = metadata
    self.createdAt = createdAt
    self.updatedAt = updatedAt
    self.lastActivityAt = lastActivityAt ?? lastMessage?.createdAt ?? createdAt
    self.lastMessage = lastMessage
    self.lastReadMsgId = lastReadMsgId
    self.unreadCount = unreadCount
    self.unreadCountCapped = unreadCountCapped
    self.myCapabilities = myCapabilities
  }
  public init(wire: JSONValue) {
    let rawParticipants = wire["participants"].array.map(Participant.init(wire:))
    let rawLastMsg = wire["last_message"]
    let decodedLastMsg: Message?
    if case .object(let msgObj) = rawLastMsg {
      var msg = Message(wire: rawLastMsg)
      if case .string(let restType) = msgObj["type"], !restType.isEmpty {
        msg.type = restType
      }
      decodedLastMsg = msg
    } else {
      decodedLastMsg = nil
    }
    let created = wire["created_at"].string
    let rawActivity = wire["last_activity_at"].string
    let rawStatus = wire["status"].string
    let count: Int
    if case .integer(let n) = wire["participant_count"] {
      count = Int(n)
    } else {
      count = rawParticipants.count
    }
    let unread: Int
    if case .integer(let n) = wire["unread_count"] {
      unread = Int(n)
    } else {
      unread = 0
    }
    id = wire["id"].string
    type = wire["type"].string
    status = rawStatus.isEmpty ? "active" : rawStatus
    participants = rawParticipants
    participantCount = count
    metadata = wire["metadata"].object
    createdAt = created
    updatedAt = wire["updated_at"].string
    lastActivityAt = rawActivity.isEmpty ? (decodedLastMsg?.createdAt ?? created) : rawActivity
    lastMessage = decodedLastMsg
    lastReadMsgId = wire["last_read_msg_id"].wireId
    unreadCount = unread
    unreadCountCapped = wire["unread_count_capped"].bool
    myCapabilities = wire["my_capabilities"].array.compactMap {
      if case .string(let capability) = $0 { capability } else { nil }
    }
  }
  private static let validStatuses: Set<String> = ["active", "ended", "archived"]
  private static let validMessageTypes: Set<String> = ["text", "file", "system", "custom"]

  private static func validateNestedParticipant(_ raw: JSONValue) throws {
    guard case .object(let pObj) = raw else {
      throw KithwireError(5000, "Invalid participant")
    }
    guard case .string(let userId)? = pObj["user_id"], !userId.isEmpty else {
      throw KithwireError(5000, "Invalid participant.user_id")
    }
    guard case .string(let joinedAt)? = pObj["joined_at"], !joinedAt.isEmpty else {
      throw KithwireError(5000, "Invalid participant.joined_at")
    }
    if let rawRole = pObj["role"] {
      guard case .string = rawRole else {
        throw KithwireError(5000, "Invalid participant.role")
      }
    }
    if let rawLeftAt = pObj["left_at"], rawLeftAt != .null {
      guard case .string = rawLeftAt else {
        throw KithwireError(5000, "Invalid participant.left_at")
      }
    }
    if let rawIsOnline = pObj["is_online"] {
      guard case .bool = rawIsOnline else {
        throw KithwireError(5000, "Invalid participant.is_online")
      }
    }
    if let rawNickname = pObj["nickname"], rawNickname != .null {
      guard case .string = rawNickname else {
        throw KithwireError(5000, "Invalid participant.nickname")
      }
    }
    if let rawProfileUrl = pObj["profile_url"], rawProfileUrl != .null {
      guard case .string = rawProfileUrl else {
        throw KithwireError(5000, "Invalid participant.profile_url")
      }
    }
    if let rawMetadata = pObj["metadata"], rawMetadata != .null {
      guard case .object = rawMetadata else {
        throw KithwireError(5000, "Invalid participant.metadata")
      }
    }
  }

  private static func validateNestedAttachment(_ raw: JSONValue) throws {
    guard case .object(let aObj) = raw else {
      throw KithwireError(5000, "Invalid last_message.attachment")
    }
    if let rawId = aObj["id"], rawId != .null {
      guard rawId == .integer(0) || rawId.wireId != nil else {
        throw KithwireError(5000, "Invalid last_message.attachment.id")
      }
    }
    guard case .string(let storageKey)? = aObj["storage_key"], !storageKey.isEmpty else {
      throw KithwireError(5000, "Invalid last_message.attachment.storage_key")
    }
    guard case .string(let fileName)? = aObj["file_name"], !fileName.isEmpty else {
      throw KithwireError(5000, "Invalid last_message.attachment.file_name")
    }
    guard case .string(let mimeType)? = aObj["mime_type"], !mimeType.isEmpty else {
      throw KithwireError(5000, "Invalid last_message.attachment.mime_type")
    }
    guard case .integer(let fileSize)? = aObj["file_size"], fileSize >= 0 else {
      throw KithwireError(5000, "Invalid last_message.attachment.file_size")
    }
    if let rawThumbnail = aObj["thumbnail_key"], rawThumbnail != .null {
      guard case .string = rawThumbnail else {
        throw KithwireError(5000, "Invalid last_message.attachment.thumbnail_key")
      }
    }
    if let rawUrl = aObj["url"], rawUrl != .null {
      guard case .string = rawUrl else {
        throw KithwireError(5000, "Invalid last_message.attachment.url")
      }
    }
  }

  private static func validateNestedMessage(_ raw: JSONValue) throws {
    guard case .object(let mObj) = raw else {
      throw KithwireError(5000, "Invalid last_message")
    }
    guard mObj["id"]?.wireId != nil else {
      throw KithwireError(5000, "Invalid last_message.id")
    }
    guard case .string(let channelId)? = mObj["channel_id"], !channelId.isEmpty else {
      throw KithwireError(5000, "Invalid last_message.channel_id")
    }
    guard case .string(let senderId)? = mObj["sender_id"], !senderId.isEmpty else {
      throw KithwireError(5000, "Invalid last_message.sender_id")
    }
    guard case .string(let type)? = mObj["type"], validMessageTypes.contains(type) else {
      throw KithwireError(5000, "Invalid last_message.type")
    }
    if let rawMsgType = mObj["msg_type"], rawMsgType != .null {
      guard case .string(let msgType) = rawMsgType, msgType == type else {
        throw KithwireError(5000, "Invalid last_message.msg_type")
      }
    }
    guard case .string(let createdAt)? = mObj["created_at"], !createdAt.isEmpty else {
      throw KithwireError(5000, "Invalid last_message.created_at")
    }
    if let rawUpdatedAt = mObj["updated_at"], rawUpdatedAt != .null {
      guard case .string(let updatedAt) = rawUpdatedAt, !updatedAt.isEmpty else {
        throw KithwireError(5000, "Invalid last_message.updated_at")
      }
    }
    if let rawContent = mObj["content"], rawContent != .null {
      guard case .string = rawContent else {
        throw KithwireError(5000, "Invalid last_message.content")
      }
    }
    if let rawCustomType = mObj["custom_type"], rawCustomType != .null {
      guard case .string = rawCustomType else {
        throw KithwireError(5000, "Invalid last_message.custom_type")
      }
    }
    if let rawClientMsgId = mObj["client_msg_id"], rawClientMsgId != .null {
      guard case .string = rawClientMsgId else {
        throw KithwireError(5000, "Invalid last_message.client_msg_id")
      }
    }
    if let rawParentId = mObj["parent_id"], rawParentId != .null {
      guard rawParentId.wireId != nil else {
        throw KithwireError(5000, "Invalid last_message.parent_id")
      }
    }
    if let rawIsDeleted = mObj["is_deleted"] {
      guard case .bool = rawIsDeleted else {
        throw KithwireError(5000, "Invalid last_message.is_deleted")
      }
    }
    if let rawMetadata = mObj["metadata"], rawMetadata != .null {
      guard case .object = rawMetadata else {
        throw KithwireError(5000, "Invalid last_message.metadata")
      }
    }
    if let rawSender = mObj["sender"], rawSender != .null {
      guard case .object(let sObj) = rawSender else {
        throw KithwireError(5000, "Invalid last_message.sender")
      }
      guard case .string(let senderUserId)? = sObj["userId"], !senderUserId.isEmpty else {
        throw KithwireError(5000, "Invalid last_message.sender.userId")
      }
      guard case .string = sObj["nickname"] else {
        throw KithwireError(5000, "Invalid last_message.sender.nickname")
      }
      if let rawProfileUrl = sObj["profileUrl"], rawProfileUrl != .null {
        guard case .string = rawProfileUrl else {
          throw KithwireError(5000, "Invalid last_message.sender.profileUrl")
        }
      }
    }
    if let rawAttachments = mObj["attachments"], rawAttachments != .null {
      guard case .array(let attachments) = rawAttachments else {
        throw KithwireError(5000, "Invalid last_message.attachments")
      }
      for entry in attachments {
        try validateNestedAttachment(entry)
      }
    }
  }

  /// A wire channel summary; validates required fields, status, counts, flags, capabilities,
  /// nested participants/metadata/last_message, and message IDs to match TypeScript
  /// `normalizeChannelSummary`.
  static func decode(_ wire: JSONValue) throws -> ChannelSummary {
    guard case .object(let obj) = wire else {
      throw KithwireError(5000, "Invalid channel summary")
    }
    guard case .string(let id) = wire["id"], !id.isEmpty else {
      throw KithwireError(5000, "Invalid channel id")
    }
    guard case .string(let type) = wire["type"], !type.isEmpty else {
      throw KithwireError(5000, "Invalid channel type")
    }
    guard case .string(let createdAt) = wire["created_at"], !createdAt.isEmpty else {
      throw KithwireError(5000, "Invalid channel created_at")
    }
    guard case .string(let updatedAt) = wire["updated_at"], !updatedAt.isEmpty else {
      throw KithwireError(5000, "Invalid channel updated_at")
    }
    if let rawStatus = obj["status"] {
      guard case .string(let status) = rawStatus, validStatuses.contains(status) else {
        throw KithwireError(5000, "Invalid channel status")
      }
    }
    if let rawParticipants = obj["participants"] {
      guard case .array(let participants) = rawParticipants else {
        throw KithwireError(5000, "Invalid channel participants")
      }
      for entry in participants {
        try validateNestedParticipant(entry)
      }
    }
    if let rawCapabilities = obj["my_capabilities"] {
      guard case .array(let capabilities) = rawCapabilities,
        capabilities.allSatisfy({
          if case .string(let action) = $0 {
            return ServerFrameDecoder.clientActions.contains(action)
          }
          return false
        })
      else { throw KithwireError(5000, "Invalid capabilities") }
    }
    if let rawMetadata = obj["metadata"], rawMetadata != .null {
      guard case .object = rawMetadata else {
        throw KithwireError(5000, "Invalid channel metadata")
      }
    }
    if let rawUnread = obj["unread_count"] {
      guard case .integer(let n) = rawUnread, n >= 0 else {
        throw KithwireError(5000, "Invalid unread_count")
      }
    }
    if let rawCapped = obj["unread_count_capped"] {
      guard case .bool = rawCapped else {
        throw KithwireError(5000, "Invalid unread_count_capped")
      }
    }
    if let rawParticipantCount = obj["participant_count"] {
      guard case .integer(let n) = rawParticipantCount, n >= 0 else {
        throw KithwireError(5000, "Invalid participant_count")
      }
    }
    if let rawActivity = obj["last_activity_at"] {
      guard case .string(let s) = rawActivity, !s.isEmpty else {
        throw KithwireError(5000, "Invalid last_activity_at")
      }
    }
    let rawLastRead = wire["last_read_msg_id"]
    if rawLastRead != .null && rawLastRead.wireId == nil {
      throw KithwireError(5000, "Invalid last_read_msg_id")
    }
    if let rawLastMsg = obj["last_message"], rawLastMsg != .null {
      try validateNestedMessage(rawLastMsg)
    }
    return ChannelSummary(wire: wire)
  }
  private enum CodingKeys: String, CodingKey {
    case id
    case type
    case status
    case participants
    case participantCount = "participant_count"
    case metadata
    case createdAt = "created_at"
    case updatedAt = "updated_at"
    case lastActivityAt = "last_activity_at"
    case lastMessage = "last_message"
    case lastReadMsgId = "last_read_msg_id"
    case unreadCount = "unread_count"
    case unreadCountCapped = "unread_count_capped"
    case myCapabilities = "my_capabilities"
  }
  public init(from decoder: Decoder) throws {
    let raw = try JSONValue(from: decoder)
    let obj = raw.object
    let rawParticipants = (obj["participants"]?.array ?? []).map(Participant.init(anyJSON:))
    let rawLastMsg = obj["last_message"] ?? obj["lastMessage"]
    let decodedLastMsg: Message?
    if let rawLastMsg, case .object = rawLastMsg {
      decodedLastMsg = Message.decodeAnyJSON(rawLastMsg)
    } else {
      decodedLastMsg = nil
    }
    let created = (obj["created_at"] ?? obj["createdAt"])?.string ?? ""
    let rawActivity = (obj["last_activity_at"] ?? obj["lastActivityAt"])?.string ?? ""
    let rawStatus = obj["status"]?.string ?? ""
    let count: Int
    if case .integer(let n)? = (obj["participant_count"] ?? obj["participantCount"]) {
      count = Int(n)
    } else {
      count = rawParticipants.count
    }
    let unread: Int
    if case .integer(let n)? = (obj["unread_count"] ?? obj["unreadCount"]) {
      unread = Int(n)
    } else {
      unread = 0
    }
    id = obj["id"]?.string ?? ""
    type = obj["type"]?.string ?? ""
    status = rawStatus.isEmpty ? "active" : rawStatus
    participants = rawParticipants
    participantCount = count
    metadata = obj["metadata"]?.object ?? [:]
    createdAt = created
    updatedAt = (obj["updated_at"] ?? obj["updatedAt"])?.string ?? ""
    lastActivityAt = rawActivity.isEmpty ? (decodedLastMsg?.createdAt ?? created) : rawActivity
    lastMessage = decodedLastMsg
    lastReadMsgId = (obj["last_read_msg_id"] ?? obj["lastReadMsgId"])?.wireId
    unreadCount = unread
    unreadCountCapped = (obj["unread_count_capped"] ?? obj["unreadCountCapped"])?.bool ?? false
    myCapabilities = ((obj["my_capabilities"] ?? obj["myCapabilities"])?.array ?? []).compactMap {
      if case .string(let capability) = $0 { capability } else { nil }
    }
  }
  public func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(id, forKey: .id)
    try container.encode(type, forKey: .type)
    try container.encode(status, forKey: .status)
    try container.encode(participants, forKey: .participants)
    try container.encode(participantCount, forKey: .participantCount)
    try container.encode(metadata, forKey: .metadata)
    try container.encode(createdAt, forKey: .createdAt)
    try container.encode(updatedAt, forKey: .updatedAt)
    try container.encode(lastActivityAt, forKey: .lastActivityAt)
    try container.encodeIfPresent(lastMessage, forKey: .lastMessage)
    try container.encodeIfPresent(lastReadMsgId, forKey: .lastReadMsgId)
    try container.encode(unreadCount, forKey: .unreadCount)
    try container.encode(unreadCountCapped, forKey: .unreadCountCapped)
    try container.encode(myCapabilities, forKey: .myCapabilities)
  }
}
/// One page returned by `GET /chat/v1/channels`.
public struct ChannelListPage: Codable, Equatable, Sendable {
  public let channels: [ChannelSummary]
  public let nextCursor: String?
  public init(channels: [ChannelSummary], nextCursor: String? = nil) {
    self.channels = channels
    self.nextCursor = nextCursor
  }
  static func decode(_ wire: JSONValue) throws -> ChannelListPage {
    guard case .array(let rawChannels) = wire["channels"] else {
      throw KithwireError(5000, "Invalid channel list page")
    }
    let rawCursor = wire["next_cursor"]
    let nextCursor: String?
    switch rawCursor {
    case .null: nextCursor = nil
    case .string(let cursor): nextCursor = cursor
    default: throw KithwireError(5000, "Invalid next_cursor")
    }
    return ChannelListPage(
      channels: try rawChannels.map(ChannelSummary.decode), nextCursor: nextCursor)
  }
  private enum CodingKeys: String, CodingKey {
    case channels
    case nextCursor = "next_cursor"
  }
}
/// Query parameters for `GET /chat/v1/channels`.
public struct ListChannelsParams: Equatable, Sendable {
  public var cursor: String?
  public var limit: Int?
  public var status: String?
  public var type: String?
  public init(
    cursor: String? = nil, limit: Int? = nil, status: String? = nil, type: String? = nil
  ) {
    self.cursor = cursor
    self.limit = limit
    self.status = status
    self.type = type
  }
}
/// Query parameters for `GET /chat/v1/channels/unread`.
public struct UnreadSummaryParams: Equatable, Sendable {
  public var status: String?
  public var type: String?
  public init(status: String? = nil, type: String? = nil) {
    self.status = status
    self.type = type
  }
}
/// Aggregated unread counts returned by `GET /chat/v1/channels/unread`.
public struct UnreadSummary: Codable, Equatable, Sendable {
  public let unreadChannels: Int
  public let unreadMessages: Int
  public let capped: Bool
  public static let zero = UnreadSummary(unreadChannels: 0, unreadMessages: 0, capped: false)
  public init(unreadChannels: Int, unreadMessages: Int, capped: Bool = false) {
    self.unreadChannels = unreadChannels
    self.unreadMessages = unreadMessages
    self.capped = capped
  }
  static func decode(_ wire: JSONValue) throws -> UnreadSummary {
    guard case .object(let obj) = wire else {
      throw KithwireError(5000, "Invalid unread summary")
    }
    guard case .integer(let channels) = wire["unread_channels"], channels >= 0 else {
      throw KithwireError(5000, "Invalid unread_channels")
    }
    guard case .integer(let messages) = wire["unread_messages"], messages >= 0 else {
      throw KithwireError(5000, "Invalid unread_messages")
    }
    let capped: Bool
    if let rawCapped = obj["capped"] {
      guard case .bool(let flag) = rawCapped else {
        throw KithwireError(5000, "Invalid capped")
      }
      capped = flag
    } else {
      capped = false
    }
    return UnreadSummary(
      unreadChannels: Int(channels), unreadMessages: Int(messages), capped: capped)
  }
  private enum CodingKeys: String, CodingKey {
    case unreadChannels = "unread_channels"
    case unreadMessages = "unread_messages"
    case capped
  }
  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    unreadChannels = try container.decode(Int.self, forKey: .unreadChannels)
    unreadMessages = try container.decode(Int.self, forKey: .unreadMessages)
    capped = try container.decodeIfPresent(Bool.self, forKey: .capped) ?? false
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
