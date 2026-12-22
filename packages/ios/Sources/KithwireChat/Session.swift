import Foundation

/// Whether what Kithwire persisted without an identity (cached messages) may be used by the identity
/// connecting.
enum StoredSession {
  /// Nothing was recorded: no earlier session to reuse.
  case absent
  case reusable
  /// It belongs to another identity, is older than the stale threshold or cannot be read.
  case discard
}

/// The `kithwire_meta` record (the key and shape the TS SDK uses): who last synced through this
/// storage, by `KithwireKeys.storageScope`, and when.
enum SessionRecord {
  private static let key = "kithwire_meta"

  static func classify(
    _ storage: CacheStorage, scope: String, now: Int64, staleAfter: TimeInterval
  ) throws -> StoredSession {
    guard let data = try storage.getItem(key) else { return .absent }
    guard let meta = try? JSONValue.parse(data), case .string(let owner) = meta["scope"],
      case .integer(let savedAt) = meta["lastSyncTimestamp"]
    else { return .discard }
    // A time no clock reaches is unreadable, and subtracting it must not overflow.
    guard isSafeInteger(savedAt) else { return .discard }
    let (age, overflow) = now.subtractingReportingOverflow(savedAt)
    let fresh = !overflow && Double(age) <= staleAfter * 1000
    return KithwireKeys.same(owner, scope) && fresh ? .reusable : .discard
  }

  static func write(_ storage: CacheStorage, scope: String, now: Int64) throws {
    let meta = JSONValue.object(["lastSyncTimestamp": .integer(now), "scope": .string(scope)])
    try storage.setItem(key, meta.data())
  }
}

/// Whether `value` is an integer a JavaScript number holds exactly (within ±(2^53 − 1)): stored
/// times and orders beyond it were not written by a Kithwire SDK, and are unreadable.
func isSafeInteger(_ value: Int64) -> Bool {
  (-9_007_199_254_740_991...9_007_199_254_740_991).contains(value)
}

/// A request or `connect` that belonged to an identity, or a connection attempt, that has ended
/// since it started: another user connected, the session was refused or `disconnect()` was called.
public struct RequestSupersededError: Error, LocalizedError, Sendable {
  public init() {}
  public var errorDescription: String? { "Request superseded" }
}

/// A send that waited longer than `ChatClientOptions.staleThreshold` for its acknowledgement.
public struct SendExpiredError: Error, LocalizedError, Sendable {
  public init() {}
  public var errorDescription: String? { "Message send expired" }
}

/// Why everything loaded for the signed-in identity must be dropped, published as the payload of
/// the `identity.reset` event: another identity connected (`switched`: another user, or the same
/// user id in another Application or on another gateway), the session was refused for good
/// (`unauthorized`), or someone connected after such a refusal (`signedIn`).
public enum IdentityReset: String, Sendable {
  case switched
  case unauthorized
  case signedIn = "signed_in"
}
