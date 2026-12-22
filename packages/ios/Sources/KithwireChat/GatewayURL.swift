import Foundation

/// The spelling under which a gateway's data is stored, as the TypeScript SDK names it
/// (`client/gateway-url.ts`, `canonicalGatewayUrl`): the canonical root (scheme and host in lower
/// case, no default port, no trailing slash, an IPv6 literal in its canonical form) when `url` is
/// one, so `HTTPS://Chat.Example.com:443/` names the same gateway as `https://chat.example.com`.
/// A URL that is not a gateway root is kept as given, without its trailing slashes.
enum GatewayURL {
  static func canonical(_ url: String) -> String {
    if let root = root(url) { return root }
    var kept = url
    while kept.hasSuffix("/") { kept.removeLast() }
    return kept
  }

  private static let defaultPorts = ["http": 80, "https": 443]

  /// The canonical root `url` names, or nil when TypeScript's `gatewayRoot` would refuse it.
  static func root(_ url: String) -> String? {
    let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
    guard
      let parts = match(
        #"^([a-z][a-z0-9+.-]*)://([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?\z"#, trimmed,
        caseInsensitive: true)
    else { return nil }
    let scheme = parts[1] ?? ""
    let authority = parts[2] ?? ""
    let path = parts[3] ?? ""
    let proto = scheme.lowercased()
    guard proto == "http" || proto == "https" else { return nil }
    guard !authority.contains("@") else { return nil }
    guard let host = hostAndPort(authority, proto) else { return nil }
    guard path.allSatisfy({ $0 == "/" }) else { return nil }
    guard parts[4] == nil, parts[5] == nil else { return nil }
    return "\(proto)://\(host)"
  }

  private static func hostAndPort(_ authority: String, _ proto: String) -> String? {
    let lower = authority.lowercased()
    let chars = Array(lower)
    let closing = chars.lastIndex(of: "]") ?? -1
    let portAt = chars[(closing + 1)...].firstIndex(of: ":")
    let host = String(portAt.map { chars[..<$0] } ?? chars[...])
    if host.isEmpty { return nil }
    let bracketed = host.hasPrefix("[") || closing >= 0
    guard let name = bracketed ? bracketedAddress(host) : plainHost(host) else { return nil }
    guard let portAt else { return name }
    let digits = String(chars[(portAt + 1)...])
    guard match(#"^[0-9]{1,5}\z"#, digits) != nil, let port = Int(digits), port >= 1, port <= 65_535
    else { return nil }
    return port == defaultPorts[proto] ? name : "\(name):\(port)"
  }

  private static func plainHost(_ host: String) -> String? {
    let name = #"^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*\.?\z"#
    return match(name, host) != nil && !oddAddress(host) ? host : nil
  }

  /// A host whose last label is a number names an IPv4 address; only four plain decimal octets
  /// are accepted.
  private static func oddAddress(_ host: String) -> Bool {
    var trimmed = host
    if trimmed.hasSuffix(".") { trimmed.removeLast() }
    let labels = trimmed.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
    let last = labels.last ?? ""
    if match(#"^([0-9]+|0x[0-9a-f]*)\z"#, last) == nil { return false }
    let plain =
      labels.count == 4 && !host.hasSuffix(".")
      && labels.allSatisfy { match(#"^(0|[1-9][0-9]{0,2})\z"#, $0) != nil && Int($0)! <= 255 }
    return !plain
  }

  private static func bracketedAddress(_ host: String) -> String? {
    guard host.hasPrefix("["), host.hasSuffix("]"), host.count >= 2 else { return nil }
    return canonicalIPv6(String(host.dropFirst().dropLast())).map { "[\($0)]" }
  }

  /// The canonical spelling of an IPv6 address, as a WHATWG URL parser writes it.
  static func canonicalIPv6(_ address: String) -> String? {
    guard let groups = ipv6Groups(address.lowercased()) else { return nil }
    var best = (start: -1, length: 0)
    var start = -1
    for i in 0...groups.count {
      if i < groups.count && groups[i] == 0 {
        if start < 0 { start = i }
        continue
      }
      if start >= 0 && i - start > best.length && i - start > 1 { best = (start, i - start) }
      start = -1
    }
    let hex = groups.map { String($0, radix: 16) }
    if best.start < 0 { return hex.joined(separator: ":") }
    return hex[..<best.start].joined(separator: ":") + "::"
      + hex[(best.start + best.length)...].joined(separator: ":")
  }

  private static func ipv6Groups(_ address: String) -> [Int]? {
    let halves = address.components(separatedBy: "::")
    if halves.count > 2 { return nil }
    if halves.count == 1 {
      let groups = groupsOf(address, last: true)
      return groups?.count == 8 ? groups : nil
    }
    guard let head = groupsOf(halves[0], last: false), let tail = groupsOf(halves[1], last: true),
      head.count + tail.count <= 7
    else { return nil }
    return head + Array(repeating: 0, count: 8 - head.count - tail.count) + tail
  }

  private static func groupsOf(_ text: String, last: Bool) -> [Int]? {
    if text.isEmpty { return [] }
    let pieces = text.components(separatedBy: ":")
    var groups: [Int] = []
    for (index, piece) in pieces.enumerated() {
      if last && index == pieces.count - 1 && piece.contains(".") {
        guard let tail = ipv4Groups(piece) else { return nil }
        groups += tail
      } else if match(#"^[0-9a-f]{1,4}\z"#, piece) != nil, let value = Int(piece, radix: 16) {
        groups.append(value)
      } else {
        return nil
      }
    }
    return groups
  }

  private static func ipv4Groups(_ text: String) -> [Int]? {
    let octets = text.components(separatedBy: ".")
    guard octets.count == 4 else { return nil }
    var values: [Int] = []
    for octet in octets {
      guard match(#"^(0|[1-9][0-9]{0,2})\z"#, octet) != nil, let value = Int(octet), value <= 255
      else { return nil }
      values.append(value)
    }
    return [(values[0] << 8) | values[1], (values[2] << 8) | values[3]]
  }

  /// The capture groups of the whole-string match, or nil when `text` does not match.
  private static func match(_ pattern: String, _ text: String, caseInsensitive: Bool = false)
    -> [String?]?
  {
    guard
      let regex = try? NSRegularExpression(
        pattern: pattern, options: caseInsensitive ? [.caseInsensitive] : []),
      let found = regex.firstMatch(
        in: text, range: NSRange(text.startIndex..., in: text))
    else { return nil }
    return (0..<found.numberOfRanges).map { index in
      Range(found.range(at: index), in: text).map { String(text[$0]) }
    }
  }
}
