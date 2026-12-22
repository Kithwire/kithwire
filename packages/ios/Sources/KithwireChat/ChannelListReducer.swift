import Foundation

/// Actions accepted by `channelListReducer(_:_:)` (core `channel/channel-list-reducer.ts`).
public enum ChannelListAction: Sendable {
  case replace([ChannelSummary])
  case reconcilePage([ChannelSummary])
  case appendPage([ChannelSummary])
  case upsert(ChannelSummary)
  case messageNew(message: Message, currentUserId: String)
  case messageUpdated(
    channelId: String, messageId: Int64, content: String, metadata: JSONObject, updatedAt: String)
  case messageDeleted(channelId: String, messageId: Int64)
  case readUpdated(channelId: String, userId: String, lastReadMsgId: Int64, currentUserId: String)
  case capabilities(channelId: String, capabilities: [String])
  case participantJoined(channelId: String, participant: Participant)
  case participantUpdated(channelId: String, participant: Participant)
  case participantLeft(channelId: String, userId: String, currentUserId: String)
  case remove(channelId: String)
  case reset
}

private let maxTitlePeers = 3

private func trimmedNonEmpty(_ value: String?) -> String? {
  guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines),
    !trimmed.isEmpty
  else { return nil }
  return trimmed
}

/// Canonical cross-SDK display title for a channel row:
/// 1. `metadata["name"]` (trimmed non-empty)
/// 2. `metadata["title"]` (trimmed non-empty)
/// 3. Comma-joined display names of active participants other than `currentUserId`
///    (up to 3, with ` +N` suffix for additional peers)
/// 4. `fallback` (default `"Channel"`). Never interprets opaque `channel.type`.
public func resolveChannelTitle(
  _ channel: ChannelSummary,
  currentUserId: String?,
  resolveName: ((String) -> String?)? = nil,
  fallback: String = "Channel"
) -> String {
  if let fromName = trimmedNonEmpty(channel.metadata["name"]?.string) {
    return fromName
  }
  if let fromTitle = trimmedNonEmpty(channel.metadata["title"]?.string) {
    return fromTitle
  }

  let peers: [Participant]
  if let currentUserId {
    peers = channel.participants.filter { !KithwireKeys.same($0.userId, currentUserId) }
  } else {
    peers = channel.participants
  }
  guard !peers.isEmpty else { return fallback }

  let shown = peers.prefix(maxTitlePeers).map { p -> String in
    if let resolved = trimmedNonEmpty(resolveName?(p.userId)) {
      return resolved
    }
    if let nick = trimmedNonEmpty(p.nickname) {
      return nick
    }
    return p.userId
  }
  let totalPeers = max(
    peers.count,
    max(channel.participantCount, channel.participants.count) - (currentUserId != nil ? 1 : 0))
  let overflow = totalPeers - shown.count
  let joined = shown.joined(separator: ", ")
  return overflow > 0 ? "\(joined) +\(overflow)" : joined
}

/// Honest total-unread badge text for `GET /chat/v1/channels/unread`.
/// Never shows `99+` when `capped` is caused only by >1,000 channels with low
/// observed unread counts: shows `"<n>+"` as a truthful lower bound instead.
public func formatUnreadTotalBadge(_ unreadMessages: Int, capped: Bool) -> String? {
  guard unreadMessages > 0 else { return nil }
  if unreadMessages > ProtocolLimits.channelUnreadCap {
    return "\(ProtocolLimits.channelUnreadCap)+"
  }
  return capped ? "\(unreadMessages)+" : String(unreadMessages)
}

/// Per-channel unread badge text (`1..99` or `99+`).
public func formatChannelUnreadBadge(_ unreadCount: Int, capped: Bool) -> String? {
  guard unreadCount > 0 || capped else { return nil }
  if capped || unreadCount > ProtocolLimits.channelUnreadCap {
    return "\(ProtocolLimits.channelUnreadCap)+"
  }
  return String(unreadCount)
}

private enum ActivityTimestamp {
  private static let lock = NSLock()
  private static let fractional: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter
  }()
  private static let plain = ISO8601DateFormatter()

  static func timeInterval(_ iso: String) -> Double {
    guard !iso.isEmpty else { return -.infinity }
    lock.lock()
    defer { lock.unlock() }
    if let date = fractional.date(from: iso) ?? plain.date(from: iso) {
      return date.timeIntervalSince1970
    }
    return -.infinity
  }
}

/// Descending inbox order matching `GET /chat/v1/channels`:
/// parsed `lastActivityAt` instant DESC (never textual offset), then `id DESC`.
public func compareChannelSummaries(_ a: ChannelSummary, _ b: ChannelSummary) -> Bool {
  if !KithwireKeys.same(a.lastActivityAt, b.lastActivityAt) {
    let tsA = ActivityTimestamp.timeInterval(a.lastActivityAt)
    let tsB = ActivityTimestamp.timeInterval(b.lastActivityAt)
    if tsA != tsB { return tsA > tsB }
    // Equal instants (e.g. "+00:00" vs "Z") break ties strictly by id DESC, matching SQL.
  }
  if !KithwireKeys.same(a.id, b.id) {
    return b.id.utf16.lexicographicallyPrecedes(a.id.utf16)
  }
  return false
}

private func sortChannels(_ channels: [ChannelSummary]) -> [ChannelSummary] {
  channels.sorted(by: compareChannelSummaries)
}

/// Enforces monotonic `lastReadMsgId` when applying an authoritative server row.
private func withMonotonicRead(
  _ existing: ChannelSummary?, _ incoming: ChannelSummary
) -> ChannelSummary {
  guard let existingRead = existing?.lastReadMsgId, existingRead > 0 else { return incoming }
  if let incomingRead = incoming.lastReadMsgId, incomingRead >= existingRead {
    return incoming
  }
  let caughtUp = incoming.lastMessage == nil || existingRead >= incoming.lastMessage!.id
  var result = incoming
  result.lastReadMsgId = existingRead
  if caughtUp {
    result.unreadCount = 0
    result.unreadCountCapped = false
  }
  return result
}

private func mergeAppendedPageEntry(
  _ existing: ChannelSummary, _ incoming: ChannelSummary
) -> ChannelSummary {
  let existingMsgId = existing.lastMessage?.id ?? 0
  let incomingMsgId = incoming.lastMessage?.id ?? 0
  if compareChannelSummaries(existing, incoming) || existingMsgId > incomingMsgId {
    return existing
  }
  return withMonotonicRead(existing, incoming)
}

private func applyParticipantUpsert(
  _ channels: [ChannelSummary],
  channelId: String,
  participant: Participant,
  allowInsert: Bool
) -> [ChannelSummary] {
  guard let idx = channels.firstIndex(where: { $0.id == channelId }) else { return channels }
  var current = channels[idx]
  if let existingIdx = current.participants.firstIndex(where: {
    KithwireKeys.same($0.userId, participant.userId)
  }) {
    let prev = current.participants[existingIdx]
    let merged = Participant(
      userId: participant.userId,
      role: participant.role,
      metadata: participant.metadata,
      joinedAt: participant.joinedAt,
      isOnline: participant.isOnline,
      nickname: participant.nickname ?? prev.nickname,
      profileUrl: participant.profileUrl ?? prev.profileUrl
    )
    current.participants[existingIdx] = merged
    var next = channels
    next[idx] = current
    return next
  }
  guard allowInsert else { return channels }
  // Only increment participantCount when the preview list was complete; if it
  // was already truncated (> 10), avoid double-counting an existing hidden member.
  let previewComplete = current.participants.count == current.participantCount
  if current.participants.count < ProtocolLimits.channelListMaxPreviewParticipants {
    current.participants.append(participant)
  }
  if previewComplete {
    current.participantCount += 1
  }
  var next = channels
  next[idx] = current
  return next
}

/// Pure, cross-SDK state transition for an end-user channel list.
/// Verified by shared conformance fixtures across TypeScript, Swift, and Kotlin.
public func channelListReducer(
  _ channels: [ChannelSummary], _ action: ChannelListAction
) -> [ChannelSummary] {
  switch action {
  case .reset:
    return []

  case .replace(let incoming):
    var seen: [String: ChannelSummary] = [:]
    for channel in incoming where seen[channel.id] == nil {
      seen[channel.id] = channel
    }
    return sortChannels(Array(seen.values))

  case .reconcilePage(let incoming):
    var byId: [String: ChannelSummary] = [:]
    for channel in channels { byId[channel.id] = channel }
    for channel in incoming {
      byId[channel.id] = withMonotonicRead(byId[channel.id], channel)
    }
    return sortChannels(Array(byId.values))

  case .appendPage(let incoming):
    guard !incoming.isEmpty else { return channels }
    var byId: [String: ChannelSummary] = [:]
    for channel in channels { byId[channel.id] = channel }
    for channel in incoming {
      if let existing = byId[channel.id] {
        byId[channel.id] = mergeAppendedPageEntry(existing, channel)
      } else {
        byId[channel.id] = channel
      }
    }
    return sortChannels(Array(byId.values))

  case .upsert(let channel):
    var next = channels.filter { $0.id != channel.id }
    next.append(channel)
    return sortChannels(next)

  case .remove(let channelId):
    return channels.filter { $0.id != channelId }

  case .messageNew(let message, let currentUserId):
    guard message.id > 0, !message.isDeleted else { return channels }
    guard message.isVisible(to: currentUserId) else { return channels }
    guard let idx = channels.firstIndex(where: { $0.id == message.channelId }) else {
      return channels
    }
    var current = channels[idx]
    if current.lastMessage?.id == message.id {
      return channels
    }
    let isNewerLast = current.lastMessage == nil || message.id > current.lastMessage!.id
    let countsAsUnread =
      !KithwireKeys.same(message.senderId, currentUserId)
      && message.type != "system"
      && (current.lastReadMsgId == nil || message.id > current.lastReadMsgId!)
    guard isNewerLast || countsAsUnread else { return channels }

    if countsAsUnread {
      if current.unreadCount >= ProtocolLimits.channelUnreadCap {
        current.unreadCount = ProtocolLimits.channelUnreadCap
        current.unreadCountCapped = true
      } else {
        current.unreadCount += 1
      }
    }
    if isNewerLast {
      // Match SQL's COALESCE(lm.created_at, c.created_at) where lm is the highest-ID
      // non-deleted message.
      current.lastActivityAt = message.createdAt
      current.lastMessage = message
    }
    var next = channels
    next[idx] = current
    return isNewerLast ? sortChannels(next) : next

  case .messageUpdated(let channelId, let messageId, let content, let metadata, let updatedAt):
    guard let idx = channels.firstIndex(where: { $0.id == channelId }) else { return channels }
    var current = channels[idx]
    guard var last = current.lastMessage, last.id == messageId else { return channels }
    if ActivityTimestamp.timeInterval(updatedAt) < ActivityTimestamp.timeInterval(last.updatedAt) {
      return channels
    }
    last.content = content
    last.metadata = metadata
    last.updatedAt = updatedAt
    current.lastMessage = last
    var next = channels
    next[idx] = current
    return next

  case .messageDeleted(let channelId, let messageId):
    guard let idx = channels.firstIndex(where: { $0.id == channelId }) else { return channels }
    var current = channels[idx]
    guard var last = current.lastMessage, last.id == messageId, !last.isDeleted else {
      return channels
    }
    last.isDeleted = true
    last.content = ""
    current.lastMessage = last
    var next = channels
    next[idx] = current
    return next

  case .readUpdated(let channelId, let userId, let lastReadMsgId, let currentUserId):
    guard KithwireKeys.same(userId, currentUserId) else { return channels }
    guard let idx = channels.firstIndex(where: { $0.id == channelId }) else { return channels }
    var current = channels[idx]
    if let existing = current.lastReadMsgId, lastReadMsgId <= existing {
      return channels
    }
    let caughtUp = current.lastMessage == nil || lastReadMsgId >= current.lastMessage!.id
    current.lastReadMsgId = lastReadMsgId
    if caughtUp {
      current.unreadCount = 0
      current.unreadCountCapped = false
    }
    var next = channels
    next[idx] = current
    return next

  case .capabilities(let channelId, let capabilities):
    guard let idx = channels.firstIndex(where: { $0.id == channelId }) else { return channels }
    if !capabilities.contains("channel.read") {
      return channels.filter { $0.id != channelId }
    }
    var next = channels
    next[idx].myCapabilities = capabilities
    return next

  case .participantJoined(let channelId, let participant):
    return applyParticipantUpsert(
      channels, channelId: channelId, participant: participant, allowInsert: true)

  case .participantUpdated(let channelId, let participant):
    return applyParticipantUpsert(
      channels, channelId: channelId, participant: participant, allowInsert: false)

  case .participantLeft(let channelId, let userId, let currentUserId):
    if KithwireKeys.same(userId, currentUserId) {
      return channels.filter { $0.id != channelId }
    }
    guard let idx = channels.firstIndex(where: { $0.id == channelId }) else { return channels }
    var current = channels[idx]
    guard current.participants.contains(where: { KithwireKeys.same($0.userId, userId) }) else {
      return channels
    }
    current.participants.removeAll { KithwireKeys.same($0.userId, userId) }
    current.participantCount = max(0, current.participantCount - 1)
    var next = channels
    next[idx] = current
    return next
  }
}
