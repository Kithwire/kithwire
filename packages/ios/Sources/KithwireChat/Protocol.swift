import Foundation

public enum ClientFrameType: String, Codable, CaseIterable, Sendable {
  case messageSend = "message.send"
  case messageUpdate = "message.update"
  case messageDelete = "message.delete"
  case typingStart = "typing.start"
  case typingStop = "typing.stop"
  case readUpdate = "read.update"
  case syncRequest = "sync.request"
  case streamUpdate = "stream.update"
  case streamEnd = "stream.end"
  case cardAction = "card.action"
}
public struct ClientFrame: Codable, Sendable {
  public let type: ClientFrameType
  public let payload: JSONValue
  public init(type: ClientFrameType, fields: JSONObject) throws {
    self.type = type
    var fields = fields
    fields["type"] = .string(type.rawValue)
    payload = .object(fields)
    try ProtocolValidation.validate(payload)
  }
  public init(from decoder: Decoder) throws {
    payload = try JSONValue(from: decoder)
    guard let type = ClientFrameType(rawValue: payload["type"].string) else {
      throw KithwireError(4000, "Unknown client frame")
    }
    self.type = type
    try ProtocolValidation.validate(payload)
  }
  public func encode(to encoder: Encoder) throws { try payload.encode(to: encoder) }
}
public enum ProtocolValidation {
  private static let schemas: JSONValue = {
    guard let url = Bundle.module.url(forResource: "frame-schemas", withExtension: "json"),
      let data = try? Data(contentsOf: url), let schema = try? JSONValue.parse(data)
    else { preconditionFailure("Missing generated Kithwire wire schemas") }
    return schema
  }()
  public static func validate(_ frame: JSONValue) throws {
    let schema = schemas[frame["type"].string]
    guard schema != .null, JSONSchema.matches(frame, schema) else {
      throw KithwireError(4000, "Invalid client frame")
    }
    // JSON has no NaN or Infinity: no gateway could read such a frame.
    if MessageSendLimits.holdsNonFiniteNumber(frame) {
      throw KithwireError(4000, "JSON holds a number that is not finite")
    }
    for key in ["metadata", "data"] {
      if frame[key] != .null, JavaScriptJSON.byteCount(frame[key]) > ProtocolLimits.jsonMaxBytes {
        throw KithwireError(4000, "JSON exceeds 10 KB")
      }
    }
  }
}
/// The rules a `message.send` keeps to, the gateway's as the TypeScript `messageSendProblem`
/// checks them: its schema (known fields, UUID ids, a message id as `parent_id`, `ref` and
/// `custom_type` lengths in code points), its body rules (files go over REST, text needs content,
/// content within 5,000 UTF-16 units, the metadata cap and its reserved `_actions` key), no NUL in
/// any string and the size of the frame, measured as the gateway's `JSON.stringify` writes it
/// (`JavaScriptJSON`). A send without `msg_type` is text, one without `content` empty, as the
/// gateway reads them. New sends and restored ones are held to the same rule, so nothing is stored
/// that no run could send.
enum MessageSendLimits {
  static func validate(content: String, metadata: JSONObject) throws {
    guard content.utf16.count <= ProtocolLimits.contentMaxUTF16Units,
      metadata["_actions"] == nil,
      !holdsNonFiniteNumber(.object(metadata)),
      !nestsDeeper(.object(metadata), than: ProtocolLimits.jsonMaxDepth),
      JavaScriptJSON.byteCount(.object(metadata)) <= ProtocolLimits.jsonMaxBytes
    else { throw KithwireError(4000, "Message exceeds limits or contains reserved metadata") }
  }
  static func validate(frame: JSONValue) throws {
    try ProtocolValidation.validate(frame)
    // The schema has checked their types when present.
    let type = frame.object["msg_type"]?.string ?? "text"
    let content = frame.object["content"]?.string ?? ""
    if type == "file" || !frame["attachments"].array.isEmpty {
      throw KithwireError(
        4000, "File messages and attachments are sent with REST POST /channels/:id/messages")
    }
    if type == "text" && content.isEmpty {
      throw KithwireError(4000, "Text messages must have content")
    }
    try validate(content: content, metadata: frame["metadata"].object)
    if containsNul(frame) { throw KithwireError(4000, "Text must hold no NUL") }
    guard JavaScriptJSON.byteCount(frame) <= ProtocolLimits.frameMaxBytes else {
      throw KithwireError(4000, "Frame exceeds \(ProtocolLimits.frameMaxBytes) bytes")
    }
  }
  /// Whether `value` holds a NaN or an infinity, which JSON cannot carry.
  static func holdsNonFiniteNumber(_ value: JSONValue) -> Bool {
    var pending = [value]
    while let next = pending.popLast() {
      switch next {
      case .number(let number): if !number.isFinite { return true }
      case .array(let items): pending.append(contentsOf: items)
      case .object(let fields): pending.append(contentsOf: fields.values)
      default: continue
      }
    }
    return false
  }
  /// Whether any string in `value`, keys included, holds a NUL: Postgres stores none.
  static func containsNul(_ value: JSONValue) -> Bool {
    var pending = [value]
    while let next = pending.popLast() {
      switch next {
      case .string(let text): if text.unicodeScalars.contains("\u{0}") { return true }
      case .array(let items): pending.append(contentsOf: items)
      case .object(let fields):
        if fields.keys.contains(where: { $0.unicodeScalars.contains("\u{0}") }) { return true }
        pending.append(contentsOf: fields.values)
      default: continue
      }
    }
    return false
  }
  /// Whether `value` nests objects or arrays deeper than `max`, counted as the gateway counts:
  /// the value itself is one level. Iterative, so no input can exhaust the stack.
  static func nestsDeeper(_ value: JSONValue, than max: Int) -> Bool {
    var pending: [(JSONValue, Int)] = [(value, 0)]
    while let (next, depth) = pending.popLast() {
      let children: [JSONValue]
      switch next {
      case .object(let fields): children = Array(fields.values)
      case .array(let items): children = items
      default: continue
      }
      if depth + 1 > max { return true }
      pending.append(contentsOf: children.map { ($0, depth + 1) })
    }
    return false
  }
}
@MainActor final class SlidingWindow {
  private var times: [Date] = []
  func take(limit: Int, seconds: TimeInterval) throws {
    let now = Date()
    times.removeAll { now.timeIntervalSince($0) >= seconds }
    guard times.count < limit else { throw KithwireError(4029, "Client rate limit exceeded") }
    times.append(now)
  }
}
