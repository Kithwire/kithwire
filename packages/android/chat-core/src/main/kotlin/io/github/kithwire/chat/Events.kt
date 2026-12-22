package io.github.kithwire.chat

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

data class UserInfo(
    val userId: String,
    val nickname: String,
    val name: String,
    val profileUrl: String?,
) {
    companion object {
        fun fromWire(v: JsonElement) =
            UserInfo(
                v.str("userId").ifEmpty { v.str("user_id") },
                v.str("nickname"),
                v.str("name"),
                v.str("profileUrl").ifEmpty { v.str("profile_url") }.ifEmpty { null },
            )
    }
}

data class ReadReceipt(val userId: String, val lastReadMsgId: Long) {
    companion object {
        fun fromWire(v: JsonElement) = ReadReceipt(v.str("user_id"), v.long("last_read_msg_id"))
    }
}

data class PresenceUpdate(val userId: String, val status: String) {
    companion object {
        fun fromWire(v: JsonElement) = PresenceUpdate(v.str("user_id"), v.str("status"))
    }
}

data class TypingUpdate(val channelId: String, val userId: String, val isTyping: Boolean) {
    companion object {
        fun fromWire(v: JsonElement) =
            TypingUpdate(v.str("channel_id"), v.str("user_id"), v.flag("is_typing"))
    }
}

data class StreamUpdate(
    val channelId: String,
    val streamId: String,
    val senderId: String,
    val kind: StreamKind,
    val text: String,
) {
    companion object {
        /** Throws KithwireException(4000) for a kind this SDK does not know. */
        fun fromWire(v: JsonElement) =
            fromWireOrNull(v) ?: throw KithwireException(4000, "Unknown Stream kind")

        internal fun fromWireOrNull(v: JsonElement) =
            StreamKind.entries
                .firstOrNull { it.name == v.str("kind") }
                ?.let {
                    StreamUpdate(
                        v.str("channel_id"),
                        v.str("stream_id"),
                        v.str("sender_id"),
                        it,
                        v.str("text"),
                    )
                }
    }
}

data class StreamEnd(
    val channelId: String,
    val streamId: String,
    val senderId: String,
    val status: StreamEndStatus,
) {
    companion object {
        /** Throws KithwireException(4000) for a status this SDK does not know. */
        fun fromWire(v: JsonElement) =
            fromWireOrNull(v) ?: throw KithwireException(4000, "Unknown Stream end status")

        internal fun fromWireOrNull(v: JsonElement) =
            StreamEndStatus.entries
                .firstOrNull { it.name == v.str("status") }
                ?.let { StreamEnd(v.str("channel_id"), v.str("stream_id"), v.str("sender_id"), it) }
    }
}

data class CardActionEvent(
    val channelId: String,
    val messageId: Long,
    val userId: String,
    val action: String,
    val data: JsonObject,
    val at: String,
) {
    companion object {
        fun fromWire(v: JsonElement) =
            CardActionEvent(
                v.str("channel_id"),
                v.long("message_id"),
                v.str("user_id"),
                v.str("action"),
                v.objectValue("data"),
                v.str("at"),
            )
    }
}

/** participant.joined or participant.updated: the participant as stored (joined_at, metadata). */
data class ParticipantChange(val channelId: String, val participant: Participant) {
    companion object {
        fun fromWire(v: JsonElement) =
            ParticipantChange(v.str("channel_id"), Participant.fromWire(v))
    }
}

data class ParticipantLeft(val channelId: String, val userId: String) {
    companion object {
        fun fromWire(v: JsonElement) = ParticipantLeft(v.str("channel_id"), v.str("user_id"))
    }
}

val KithwireChatClient.messageEvents
    get() = events.filter { it.type == "message.new" }.map { Message.fromWire(it.payload) }
val KithwireChatClient.typingUpdates
    get() = events.filter { it.type == "typing.update" }.map { TypingUpdate.fromWire(it.payload) }
val KithwireChatClient.participantJoins
    get() =
        events
            .filter { it.type == "participant.joined" }
            .map { ParticipantChange.fromWire(it.payload) }
val KithwireChatClient.participantUpdates
    get() =
        events
            .filter { it.type == "participant.updated" }
            .map { ParticipantChange.fromWire(it.payload) }
val KithwireChatClient.participantLeaves
    get() =
        events.filter { it.type == "participant.left" }.map { ParticipantLeft.fromWire(it.payload) }
val KithwireChatClient.presenceUpdates
    get() =
        events.filter { it.type == "presence.update" }.map { PresenceUpdate.fromWire(it.payload) }
val KithwireChatClient.streamUpdates
    get() = events.streamUpdates()
val KithwireChatClient.streamEndings
    get() = events.streamEndings()

/** Events of a value this SDK does not know are skipped; the flow keeps going. */
internal fun Flow<ChatEvent>.streamUpdates() =
    filter { it.type == "stream.updated" }.mapNotNull { StreamUpdate.fromWireOrNull(it.payload) }

internal fun Flow<ChatEvent>.streamEndings() =
    filter { it.type == "stream.ended" }.mapNotNull { StreamEnd.fromWireOrNull(it.payload) }

val KithwireChatClient.cardActions
    get() =
        events.filter { it.type == "card.actioned" }.map { CardActionEvent.fromWire(it.payload) }

suspend fun KithwireChatClient.readReceipts(channelId: String) =
    getReadReceipts(channelId).array("receipts").map(ReadReceipt::fromWire)
