import Foundation

/// What a Message shows of an Agent: its reasoning, its activity list and whether it is still
/// streaming (the rules of the TypeScript `getAgentExtras`). Agent presentation follows the
/// sender's `Participant.isAgent`; message metadata alone never makes one.
public struct AgentExtras: Equatable, Sendable {
  public var reasoning: String?
  public var activity: [JSONValue]?
  /// The message is a live Stream placeholder.
  public var streaming: Bool

  /// The extras of `message`, or nil unless its sender is an Agent participant: from the Stream
  /// snapshot while it is live, or from `metadata.reasoning` / `metadata.activity` on a persisted
  /// Message.
  public static func of(_ message: Message, senderIsAgent: Bool) -> AgentExtras? {
    guard senderIsAgent else { return nil }
    if message.isStream, let stream = message.metadata["stream"]?.object {
      return AgentExtras(
        reasoning: stream["reasoning"]?.string.nonEmpty,
        activity: stream["activity"].flatMap { $0.array.isEmpty ? nil : $0.array },
        streaming: true)
    }
    let reasoning = message.metadata["reasoning"]?.string.nonEmpty
    var activity: [JSONValue]?
    if case .array(let items)? = message.metadata["activity"], !items.isEmpty,
      items.allSatisfy(StreamActivity.isItem)
    {
      activity = items
    }
    guard reasoning != nil || activity != nil else { return nil }
    return AgentExtras(reasoning: reasoning, activity: activity, streaming: false)
  }
}

extension AgentExtras {
  /// The card registry keys that replace an Agent's reasoning panel and activity list. They
  /// name Agent presentation, never a Custom Card type.
  public static let rendererKeys: Set<String> = ["agent.reasoning", "agent.activity"]

  /// The registry key a custom message of `customType` renders with, or nil when it has none
  /// or names one of the `rendererKeys`.
  public static func cardType(of customType: String?) -> String? {
    guard let customType, !rendererKeys.contains(customType) else { return nil }
    return customType
  }

  /// The Agent participants of `channelId` after `event`: one that joins or is updated as an
  /// Agent is added; one updated as a member, or that leaves, is removed.
  public static func agentIds(
    _ ids: AgentSet, after event: ChatEvent, in channelId: String
  ) -> AgentSet {
    guard KithwireKeys.same(event.payload["channel_id"].string, channelId) else { return ids }
    var next = ids
    let user = event.payload["user_id"].string
    switch event.type {
    case "participant.joined", "participant.updated":
      if Participant(wire: event.payload).isAgent { next.insert(user) } else { next.remove(user) }
    case "participant.left": next.remove(user)
    default: break
    }
    return next
  }
}

/// A user id as a dictionary key or set member, compared by its bytes (`KithwireKeys.same`): two ids
/// that differ only in Unicode normalization are two users, as they are to the gateway.
public struct UserKey: Hashable, Sendable {
  public let userId: String
  private let bytes: [UInt8]
  public init(_ userId: String) {
    self.userId = userId
    bytes = Array(userId.utf8)
  }
  public static func == (a: UserKey, b: UserKey) -> Bool { a.bytes == b.bytes }
  public func hash(into hasher: inout Hasher) { hasher.combine(bytes) }
}

/// User ids of Agent participants, kept apart by their bytes: two ids that differ only in Unicode
/// normalization are two users, one of which may be an Agent and the other not.
public struct AgentSet: Equatable, Sendable, ExpressibleByArrayLiteral {
  private var ids: Set<[UInt8]>
  public init<Ids: Sequence>(_ userIds: Ids) where Ids.Element == String {
    ids = Set(userIds.map { Array($0.utf8) })
  }
  public init(arrayLiteral userIds: String...) { self.init(userIds) }
  public var isEmpty: Bool { ids.isEmpty }
  public func contains(_ userId: String) -> Bool { ids.contains(Array(userId.utf8)) }
  public mutating func insert(_ userId: String) { ids.insert(Array(userId.utf8)) }
  public mutating func remove(_ userId: String) { ids.remove(Array(userId.utf8)) }
}

/// One channel's Agent participants, from its participant snapshot (a channel GET) and the
/// participant events received since. An event received while a snapshot is on its way is
/// applied again on top of it, so an older response never undoes a newer event.
public struct ChannelAgents: Sendable {
  public let channelId: String
  public private(set) var ids = AgentSet()
  /// The UI reads names from the same ordered snapshot and event stream as Agent badges.
  package private(set) var participants: [Participant] = []
  /// The events received since the oldest snapshot still on its way began.
  private var events: [ChatEvent] = []
  /// How many events were received before `events[0]`.
  private var dropped = 0
  /// For each snapshot on its way, how many events had been received when it began.
  private var loads: [Int: Int] = [:]
  /// The token of the newest read whose snapshot was applied: an older one's answer is stale.
  private var applied = 0

  public init(channelId: String) { self.channelId = channelId }

  /// Begins a snapshot read; pass the token to `finishLoad`. Tokens are unique in the process,
  /// so a read another tracker began (one this value replaced) never ends one of this one's.
  public mutating func beginLoad() -> Int {
    let token = LoadTokens.shared.next()
    loads[token] = dropped + events.count
    return token
  }

  /// Applies a participant event (any other is ignored).
  public mutating func apply(_ event: ChatEvent) {
    guard KithwireKeys.same(event.payload["channel_id"].string, channelId),
      ["participant.joined", "participant.updated", "participant.left"].contains(event.type)
    else { return }
    updateMember(event)
    if !loads.isEmpty { events.append(event) }
  }

  private mutating func updateMember(_ event: ChatEvent) {
    ids = AgentExtras.agentIds(ids, after: event, in: channelId)
    let user = event.payload["user_id"].string
    let index = participants.firstIndex { KithwireKeys.same($0.userId, user) }
    if event.type == "participant.left" {
      if let index { participants.remove(at: index) }
      return
    }
    var member = Participant(wire: event.payload)
    if let index {
      // Role updates carry no profile. A later full snapshot can still clear the name.
      if member.nickname == nil { member.nickname = participants[index].nickname }
      participants[index] = member
    } else {
      participants.append(member)
    }
  }

  /// Ends the read `token` began with the participants it answered (nil when it failed): they
  /// replace the Agents known, with every event received since it began applied on top. A token
  /// this value did not hand out (another tracker's, another identity's screen) changes nothing,
  /// and neither does a read older than one whose snapshot was applied already. Answers whether
  /// the answer was applied: only then is the rest of that read (the channel's title, its
  /// members) newer than what is shown.
  @discardableResult
  public mutating func finishLoad(_ token: Int, participants: [Participant]?) -> Bool {
    guard let start = loads.removeValue(forKey: token) else { return false }
    var appliedNow = false
    if let participants, token > applied {
      applied = token
      appliedNow = true
      self.participants = participants
      ids = AgentSet(participants.filter(\.isAgent).map(\.userId))
      for event in events.dropFirst(start - dropped) {
        updateMember(event)
      }
    }
    let oldest = loads.values.min() ?? dropped + events.count
    events.removeFirst(oldest - dropped)
    dropped = oldest
    return appliedNow
  }
}

/// The tokens of every `ChannelAgents` read in the process, each handed out once.
private final class LoadTokens: @unchecked Sendable {
  static let shared = LoadTokens()
  private let lock = NSLock()
  private var last = 0
  func next() -> Int {
    lock.lock()
    defer { lock.unlock() }
    last += 1
    return last
  }
}

extension Message {
  /// Whether `userId` sent this message, its id compared byte by byte (`KithwireKeys.same`).
  public func isSent(by userId: String) -> Bool { KithwireKeys.same(senderId, userId) }

  /// Whether `userId` may see this message: when `metadata.visible_to` is a list of user ids, only
  /// they may (a client-side hint, the rule of the TypeScript `isVisibleTo`); ids are compared
  /// byte by byte.
  public func isVisible(to userId: String) -> Bool {
    guard case .array(let allowed)? = metadata["visible_to"] else { return true }
    let ids = allowed.compactMap { value -> String? in
      if case .string(let id) = value { return id }
      return nil
    }
    guard ids.count == allowed.count else { return true }
    return ids.contains { KithwireKeys.same($0, userId) }
  }
}

extension String {
  fileprivate var nonEmpty: String? { isEmpty ? nil : self }
}
