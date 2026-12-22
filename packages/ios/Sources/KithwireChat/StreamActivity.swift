import Foundation

/// The text of an `activity` Stream: a JSON array of `{id, label, status, tool_call_id?}`.
enum StreamActivity {
  private static let statuses: Set<String> = ["pending", "running", "done", "error"]

  /// The parsed items, or nil unless the text is a valid activity list (docs/protocol.md).
  static func parse(_ text: String) -> JSONValue? {
    guard let value = try? JSONValue.parse(Data(text.utf8)), case .array(let items) = value,
      items.count <= ProtocolLimits.activityMaxItems, items.allSatisfy(isItem)
    else { return nil }
    return value
  }

  static func isItem(_ item: JSONValue) -> Bool {
    !item["id"].string.isEmpty && !item["label"].string.isEmpty
      && statuses.contains(item["status"].string)
  }
}
