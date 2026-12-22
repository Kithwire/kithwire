import Foundation

/// A value as ECMAScript's `JSON.stringify` writes it, which is how the gateway measures metadata
/// and frames: numbers as `Number::toString` writes them (the shortest digits that read back as
/// the same double, `1.0` as `1`, `1e20` as `100000000000000000000`, `1e21` as `1e+21`) and strings
/// with only `"`, `\` and control characters escaped. Object members are written in key order;
/// their order changes no length.
enum JavaScriptJSON {
  static func text(_ value: JSONValue) -> String {
    var out = ""
    write(value, to: &out)
    return out
  }

  /// The UTF-8 length of `text(value)`.
  static func byteCount(_ value: JSONValue) -> Int { text(value).utf8.count }

  private static func write(_ value: JSONValue, to out: inout String) {
    switch value {
    case .null: out += "null"
    case .bool(let flag): out += flag ? "true" : "false"
    case .integer(let number):
      // A JavaScript number holds integers beyond 2^53 only as the nearest double.
      out +=
        number.magnitude <= 9_007_199_254_740_992 ? String(number) : Self.number(Double(number))
    case .number(let number): out += Self.number(number)
    case .string(let string): writeString(string, to: &out)
    case .array(let items):
      out += "["
      for (index, item) in items.enumerated() {
        if index > 0 { out += "," }
        write(item, to: &out)
      }
      out += "]"
    case .object(let fields):
      out += "{"
      for (index, key) in fields.keys.sorted().enumerated() {
        if index > 0 { out += "," }
        writeString(key, to: &out)
        out += ":"
        write(fields[key] ?? .null, to: &out)
      }
      out += "}"
    }
  }

  private static func writeString(_ string: String, to out: inout String) {
    out += "\""
    for scalar in string.unicodeScalars {
      switch scalar {
      case "\"": out += "\\\""
      case "\\": out += "\\\\"
      case "\u{8}": out += "\\b"
      case "\u{C}": out += "\\f"
      case "\n": out += "\\n"
      case "\r": out += "\\r"
      case "\t": out += "\\t"
      default:
        if scalar.value < 0x20 {
          let hex = String(scalar.value, radix: 16)
          out += "\\u" + String(repeating: "0", count: 4 - hex.count) + hex
        } else {
          out.unicodeScalars.append(scalar)
        }
      }
    }
    out += "\""
  }

  /// `Number::toString` (ECMA-262 6.1.6.1.20) of a finite double. Swift's `description` gives the
  /// shortest digits that read back as the same double; only the notation is JavaScript's.
  static func number(_ value: Double) -> String {
    guard value.isFinite else { return "null" }
    if value == 0 { return "0" }
    var text = "\(value.magnitude)"
    var exponent = 0
    if let mark = text.firstIndex(where: { $0 == "e" || $0 == "E" }) {
      exponent = Int(text[text.index(after: mark)...]) ?? 0
      text = String(text[..<mark])
    }
    let point = text.firstIndex(of: ".")
    let whole = point.map { String(text[..<$0]) } ?? text
    let fraction = point.map { String(text[text.index(after: $0)...]) } ?? ""
    // The value is 0.<digits> × 10^n.
    var digits = whole + fraction
    var n = whole.count + exponent
    while digits.first == "0" {
      digits.removeFirst()
      n -= 1
    }
    while digits.last == "0" { digits.removeLast() }
    let k = digits.count
    let written: String
    if k <= n && n <= 21 {
      written = digits + String(repeating: "0", count: n - k)
    } else if 0 < n && n <= 21 {
      written = String(digits.prefix(n)) + "." + String(digits.dropFirst(n))
    } else if -6 < n && n <= 0 {
      written = "0." + String(repeating: "0", count: -n) + digits
    } else {
      let e = n - 1
      let mantissa = k == 1 ? digits : String(digits.prefix(1)) + "." + String(digits.dropFirst())
      written = mantissa + "e" + (e < 0 ? "-" : "+") + String(e.magnitude)
    }
    return (value < 0 ? "-" : "") + written
  }
}
