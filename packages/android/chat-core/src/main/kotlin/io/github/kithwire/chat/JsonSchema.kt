package io.github.kithwire.chat

import java.util.concurrent.ConcurrentHashMap
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonPrimitive

/**
 * The JSON Schema keywords the generated frame schemas (frame-schemas.json for client frames,
 * server-frame-schemas.json for server frames) use: type, const, enum, anyOf, properties, required,
 * additionalProperties, items, maxItems, minimum, maximum, minLength, maxLength and pattern. A
 * schema without a type accepts any value its other keywords allow.
 */
internal object JsonSchema {
    private val patterns = ConcurrentHashMap<String, Regex>()

    /** Whether [value] (null when absent) satisfies [schema]. */
    fun matches(value: JsonElement?, schema: JsonElement): Boolean {
        val rules = schema as? JsonObject ?: return false
        rules["anyOf"]?.let { options ->
            return (options as JsonArray).any { matches(value, it) }
        }
        if (value == null) return false
        rules["const"]?.let { if (value != it) return false }
        rules["enum"]?.let { if (value !in (it as JsonArray)) return false }
        return when (rules.str("type")) {
            "object" -> value is JsonObject && matchesObject(value, rules)
            "array" -> value is JsonArray && matchesArray(value, rules)
            "string" -> value.text()?.let { matchesString(it, rules) } == true
            "integer" -> value.integer()?.let { matchesRange(it, rules) } == true
            "boolean" -> value is JsonPrimitive && !value.isString && value.booleanOrNull != null
            "null" -> value is JsonNull
            else -> true
        }
    }

    private fun matchesObject(value: JsonObject, rules: JsonObject): Boolean {
        val properties = rules["properties"] as? JsonObject ?: JsonObject(emptyMap())
        val required = (rules["required"] as? JsonArray).orEmpty().map { it.jsonPrimitive.content }
        if (!required.all { it in value }) return false
        if (
            rules["additionalProperties"] == JsonPrimitive(false) &&
                !properties.keys.containsAll(value.keys)
        )
            return false
        return value.all { (key, item) -> properties[key]?.let { matches(item, it) } ?: true }
    }

    private fun matchesArray(value: JsonArray, rules: JsonObject): Boolean {
        val maxItems = rules["maxItems"]?.integer()
        if (maxItems != null && value.size > maxItems) return false
        val items = rules["items"] ?: return true
        return value.all { matches(it, items) }
    }

    private fun matchesString(text: String, rules: JsonObject): Boolean {
        val length = text.codePointCount(0, text.length).toLong()
        rules["minLength"]?.integer()?.let { if (length < it) return false }
        rules["maxLength"]?.integer()?.let { if (length > it) return false }
        val pattern = rules.str("pattern").takeIf { it.isNotEmpty() } ?: return true
        return patterns.getOrPut(pattern) { Regex(ecmaPattern(pattern)) }.containsMatchIn(text)
    }

    /**
     * [pattern] with ECMAScript's `$`: without the multiline flag it matches only at the end of the
     * input, where Java's also matches before a final line terminator (`"<uuid>\n"`).
     */
    private fun ecmaPattern(pattern: String): String {
        val out = StringBuilder()
        var inClass = false
        var i = 0
        while (i < pattern.length) {
            val char = pattern[i]
            when {
                char == '\\' && i + 1 < pattern.length -> {
                    out.append(char).append(pattern[i + 1])
                    i++
                }
                char == '[' -> {
                    inClass = true
                    out.append(char)
                }
                char == ']' -> {
                    inClass = false
                    out.append(char)
                }
                char == '$' && !inClass -> out.append("\\z")
                else -> out.append(char)
            }
            i++
        }
        return out.toString()
    }

    private fun matchesRange(number: Long, rules: JsonObject): Boolean {
        rules["minimum"]?.integer()?.let { if (number < it) return false }
        rules["maximum"]?.integer()?.let { if (number > it) return false }
        return true
    }

    private fun JsonElement.text() = (this as? JsonPrimitive)?.takeIf { it.isString }?.content

    /**
     * A number with no fractional part, however written (`12.0` and `1.2e1` are 12, as JSON.parse
     * reads them); null for any other value or one past a Long.
     */
    private fun JsonElement.integer(): Long? {
        val number =
            (this as? JsonPrimitive)
                ?.takeIf { !it.isString && it !is JsonNull }
                ?.content
                ?.toBigDecimalOrNull() ?: return null
        // Compared before it is expanded: 1e10000000 would take seconds, or the heap.
        if (
            number < java.math.BigDecimal.valueOf(Long.MIN_VALUE) ||
                number > java.math.BigDecimal.valueOf(Long.MAX_VALUE)
        )
            return null
        if (number.signum() != 0 && number.stripTrailingZeros().scale() > 0) return null
        return runCatching { number.toBigIntegerExact().longValueExact() }.getOrNull()
    }

    /**
     * Whether every string in [value], object keys included, is well-formed UTF-16 (no lone
     * surrogate): such a string breaks strict JSON decoders, so the protocol refuses it. Walks with
     * a stack, so deep nesting cannot overflow it.
     */
    fun isWellFormedText(value: JsonElement): Boolean {
        val pending = ArrayDeque<JsonElement>().apply { add(value) }
        while (pending.isNotEmpty()) {
            when (val next = pending.removeLast()) {
                is JsonObject ->
                    next.forEach { (key, item) ->
                        if (!isWellFormed(key)) return false
                        pending.add(item)
                    }
                is JsonArray -> pending.addAll(next)
                is JsonPrimitive -> if (next.isString && !isWellFormed(next.content)) return false
            }
        }
        return true
    }

    private fun isWellFormed(text: String): Boolean {
        var index = 0
        while (index < text.length) {
            val char = text[index]
            if (char.isHighSurrogate()) {
                if (index + 1 >= text.length || !text[index + 1].isLowSurrogate()) return false
                index += 2
                continue
            }
            if (char.isLowSurrogate()) return false
            index++
        }
        return true
    }
}
