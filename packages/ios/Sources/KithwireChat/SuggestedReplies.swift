import Foundation

/// The short answers an Agent offers with its Message, from `metadata.suggested_replies` (a list of
/// strings). Choosing one sends it as an ordinary text Message of the User who chose it.
public enum SuggestedReplies {
  public static let metadataKey = "suggested_replies"
  public static let maxReplies = 10

  /// The replies to offer below a timeline. Only the newest of `messages` offers any, so an answer
  /// (even one still being sent) takes them away. Its sender must be in `agentIds`, the channel's
  /// Agent participants: any member can write metadata. Entries that are not text, blank entries,
  /// and repeats are left out.
  public static func of(_ messages: [Message], agentIds: AgentSet) -> [String] {
    guard let newest = messages.last, newest.id > 0, !newest.isDeleted,
      agentIds.contains(newest.senderId)
    else { return [] }
    var replies: [String] = []
    for case .string(let value) in newest.metadata[metadataKey]?.array ?? [] {
      let reply = value.trimmingCharacters(in: .whitespacesAndNewlines)
      if !reply.isEmpty, !replies.contains(reply) { replies.append(reply) }
    }
    return Array(replies.prefix(maxReplies))
  }
}
