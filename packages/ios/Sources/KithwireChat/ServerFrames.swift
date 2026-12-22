import Foundation

public enum ServerFrameType: String, Codable, CaseIterable, Sendable {
  case channelCapabilities = "channel.capabilities"
  case connectionEstablished = "connection.established"
  case connectionClosing = "connection.closing"
  case messageAck = "message.ack"
  case messageNew = "message.new"
  case messageUpdated = "message.updated"
  case messageDeleted = "message.deleted"
  case typingUpdate = "typing.update"
  case streamUpdated = "stream.updated"
  case streamEnded = "stream.ended"
  case cardActioned = "card.actioned"
  case cardAck = "card.ack"
  case presenceUpdate = "presence.update"
  case readUpdated = "read.updated"
  case syncResponse = "sync.response"
  case participantJoined = "participant.joined"
  case participantLeft = "participant.left"
  case participantUpdated = "participant.updated"
  case error
}
/// Discriminator-checked wire envelope. Unknown future server frames are ignored by the transport.
public struct ServerFrame: Codable, Sendable {
  public let type: ServerFrameType
  public let payload: JSONValue
  init(type: ServerFrameType, payload: JSONValue) {
    self.type = type
    self.payload = payload
  }
  /// Throws KithwireError(4000) for an unknown type or a frame missing a required field.
  public init(from decoder: Decoder) throws {
    switch ServerFrameDecoder.decode(try JSONValue(from: decoder), channelScoped: true) {
    case .frame(let frame): self = frame
    case .unknown: throw KithwireError(4000, "Unknown server frame")
    case .invalid(_, let detail): throw KithwireError(4000, detail)
    }
  }
  public func encode(to encoder: Encoder) throws { try payload.encode(to: encoder) }
}

/// The outcome of decoding one socket message: unknown types are ignored, invalid ones reported.
enum FrameDecoding {
  case frame(ServerFrame)
  case unknown(String)
  case invalid(DecodeFailure, String)
}

/// Why a socket message is refused (core FrameDecodeFailure, besides unknown_type).
enum DecodeFailure: String {
  case notJson = "not_json"
  case malformed
}

enum ServerFrameDecoder {
  private static let schemas: JSONValue = {
    guard let url = Bundle.module.url(forResource: "server-frame-schemas", withExtension: "json"),
      let data = try? Data(contentsOf: url), let schemas = try? JSONValue.parse(data)
    else { preconditionFailure("Missing generated Kithwire server frame schemas") }
    return schemas
  }()

  /// Decodes one socket message as the TypeScript decoder does (core decode-server-frame.ts): a
  /// JSON object of a known type that satisfies its generated schema and holds only well-formed
  /// UTF-16. Unknown fields are ignored; unknown types, values outside the closed sets (error
  /// codes, capabilities, enums) and anything else are refused.
  static func decode(_ data: Data) -> FrameDecoding {
    let value: JSONValue
    do { value = try JSONParser.parse(data) } catch JSONParseError.loneSurrogate {
      return .invalid(.malformed, "Malformed frame: a string is not well-formed UTF-16")
    } catch { return .invalid(.notJson, "Frame is not a JSON object") }
    guard case .object(let fields) = value else {
      return .invalid(.notJson, "Frame is not a JSON object")
    }
    guard case .string(let wire)? = fields["type"], let type = ServerFrameType(rawValue: wire)
    else { return .unknown(fields["type"].map { "\($0)" } ?? "nil") }
    guard JSONSchema.matches(value, schemas[type.rawValue]) else {
      return .invalid(.malformed, "Malformed \(type.rawValue) frame")
    }
    return .frame(ServerFrame(type: type, payload: value))
  }

  /// CLIENT_ACTIONS (core protocol/client-actions.ts), as the generated schema lists them.
  static let clientActions = Set(
    schemas["channel.capabilities"]["properties"]["capabilities"]["items"]["enum"].array.map(
      \.string))

  /// Checks only the fields the SDK acts on, for frames that did not come off the socket:
  /// MessageCollection.apply (the conformance reducer vectors carry partial frames) and
  /// ServerFrame decoding. `channelScoped` also requires the `channel_id` the client routes on.
  static func decode(_ value: JSONValue, channelScoped: Bool) -> FrameDecoding {
    guard case .object = value else { return .invalid(.notJson, "Not a JSON object") }
    let wire = value["type"].string
    guard let type = ServerFrameType(rawValue: wire) else { return .unknown(wire) }
    var fields = required(type)
    if channelScoped && channelFrames.contains(type) { fields["channel_id"] = .text }
    if let missing = fields.first(where: { !$0.value.accepts(value[$0.key]) }) {
      return .invalid(.malformed, "Invalid \(type.rawValue) field \(missing.key)")
    }
    return .frame(ServerFrame(type: type, payload: value))
  }

  private static let channelFrames: Set<ServerFrameType> = [
    .channelCapabilities, .messageNew, .messageUpdated, .messageDeleted, .typingUpdate,
    .streamUpdated, .streamEnded, .cardActioned, .readUpdated, .syncResponse,
    .participantJoined, .participantLeft, .participantUpdated,
  ]

  /// The fields the SDK reads from each frame (docs/protocol.md lists the full shapes).
  private static func required(_ type: ServerFrameType) -> [String: Field] {
    switch type {
    case .connectionEstablished, .connectionClosing: return [:]
    case .channelCapabilities: return ["capabilities": .array]
    case .messageAck: return ["ref": .text, "id": .id]
    case .messageNew: return messageFields
    case .messageUpdated, .messageDeleted: return ["id": .id]
    case .typingUpdate, .presenceUpdate, .participantJoined, .participantLeft,
      .participantUpdated:
      return ["user_id": .text]
    case .streamUpdated:
      return ["stream_id": .text, "sender_id": .text, "kind": .streamKind, "text": .anyText]
    case .streamEnded: return ["stream_id": .text, "sender_id": .text]
    case .cardActioned:
      return ["message_id": .id, "user_id": .text, "action": .text, "at": .text]
    case .cardAck: return ["ref": .text]
    case .readUpdated: return ["user_id": .text, "last_read_msg_id": .id]
    case .syncResponse: return ["messages": .messages]
    case .error: return ["code": .integer]
    }
  }

  fileprivate static let messageFields: [String: Field] = [
    "id": .id, "sender_id": .text, "client_msg_id": .text,
  ]

  fileprivate enum Field {
    /// A non-empty string.
    case text
    case anyText
    /// A positive BIGSERIAL id, as a JSON integer or its decimal string.
    case id
    case integer
    case array
    case streamKind
    case messages

    func accepts(_ value: JSONValue) -> Bool {
      switch self {
      case .text: if case .string(let s) = value { return !s.isEmpty } else { return false }
      case .anyText: if case .string = value { return true } else { return false }
      case .id: return value.wireId != nil
      case .integer: if case .integer = value { return true } else { return false }
      case .array: if case .array = value { return true } else { return false }
      case .streamKind: return StreamKind(rawValue: value.string) != nil
      case .messages:
        guard case .array(let messages) = value else { return false }
        return messages.allSatisfy { message in
          ServerFrameDecoder.messageFields.allSatisfy { $0.value.accepts(message[$0.key]) }
        }
      }
    }
  }
}

extension JSONValue {
  /// A message id as the gateway sends it (core protocol/message-id.ts): a BIGSERIAL value from 1
  /// to 2^53 - 1, as a JSON integer or as a decimal string matching `wireIdPattern`. Stored as
  /// Int64; anything the gateway never emits is refused.
  var wireId: Int64? {
    switch self {
    case .integer(let id): return (1...JSONValue.maxWireId).contains(id) ? id : nil
    case .string(let text):
      return text.range(of: JSONValue.wireIdPattern, options: .regularExpression) != nil
        ? Int64(text) : nil
    default: return nil
    }
  }
  /// The decimal form the gateway accepts (core WIRE_ID_PATTERN): 1 to 15 digits, no leading 0.
  static let wireIdPattern = "^[1-9][0-9]{0,14}$"
  private static let maxWireId: Int64 = (1 << 53) - 1
}
