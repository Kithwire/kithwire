import Foundation

/// Why `JSONParser` refused its input.
enum JSONParseError: Error {
  /// Not JSON at all, or nested deeper than `JSONParser.maximumDepth`.
  case invalid
  /// Valid JSON whose string holds a lone UTF-16 surrogate escape (`"\ud800"`), which no Swift
  /// String can represent and the protocol refuses anyway.
  case loneSurrogate
}

/// A JSON reader for wire frames. Foundation's decoders refuse nesting past 512 levels, while
/// frames may legitimately carry deeper metadata (the fuzz corpus nests 1,000), so this one
/// allows up to `maximumDepth`; integers become `.integer`, other numbers `.number`.
struct JSONParser {
  static let maximumDepth = 10_000
  private let bytes: [UInt8]
  private var index = 0

  static func parse(_ data: Data) throws -> JSONValue {
    var parser = JSONParser(bytes: [UInt8](data))
    parser.skipWhitespace()
    let value = try parser.value(depth: 0)
    parser.skipWhitespace()
    guard parser.index == parser.bytes.count else { throw JSONParseError.invalid }
    return value
  }

  private init(bytes: [UInt8]) { self.bytes = bytes }

  private var current: UInt8? { index < bytes.count ? bytes[index] : nil }

  private mutating func skipWhitespace() {
    while let byte = current, [0x20, 0x09, 0x0A, 0x0D].contains(byte) { index += 1 }
  }

  private mutating func expect(_ literal: String) throws {
    for byte in literal.utf8 {
      guard current == byte else { throw JSONParseError.invalid }
      index += 1
    }
  }

  private mutating func value(depth: Int) throws -> JSONValue {
    guard depth < Self.maximumDepth, let byte = current else { throw JSONParseError.invalid }
    switch byte {
    case UInt8(ascii: "{"): return try object(depth: depth)
    case UInt8(ascii: "["): return try array(depth: depth)
    case UInt8(ascii: "\""): return .string(try string())
    case UInt8(ascii: "t"):
      try expect("true")
      return .bool(true)
    case UInt8(ascii: "f"):
      try expect("false")
      return .bool(false)
    case UInt8(ascii: "n"):
      try expect("null")
      return .null
    default: return try number()
    }
  }

  private mutating func object(depth: Int) throws -> JSONValue {
    index += 1
    var members: [String: JSONValue] = [:]
    skipWhitespace()
    if current == UInt8(ascii: "}") {
      index += 1
      return .object(members)
    }
    while true {
      skipWhitespace()
      guard current == UInt8(ascii: "\"") else { throw JSONParseError.invalid }
      let key = try string()
      skipWhitespace()
      try expect(":")
      skipWhitespace()
      members[key] = try value(depth: depth + 1)
      skipWhitespace()
      if current == UInt8(ascii: ",") {
        index += 1
        continue
      }
      try expect("}")
      return .object(members)
    }
  }

  private mutating func array(depth: Int) throws -> JSONValue {
    index += 1
    var items: [JSONValue] = []
    skipWhitespace()
    if current == UInt8(ascii: "]") {
      index += 1
      return .array(items)
    }
    while true {
      skipWhitespace()
      items.append(try value(depth: depth + 1))
      skipWhitespace()
      if current == UInt8(ascii: ",") {
        index += 1
        continue
      }
      try expect("]")
      return .array(items)
    }
  }

  private mutating func string() throws -> String {
    index += 1
    var units: [UInt16] = []
    var run = index
    func flush(_ end: Int) throws {
      guard let text = String(bytes: bytes[run..<end], encoding: .utf8) else {
        throw JSONParseError.invalid
      }
      units.append(contentsOf: text.utf16)
    }
    while let byte = current {
      if byte == UInt8(ascii: "\"") {
        try flush(index)
        index += 1
        // A lone surrogate survives the escapes only; String(decoding:) would repair it.
        guard !Self.hasLoneSurrogate(units) else { throw JSONParseError.loneSurrogate }
        return String(decoding: units, as: UTF16.self)
      }
      guard byte >= 0x20 else { throw JSONParseError.invalid }
      if byte == UInt8(ascii: "\\") {
        try flush(index)
        index += 1
        units.append(try escape())
        run = index
      } else {
        index += 1
      }
    }
    throw JSONParseError.invalid
  }

  private mutating func escape() throws -> UInt16 {
    guard let byte = current else { throw JSONParseError.invalid }
    index += 1
    switch byte {
    case UInt8(ascii: "\""): return 0x22
    case UInt8(ascii: "\\"): return 0x5C
    case UInt8(ascii: "/"): return 0x2F
    case UInt8(ascii: "b"): return 0x08
    case UInt8(ascii: "f"): return 0x0C
    case UInt8(ascii: "n"): return 0x0A
    case UInt8(ascii: "r"): return 0x0D
    case UInt8(ascii: "t"): return 0x09
    case UInt8(ascii: "u"):
      guard index + 4 <= bytes.count,
        let unit = UInt16(String(decoding: bytes[index..<index + 4], as: UTF8.self), radix: 16)
      else { throw JSONParseError.invalid }
      index += 4
      return unit
    default: throw JSONParseError.invalid
    }
  }

  private static func hasLoneSurrogate(_ units: [UInt16]) -> Bool {
    var i = 0
    while i < units.count {
      let unit = units[i]
      if (0xD800...0xDBFF).contains(unit) {
        guard i + 1 < units.count, (0xDC00...0xDFFF).contains(units[i + 1]) else { return true }
        i += 2
        continue
      }
      if (0xDC00...0xDFFF).contains(unit) { return true }
      i += 1
    }
    return false
  }

  private mutating func number() throws -> JSONValue {
    let start = index
    var integral = true
    if current == UInt8(ascii: "-") { index += 1 }
    let integerStart = index
    guard digits() else { throw JSONParseError.invalid }
    // No leading zeros: "0" alone, or 1-9 first.
    if bytes[integerStart] == UInt8(ascii: "0") && index - integerStart > 1 {
      throw JSONParseError.invalid
    }
    if current == UInt8(ascii: ".") {
      integral = false
      index += 1
      guard digits() else { throw JSONParseError.invalid }
    }
    if current == UInt8(ascii: "e") || current == UInt8(ascii: "E") {
      integral = false
      index += 1
      if current == UInt8(ascii: "+") || current == UInt8(ascii: "-") { index += 1 }
      guard digits() else { throw JSONParseError.invalid }
    }
    let text = String(decoding: bytes[start..<index], as: UTF8.self)
    if integral, let value = Int64(text) { return .integer(value) }
    guard let value = Double(text) else { throw JSONParseError.invalid }
    return .number(value)
  }

  private mutating func digits() -> Bool {
    let start = index
    while let byte = current, (0x30...0x39).contains(byte) { index += 1 }
    return index > start
  }
}
