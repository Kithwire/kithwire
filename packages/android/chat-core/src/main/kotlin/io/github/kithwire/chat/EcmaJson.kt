package io.github.kithwire.chat

import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * JSON as the gateway writes it: ECMAScript's `JSON.stringify` of what `JSON.parse` read. The
 * gateway measures metadata and frames this way, so a number counts as JavaScript writes it (`1.0`
 * is `1`, `1e20` is `100000000000000000000`, `1e21` is `1e+21`) and a string with JavaScript's
 * escapes.
 */
internal object EcmaJson {
    /** The UTF-8 length of [value] as the gateway writes it. */
    fun utf8Bytes(value: JsonElement): Int = stringify(value).toByteArray(Charsets.UTF_8).size

    fun stringify(value: JsonElement): String = StringBuilder().also { write(value, it) }.toString()

    private fun write(value: JsonElement, out: StringBuilder) {
        when (value) {
            is JsonObject -> {
                out.append('{')
                value.entries.forEachIndexed { index, (key, item) ->
                    if (index > 0) out.append(',')
                    quote(key, out)
                    out.append(':')
                    write(item, out)
                }
                out.append('}')
            }
            is JsonArray -> {
                out.append('[')
                value.forEachIndexed { index, item ->
                    if (index > 0) out.append(',')
                    write(item, out)
                }
                out.append(']')
            }
            is JsonNull -> out.append("null")
            is JsonPrimitive ->
                when {
                    value.isString -> quote(value.content, out)
                    value.content == "true" || value.content == "false" -> out.append(value.content)
                    else -> out.append(number(value.content))
                }
        }
    }

    /** JSON.stringify's QuoteJSONString: lone surrogates and control characters escaped. */
    private fun quote(text: String, out: StringBuilder) {
        out.append('"')
        var i = 0
        while (i < text.length) {
            val unit = text[i]
            when {
                unit == '"' -> out.append("\\\"")
                unit == '\\' -> out.append("\\\\")
                unit == '\b' -> out.append("\\b")
                unit == '\u000C' -> out.append("\\f")
                unit == '\n' -> out.append("\\n")
                unit == '\r' -> out.append("\\r")
                unit == '\t' -> out.append("\\t")
                unit < ' ' -> out.append(escaped(unit))
                unit.isHighSurrogate() && i + 1 < text.length && text[i + 1].isLowSurrogate() -> {
                    out.append(unit).append(text[i + 1])
                    i++
                }
                unit.isSurrogate() -> out.append(escaped(unit))
                else -> out.append(unit)
            }
            i++
        }
        out.append('"')
    }

    private fun escaped(unit: Char) = "\\u" + unit.code.toString(16).padStart(4, '0')

    /**
     * ECMAScript's Number::toString of the number a JSON literal reads as: the shortest digits that
     * read back as the same double, then JavaScript's choice between plain and exponent form.
     */
    fun number(literal: String): String {
        val value = literal.toDoubleOrNull() ?: return literal
        if (!value.isFinite()) return "null"
        if (value == 0.0) return "0"
        val exact = BigDecimal(value)
        val shortest =
            (1..17)
                .asSequence()
                .map { exact.round(MathContext(it, RoundingMode.HALF_EVEN)) }
                .first { it.toDouble() == value }
                .stripTrailingZeros()
        val digits = shortest.unscaledValue().abs().toString()
        val k = digits.length
        val n = k - shortest.scale()
        val sign = if (value < 0) "-" else ""
        val body =
            when {
                n in k..21 -> digits + "0".repeat(n - k)
                n in 1..21 -> digits.substring(0, n) + "." + digits.substring(n)
                n in -5..0 -> "0." + "0".repeat(-n) + digits
                else -> {
                    val exponent = n - 1
                    val mark = if (exponent >= 0) "e+" else "e-"
                    val mantissa =
                        if (k == 1) digits else digits.substring(0, 1) + "." + digits.substring(1)
                    mantissa + mark + kotlin.math.abs(exponent)
                }
            }
        return sign + body
    }
}
