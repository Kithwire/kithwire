import Foundation

/// The JSON Schema keywords the generated frame schemas (frame-schemas.json for client frames,
/// server-frame-schemas.json for server frames) use: type, const, enum, anyOf, properties,
/// required, additionalProperties, items, maxItems, minimum, maximum, minLength, maxLength and
/// pattern. A schema without a type accepts any value its other keywords allow.
enum JSONSchema {
  /// Whether `value` (nil when absent) satisfies `schema`.
  static func matches(_ value: JSONValue?, _ schema: JSONValue) -> Bool {
    guard case .object(let rules) = schema else { return false }
    if case .array(let options)? = rules["anyOf"] {
      return options.contains { matches(value, $0) }
    }
    guard let value else { return false }
    if let constant = rules["const"], value != constant { return false }
    if case .array(let choices)? = rules["enum"], !choices.contains(value) { return false }
    switch rules["type"] {
    case .string("object")?:
      guard case .object(let object) = value else { return false }
      return matchesObject(object, rules)
    case .string("array")?:
      guard case .array(let items) = value else { return false }
      if case .integer(let maxItems)? = rules["maxItems"], items.count > maxItems { return false }
      guard let itemSchema = rules["items"] else { return true }
      return items.allSatisfy { matches($0, itemSchema) }
    case .string("string")?:
      guard case .string(let text) = value else { return false }
      return matchesString(text, rules)
    case .string("integer")?:
      // A number written with a fraction of zero (12.0) is the integer JavaScript reads.
      let number: Double
      switch value {
      case .integer(let integer): number = Double(integer)
      case .number(let double) where double.isFinite && double.rounded() == double: number = double
      default: return false
      }
      if case .integer(let minimum)? = rules["minimum"], number < Double(minimum) { return false }
      if case .integer(let maximum)? = rules["maximum"], number > Double(maximum) { return false }
      return true
    case .string("boolean")?:
      if case .bool = value { return true }
      return false
    case .string("null")?: return value == .null
    default: return true
    }
  }

  private static func matchesObject(_ object: [String: JSONValue], _ rules: [String: JSONValue])
    -> Bool
  {
    let properties = rules["properties"]?.object ?? [:]
    if rules["required"]?.array.contains(where: { object[$0.string] == nil }) == true {
      return false
    }
    if rules["additionalProperties"] == .bool(false),
      object.keys.contains(where: { properties[$0] == nil })
    {
      return false
    }
    return object.allSatisfy { key, item in properties[key].map { matches(item, $0) } ?? true }
  }

  private static func matchesString(_ text: String, _ rules: [String: JSONValue]) -> Bool {
    let length = Int64(text.unicodeScalars.count)
    if case .integer(let minimum)? = rules["minLength"], length < minimum { return false }
    if case .integer(let maximum)? = rules["maxLength"], length > maximum { return false }
    if case .string(let pattern)? = rules["pattern"],
      text.range(of: anchoredAtTheEnd(pattern), options: .regularExpression) == nil
    {
      return false
    }
    return true
  }

  /// `pattern` with a final `$` that matches only at the end, as in JavaScript: ICU's `$` also
  /// matches before a line ending that ends the text.
  static func anchoredAtTheEnd(_ pattern: String) -> String {
    guard pattern.hasSuffix("$"), !pattern.hasSuffix("\\$") else { return pattern }
    return String(pattern.dropLast()) + "\\z"
  }
}
