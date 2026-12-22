import Foundation

/// The names Kithwire gives what it stores, shared with the TypeScript SDK (`storage/kithwire-keys.ts`).
public enum KithwireKeys {
  static let prefix = "kithwire_"
  static let queuePrefix = "kithwire_queue_"

  /// The name of an identity in storage: one user of one Application on one gateway. JSON keeps
  /// the parts apart whatever characters they contain, and no scope is the beginning of another.
  /// The gateway is named by its canonical root (`GatewayURL.canonical`).
  public static func storageScope(gatewayURL: String, applicationId: String?, userId: String)
    -> String
  {
    // Every spelling of one gateway root names one scope, as in the TypeScript SDK.
    jsonArray([
      jsonString(GatewayURL.canonical(gatewayURL)), applicationId.map(jsonString) ?? "null",
      jsonString(userId),
    ])
  }

  /// Whether `a` and `b` are the same bytes. Swift's `==` and `hasPrefix` compare canonical
  /// equivalence ("é" precomposed equals "e" + U+0301); identities and keys are compared byte by
  /// byte, as the TypeScript SDK and the gateway compare them.
  public static func same(_ a: String, _ b: String) -> Bool { a.utf8.elementsEqual(b.utf8) }

  /// Whether `value` begins with the bytes of `prefix`.
  static func starts(_ value: String, with prefix: String) -> Bool {
    value.utf8.starts(with: prefix.utf8)
  }

  /// What every key of `scope`'s queued sends begins with.
  public static func queueKeyPrefix(_ scope: String) -> String { "\(queuePrefix)\(scope):" }

  /// Whether `key` holds a queued send of some identity.
  public static func isQueueEntryKey(_ key: String) -> Bool {
    starts(key, with: "\(queuePrefix)[")
  }

  /// The key of a send among one user's: the gateway deduplicates on (channel, sender,
  /// `client_msg_id`), so one `client_msg_id` used in two channels is two sends.
  public static func sendKey(channelId: String, clientMsgId: String) -> String {
    jsonArray([jsonString(channelId), jsonString(clientMsgId)])
  }

  static func sendKey(_ frame: JSONValue) -> String {
    sendKey(channelId: frame["channel_id"].string, clientMsgId: frame["client_msg_id"].string)
  }

  private static func jsonArray(_ items: [String]) -> String {
    "[" + items.joined(separator: ",") + "]"
  }

  /// A string as JavaScript's `JSON.stringify` writes it: only quotes, backslashes and control
  /// characters are escaped; everything else (slashes, non-ASCII) is written as it is.
  static func jsonString(_ value: String) -> String {
    var out = "\""
    for scalar in value.unicodeScalars {
      switch scalar {
      case "\"": out += "\\\""
      case "\\": out += "\\\\"
      case "\u{08}": out += "\\b"
      case "\u{0C}": out += "\\f"
      case "\n": out += "\\n"
      case "\r": out += "\\r"
      case "\t": out += "\\t"
      default:
        if scalar.value < 0x20 {
          out += String(format: "\\u%04x", scalar.value)
        } else {
          out.unicodeScalars.append(scalar)
        }
      }
    }
    return out + "\""
  }
}

/// Removes every unanswered send stored for one identity, whichever client made it: the ones a
/// client would otherwise send when that identity connects next. For a host's logout; Kithwire never
/// calls it, because another client of the same identity may still be waiting to send them. Call
/// it after `disconnect()`.
public func clearStoredSends(
  _ storage: CacheStorage, gatewayURL: URL, applicationId: String?, userId: String
) throws {
  let prefix = KithwireKeys.queueKeyPrefix(
    KithwireKeys.storageScope(
      gatewayURL: gatewayURL.absoluteString, applicationId: applicationId, userId: userId))
  for key in try storage.getAllKeys() where KithwireKeys.starts(key, with: prefix) {
    try storage.removeItem(key)
  }
}
