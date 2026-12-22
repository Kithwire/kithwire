import Foundation

/// The numeric gateway limits in the generated policy.json; a typo cannot compile.
enum PolicyKey: String, CaseIterable {
  case fileBytes, videoBytes, messageRateLimit, messageRateWindowMs, streamRateLimit
  case streamRateWindowMs, streamTextMax, streamReasoningMax
}

/// Gateway policy, generated from the gateway by conformance:generate and checked in CI.
struct NativePolicy {
  let uploadExtensions: [String]
  private let numbers: [PolicyKey: Int]

  func number(_ key: PolicyKey) -> Int { numbers[key]! }

  static let current: NativePolicy = {
    guard let url = Bundle.module.url(forResource: "policy", withExtension: "json"),
      let data = try? Data(contentsOf: url)
    else { preconditionFailure("Missing generated Kithwire policy resource") }
    do { return try parse(data) } catch { preconditionFailure("\(error)") }
  }()

  /// Fails unless every `PolicyKey` is a positive integer and the extensions are strings.
  static func parse(_ data: Data) throws -> NativePolicy {
    let values = try JSONValue.parse(data)
    var extensions: [String] = []
    for value in values["uploadExtensions"].array {
      guard case .string(let ext) = value else {
        throw KithwireError(5000, "Kithwire policy upload extension is not a string")
      }
      extensions.append(ext)
    }
    var numbers: [PolicyKey: Int] = [:]
    for key in PolicyKey.allCases {
      guard case .integer(let value) = values[key.rawValue], value > 0 else {
        throw KithwireError(5000, "Kithwire policy has no positive integer \(key.rawValue)")
      }
      numbers[key] = Int(value)
    }
    return NativePolicy(uploadExtensions: extensions, numbers: numbers)
  }
}

/// Wire limits the gateway enforces (packages/gateway/src/validation/schemas.ts) that policy.json
/// does not carry yet; move each into the generated policy once conformance:generate emits it.
enum ProtocolLimits {
  /// Longest message content in UTF-16 code units (`String.utf16.count`), as the gateway counts it.
  static let contentMaxUTF16Units = 5000
  static let jsonMaxBytes = 10240
  static let nameMaxLength = 64
  static let activityMaxItems = 20
  static let fileNameMaxLength = 255
  /// Deepest nesting of objects and arrays in `metadata` or Card Action `data`.
  static let jsonMaxDepth = 32
  /// Largest client frame, in UTF-8 bytes: the gateway's default `WS_MAX_PAYLOAD_BYTES`, past
  /// which it closes the socket before it reads the frame.
  static let frameMaxBytes = 65_536
  /// Highest exact per-channel unread count returned before capping (`99+`).
  static let channelUnreadCap = 99
  /// Largest page `GET /channels` returns.
  static let channelListPageMax = 50
  /// Maximum preview participants carried in a channel list summary.
  static let channelListMaxPreviewParticipants = 10
}
