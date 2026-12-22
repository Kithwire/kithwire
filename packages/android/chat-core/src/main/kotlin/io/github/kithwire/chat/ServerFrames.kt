package io.github.kithwire.chat

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull

enum class ServerFrameType(val wire: String) {
    ChannelCapabilities("channel.capabilities"),
    ConnectionEstablished("connection.established"),
    ConnectionClosing("connection.closing"),
    MessageAck("message.ack"),
    MessageNew("message.new"),
    MessageUpdated("message.updated"),
    MessageDeleted("message.deleted"),
    TypingUpdate("typing.update"),
    StreamUpdated("stream.updated"),
    StreamEnded("stream.ended"),
    CardActioned("card.actioned"),
    CardAck("card.ack"),
    PresenceUpdate("presence.update"),
    ReadUpdated("read.updated"),
    SyncResponse("sync.response"),
    ParticipantJoined("participant.joined"),
    ParticipantLeft("participant.left"),
    ParticipantUpdated("participant.updated"),
    Error("error"),
}

data class ServerFrame(val type: ServerFrameType, val payload: JsonObject) {
    companion object {
        /**
         * Throws KithwireException(4000) for an unknown type or a frame missing a required field.
         */
        fun decode(value: JsonObject): ServerFrame =
            when (val decoded = ServerFrameDecoder.decode(value, channelScoped = true)) {
                is FrameDecoding.Frame -> decoded.frame
                is FrameDecoding.Unknown -> throw KithwireException(4000, "Unknown server frame")
                is FrameDecoding.Invalid -> throw KithwireException(4000, decoded.detail)
            }
    }
}

/** The outcome of decoding one socket message; the transport reports every refusal. */
internal sealed interface FrameDecoding {
    data class Frame(val frame: ServerFrame) : FrameDecoding

    data class Unknown(val type: String) : FrameDecoding

    data class Invalid(val reason: DecodeFailure, val detail: String) : FrameDecoding
}

/** Why a socket message is refused (core FrameDecodeFailure, besides unknown_type). */
internal enum class DecodeFailure(val wire: String) {
    NotJson("not_json"),
    Malformed("malformed"),
}

internal object ServerFrameDecoder {
    private val schemas by lazy {
        kithwireJson.parseToJsonElement(
            requireNotNull(ServerFrameDecoder::class.java.getResource("/server-frame-schemas.json"))
                .readText()
        ) as JsonObject
    }

    /** CLIENT_ACTIONS (core protocol/client-actions.ts), as the generated schema lists them. */
    val clientActions: Set<String> by lazy {
        val capabilities =
            (schemas.getValue("channel.capabilities") as JsonObject)["properties"].let {
                (it as JsonObject).getValue("capabilities") as JsonObject
            }
        (capabilities.getValue("items") as JsonObject)
            .getValue("enum")
            .let { it as kotlinx.serialization.json.JsonArray }
            .map { (it as JsonPrimitive).content }
            .toSet()
    }

    /**
     * Decodes one socket message as the TypeScript decoder does (core decode-server-frame.ts): a
     * JSON object of a known type that satisfies its generated schema and holds only well-formed
     * UTF-16. Unknown fields are ignored; unknown types, values outside the closed sets (error
     * codes, capabilities, enums) and anything else are refused.
     */
    fun decode(text: String): FrameDecoding {
        // Deep nesting can exhaust the parser's stack: that message is refused, not fatal.
        val frame =
            runCatching { kithwireJson.parseToJsonElement(text) }.getOrNull() as? JsonObject
                ?: return FrameDecoding.Invalid(DecodeFailure.NotJson, "Frame is not a JSON object")
        val typeField = frame["type"]
        val wire = (typeField as? JsonPrimitive)?.takeIf { it.isString }?.content
        val type =
            ServerFrameType.entries.firstOrNull { it.wire == wire }
                ?: return FrameDecoding.Unknown(wire ?: typeField.toString())
        if (!JsonSchema.matches(frame, schemas.getValue(type.wire)))
            return FrameDecoding.Invalid(DecodeFailure.Malformed, "Malformed ${type.wire} frame")
        if (!JsonSchema.isWellFormedText(frame))
            return FrameDecoding.Invalid(
                DecodeFailure.Malformed,
                "Malformed ${type.wire} frame: a string is not well-formed UTF-16",
            )
        return FrameDecoding.Frame(ServerFrame(type, frame))
    }

    /**
     * Checks only the fields the SDK acts on, for frames that did not come off the socket:
     * MessageCollection.apply (the conformance reducer vectors carry partial frames) and
     * ServerFrame.decode. [channelScoped] also requires the `channel_id` the client routes on.
     */
    fun decode(value: JsonElement, channelScoped: Boolean): FrameDecoding {
        val frame =
            value as? JsonObject
                ?: return FrameDecoding.Invalid(DecodeFailure.NotJson, "Not a JSON object")
        val wire = frame.str("type")
        val type =
            ServerFrameType.entries.firstOrNull { it.wire == wire }
                ?: return FrameDecoding.Unknown(wire)
        val fields =
            if (channelScoped && type in channelFrames)
                required(type) + ("channel_id" to Field.Text)
            else required(type)
        val missing = fields.entries.firstOrNull { (key, field) -> !field.accepts(frame[key]) }
        return if (missing == null) FrameDecoding.Frame(ServerFrame(type, frame))
        else
            FrameDecoding.Invalid(
                DecodeFailure.Malformed,
                "Invalid ${type.wire} field ${missing.key}",
            )
    }

    private val channelFrames =
        setOf(
            ServerFrameType.ChannelCapabilities,
            ServerFrameType.MessageNew,
            ServerFrameType.MessageUpdated,
            ServerFrameType.MessageDeleted,
            ServerFrameType.TypingUpdate,
            ServerFrameType.StreamUpdated,
            ServerFrameType.StreamEnded,
            ServerFrameType.CardActioned,
            ServerFrameType.ReadUpdated,
            ServerFrameType.SyncResponse,
            ServerFrameType.ParticipantJoined,
            ServerFrameType.ParticipantLeft,
            ServerFrameType.ParticipantUpdated,
        )

    /** The fields the SDK reads from each frame (docs/protocol.md lists the full shapes). */
    private fun required(type: ServerFrameType): Map<String, Field> =
        when (type) {
            ServerFrameType.ConnectionEstablished,
            ServerFrameType.ConnectionClosing -> emptyMap()
            ServerFrameType.ChannelCapabilities -> mapOf("capabilities" to Field.Array)
            ServerFrameType.MessageAck -> mapOf("ref" to Field.Text, "id" to Field.Id)
            ServerFrameType.MessageNew -> messageFields
            ServerFrameType.MessageUpdated,
            ServerFrameType.MessageDeleted -> mapOf("id" to Field.Id)
            ServerFrameType.TypingUpdate,
            ServerFrameType.PresenceUpdate,
            ServerFrameType.ParticipantJoined,
            ServerFrameType.ParticipantLeft,
            ServerFrameType.ParticipantUpdated -> mapOf("user_id" to Field.Text)
            ServerFrameType.StreamUpdated ->
                mapOf(
                    "stream_id" to Field.Text,
                    "sender_id" to Field.Text,
                    "kind" to Field.StreamKindName,
                    "text" to Field.AnyText,
                )
            ServerFrameType.StreamEnded ->
                mapOf("stream_id" to Field.Text, "sender_id" to Field.Text)
            ServerFrameType.CardActioned ->
                mapOf(
                    "message_id" to Field.Id,
                    "user_id" to Field.Text,
                    "action" to Field.Text,
                    "at" to Field.Text,
                )
            ServerFrameType.CardAck -> mapOf("ref" to Field.Text)
            ServerFrameType.ReadUpdated ->
                mapOf("user_id" to Field.Text, "last_read_msg_id" to Field.Id)
            ServerFrameType.SyncResponse -> mapOf("messages" to Field.Messages)
            ServerFrameType.Error -> mapOf("code" to Field.Integer)
        }

    private val messageFields =
        mapOf("id" to Field.Id, "sender_id" to Field.Text, "client_msg_id" to Field.Text)

    private enum class Field {
        /** A non-empty string. */
        Text,
        AnyText,
        /** A positive BIGSERIAL id, as a JSON integer or its decimal string. */
        Id,
        Integer,
        Array,
        StreamKindName,
        Messages;

        fun accepts(value: JsonElement?): Boolean =
            when (this) {
                Text -> value.text()?.isNotEmpty() == true
                AnyText -> value.text() != null
                Id -> value.wireId() != null
                Integer -> (value as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull != null
                Array -> value is JsonArray
                StreamKindName -> StreamKind.entries.any { it.name == value.text() }
                Messages ->
                    value is JsonArray &&
                        value.all { message ->
                            message is JsonObject &&
                                messageFields.all { (key, field) -> field.accepts(message[key]) }
                        }
            }
    }
}

private fun JsonElement?.text(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content

/**
 * A message id as the gateway sends it (core protocol/message-id.ts): a BIGSERIAL value from 1 to
 * 2^53 - 1, as a JSON integer or as a decimal string matching [WIRE_ID_PATTERN]. Stored as a Long;
 * anything the gateway never emits is refused.
 */
internal fun JsonElement?.wireId(): Long? {
    val primitive = this as? JsonPrimitive ?: return null
    if (primitive.isString) return primitive.content.takeIf(WIRE_ID_PATTERN::matches)?.toLong()
    return primitive.longOrNull?.takeIf { it in 1..MAX_WIRE_ID }
}

/** The decimal form the gateway accepts (core WIRE_ID_PATTERN): 1 to 15 digits, no leading 0. */
internal val WIRE_ID_PATTERN = Regex("^[1-9][0-9]{0,14}$")
private const val MAX_WIRE_ID = (1L shl 53) - 1
