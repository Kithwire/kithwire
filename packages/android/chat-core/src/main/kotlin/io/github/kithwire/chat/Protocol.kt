package io.github.kithwire.chat

import kotlinx.serialization.json.*

enum class ClientFrameType(val wire: String) {
    MessageSend("message.send"),
    MessageUpdate("message.update"),
    MessageDelete("message.delete"),
    TypingStart("typing.start"),
    TypingStop("typing.stop"),
    ReadUpdate("read.update"),
    SyncRequest("sync.request"),
    StreamUpdate("stream.update"),
    StreamEnd("stream.end"),
    CardAction("card.action"),
}

data class ClientFrame(val type: ClientFrameType, val fields: JsonObject) {
    fun encode(): JsonObject =
        JsonObject(fields + ("type" to JsonPrimitive(type.wire))).also(ProtocolValidation::validate)

    companion object {
        fun decode(value: JsonObject): ClientFrame {
            ProtocolValidation.validate(value)
            return ClientFrame(
                ClientFrameType.entries.first { it.wire == value.str("type") },
                value,
            )
        }
    }
}

/**
 * Why the gateway would refuse a `message.send` (or close the socket on it), or null: the
 * TypeScript SDK's `messageSendProblem`, rule for rule. Its schema (known fields only, UUID
 * `channel_id` and `client_msg_id`, a message id as `parent_id`, `ref` and `custom_type` lengths in
 * code points, as JSON Schema counts), its body rules (files go over REST, text needs content,
 * content within 5,000 UTF-16 units, the metadata cap and its reserved `_actions` key), storable
 * text (well-formed, no NUL) and the frame's size, measured as the gateway writes it ([EcmaJson]).
 * A send without `msg_type` is text, one without `content` empty. New sends and restored ones are
 * held to this one rule, so nothing is stored that no run could send.
 */
internal object SendLimits {
    private const val REF_MAX = 128
    private const val CUSTOM_TYPE_MAX = 64
    private val fields =
        setOf(
            "type",
            "ref",
            "channel_id",
            "client_msg_id",
            "msg_type",
            "content",
            "metadata",
            "custom_type",
            "parent_id",
            "attachments",
        )
    private val sendable = setOf("text", "file", "custom")
    private val uuid =
        Regex(
            "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
            RegexOption.IGNORE_CASE,
        )
    private val wireId = Regex("^[1-9][0-9]{0,14}$")

    fun frameProblem(frame: JsonObject): String? =
        if (frame.string("type") != "message.send") "Not a message.send frame"
        else
            identityProblem(frame)
                ?: bodyProblem(frame)
                ?: metadataProblem(frame["metadata"])
                ?: if (!storable(frame)) "Text must be well-formed and hold no NUL"
                else if (utf8Bytes(frame) > ProtocolLimits.FRAME_MAX_BYTES)
                    "Frame exceeds ${ProtocolLimits.FRAME_MAX_BYTES} bytes"
                else null

    /** Why the gateway would refuse an edit's content or metadata, or null. */
    fun updateProblem(content: String, metadata: JsonObject?): String? =
        if (content.length > ProtocolLimits.CONTENT_MAX_UTF16_UNITS)
            "Content exceeds ${ProtocolLimits.CONTENT_MAX_UTF16_UNITS} characters"
        else metadataProblem(metadata)

    private fun JsonObject.string(key: String) =
        (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

    /** A string of 1 to [max] code points. */
    private fun isText(value: JsonElement?, max: Int): Boolean {
        val text = (value as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return false
        return text.isNotEmpty() && text.codePointCount(0, text.length) <= max
    }

    private fun isWireId(value: JsonElement): Boolean {
        val primitive = value as? JsonPrimitive ?: return false
        if (primitive.isString) return wireId.matches(primitive.content)
        if (primitive is JsonNull) return false
        val number = primitive.content.toBigDecimalOrNull() ?: return false
        return number.signum() > 0 &&
            number.stripTrailingZeros().scale() <= 0 &&
            number <= java.math.BigDecimal(9_007_199_254_740_991L)
    }

    private fun identityProblem(frame: JsonObject): String? {
        frame.keys
            .firstOrNull { it !in fields }
            ?.let {
                return "$it is not a message.send field"
            }
        if (!isText(frame["ref"], REF_MAX)) return "ref must hold 1 to $REF_MAX characters"
        val ids = listOf("channel_id", "client_msg_id").map { frame.string(it) }
        if (ids.any { it == null || !uuid.matches(it) })
            return "channel_id and client_msg_id must be UUIDs"
        val parent = frame["parent_id"]
        if (parent != null && !isWireId(parent)) return "parent_id must be a message id"
        return null
    }

    private fun bodyProblem(frame: JsonObject): String? {
        // The gateway reads a send without msg_type as text, and one without content as empty.
        val type = if ("msg_type" in frame) frame.string("msg_type") else "text"
        val attachments = frame["attachments"]
        val content = if ("content" in frame) frame.string("content") else ""
        return when {
            type !in sendable -> "msg_type is not one a client sends"
            type == "file" ||
                (attachments != null && (attachments as? JsonArray)?.isEmpty() != true) ->
                "File messages and attachments are sent with REST POST /channels/:id/messages"
            content == null -> "content must be a string"
            type == "text" && content.isEmpty() -> "Text messages must have content"
            content.length > ProtocolLimits.CONTENT_MAX_UTF16_UNITS ->
                "Content exceeds ${ProtocolLimits.CONTENT_MAX_UTF16_UNITS} characters"
            frame["custom_type"]?.let { !isText(it, CUSTOM_TYPE_MAX) } == true ->
                "custom_type must hold 1 to $CUSTOM_TYPE_MAX characters"
            else -> null
        }
    }

    private fun metadataProblem(metadata: JsonElement?): String? =
        when {
            metadata == null -> null
            metadata !is JsonObject -> "metadata must be an object"
            "_actions" in metadata -> "metadata._actions is reserved"
            nestsDeeperThan(metadata, ProtocolLimits.JSON_MAX_DEPTH) ->
                "metadata nests deeper than ${ProtocolLimits.JSON_MAX_DEPTH} levels"
            utf8Bytes(metadata) > ProtocolLimits.JSON_MAX_BYTES ->
                "metadata exceeds ${ProtocolLimits.JSON_MAX_BYTES} bytes"
            else -> null
        }

    /** Whether every string, keys included, is well-formed UTF-16 without NUL: what is stored. */
    private fun storable(value: JsonElement): Boolean {
        val pending = ArrayDeque<JsonElement>(listOf(value))
        while (pending.isNotEmpty()) {
            when (val next = pending.removeLast()) {
                is JsonObject ->
                    next.forEach { (key, item) ->
                        if (!storableText(key)) return false
                        pending.addLast(item)
                    }
                is JsonArray -> next.forEach(pending::addLast)
                is JsonPrimitive -> if (next.isString && !storableText(next.content)) return false
            }
        }
        return true
    }

    private fun storableText(text: String): Boolean {
        var i = 0
        while (i < text.length) {
            val unit = text[i]
            when {
                unit == '\u0000' -> return false
                unit.isHighSurrogate() ->
                    if (i + 1 < text.length && text[i + 1].isLowSurrogate()) i++ else return false
                unit.isLowSurrogate() -> return false
            }
            i++
        }
        return true
    }

    private fun utf8Bytes(value: JsonElement) = EcmaJson.utf8Bytes(value)

    /** Whether [value] nests objects or arrays deeper than [max]; iterative, as the gateway's. */
    private fun nestsDeeperThan(value: JsonElement, max: Int): Boolean {
        val pending = ArrayDeque(listOf(value to 0))
        while (pending.isNotEmpty()) {
            val (next, depth) = pending.removeLast()
            val children =
                when (next) {
                    is JsonObject -> next.values
                    is JsonArray -> next
                    else -> continue
                }
            if (depth + 1 > max) return true
            children.forEach { pending.addLast(it to depth + 1) }
        }
        return false
    }
}

object ProtocolValidation {
    private val schemas =
        kithwireJson
            .parseToJsonElement(
                requireNotNull(javaClass.getResourceAsStream("/frame-schemas.json"))
                    .bufferedReader()
                    .use { it.readText() }
            )
            .jsonObject

    fun validate(frame: JsonElement) {
        val schema =
            schemas[frame.str("type")] ?: throw KithwireException(4000, "Unknown client frame")
        if (!JsonSchema.matches(frame, schema))
            throw KithwireException(4000, "Invalid client frame")
        // Measured as the gateway writes it: 3,000 numbers written 1.0 are 6 KB there.
        for (key in listOf("metadata", "data")) if (
            ((frame as? JsonObject)?.get(key)?.let(EcmaJson::utf8Bytes) ?: 0) >
                ProtocolLimits.JSON_MAX_BYTES
        )
            throw KithwireException(4000, "JSON exceeds 10 KB")
    }
}

internal class SlidingWindow {
    private val times = mutableListOf<Long>()

    @Synchronized
    fun take(limit: Long, milliseconds: Long) {
        val now = System.currentTimeMillis()
        times.removeAll { now - it >= milliseconds }
        if (times.size >= limit) throw KithwireException(4029, "Client rate limit exceeded")
        times.add(now)
    }
}

/** Asks for the messages after each channel's cursor, in the map's order. */
internal fun syncRequest(cursors: Map<String, Long>) =
    obj(
        "type" to "sync.request",
        "channels" to
            cursors.map { (channel, id) -> obj("channel_id" to channel, "last_msg_id" to id) },
    )
