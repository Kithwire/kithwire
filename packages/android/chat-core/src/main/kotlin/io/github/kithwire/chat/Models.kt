package io.github.kithwire.chat

import java.time.Instant
import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

val kithwireJson = Json {
    ignoreUnknownKeys = true
    encodeDefaults = true
}

fun obj(vararg values: Pair<String, Any?>): JsonObject =
    JsonObject(values.associate { it.first to jsonValue(it.second) })

fun jsonValue(value: Any?): JsonElement =
    when (value) {
        null -> JsonNull
        is JsonElement -> value
        is String -> JsonPrimitive(value)
        is Boolean -> JsonPrimitive(value)
        is Number -> JsonPrimitive(value)
        is List<*> -> JsonArray(value.map(::jsonValue))
        else -> error("Unsupported JSON value")
    }

fun JsonElement.str(key: String): String =
    ((this as? JsonObject)?.get(key) as? JsonPrimitive)?.contentOrNull.orEmpty()

fun JsonElement.long(key: String): Long = str(key).toLongOrNull() ?: 0

fun JsonElement.flag(key: String): Boolean = str(key) == "true"

fun JsonElement.objectValue(key: String): JsonObject =
    (this as? JsonObject)?.get(key) as? JsonObject ?: obj()

fun JsonElement.array(key: String): List<JsonElement> =
    (this as? JsonObject)?.get(key) as? JsonArray ?: emptyList()

@Serializable
enum class ConnectionState {
    unauthorized,
    disconnected,
    connecting,
    connected,
    reconnecting,
}

@Serializable
enum class SendingStatus {
    pending,
    sent,
    failed,
}

@Serializable
enum class StreamKind {
    text,
    reasoning,
    activity,
}

@Serializable
enum class StreamEndStatus {
    cancelled,
    failed,
}

/** Invalid caller input is a KithwireException(4000), as the gateway answers it. */
internal inline fun requireInput(condition: Boolean, message: () -> String) {
    if (!condition) throw KithwireException(4000, message())
}

internal fun isUuid(value: String) =
    runCatching { UUID.fromString(value).toString().equals(value, ignoreCase = true) }
        .getOrDefault(false)

open class KithwireException(val code: Int, override val message: String) : Exception(message) {
    internal var httpStatusCode: Int? = null
        private set

    internal constructor(code: Int, message: String, httpStatusCode: Int) : this(code, message) {
        this.httpStatusCode = httpStatusCode
    }
}

/**
 * The request belongs to an identity that ended while it was under way (another identity connected,
 * the session was refused, or a newer `connect()` or a `disconnect()` overtook it): it was not
 * sent, or its answer is not delivered.
 */
class RequestSupersededException :
    KithwireException(0, "Request superseded: the signed-in identity changed")

/** A queued message send outlived `staleThresholdMs` without an acknowledgement and was dropped. */
class SendExpiredException :
    KithwireException(0, "Message send expired before it was acknowledged")

data class ChatClientOptions(
    val connectTimeoutMs: Long = 10000,
    val sendTimeoutMs: Long = 5000,
    val maxMessagesPerChannel: Int = 200,
    val maxChannels: Int = 100,
    /** Also how long an unacknowledged send stays queued (and is replayed) before it expires. */
    val staleThresholdMs: Long = 86400000,
    /**
     * The Application the users of this client belong to. Part of each identity's storage scope,
     * for hosts that sign users of several Applications into one gateway from one storage.
     */
    val applicationId: String? = null,
) {
    init {
        require(
            connectTimeoutMs > 0 &&
                sendTimeoutMs > 0 &&
                maxMessagesPerChannel > 0 &&
                maxChannels > 0 &&
                staleThresholdMs > 0
        )
    }
}

/** How an attachment is presented. */
enum class AttachmentKind {
    image,
    video,
    document,
}

@Serializable
data class Attachment(
    val id: Long = 0,
    val storageKey: String,
    val fileName: String,
    val mimeType: String,
    val fileSize: Long,
    val url: String? = null,
) {
    /** By MIME type, case-insensitively; a missing or other MIME type is a document. */
    val kind
        get() =
            mimeType.lowercase().let {
                when {
                    it.startsWith("image/") -> AttachmentKind.image
                    it.startsWith("video/") -> AttachmentKind.video
                    else -> AttachmentKind.document
                }
            }

    companion object {
        fun fromWire(v: JsonElement) =
            Attachment(
                v.long("id"),
                v.str("storage_key"),
                v.str("file_name"),
                v.str("mime_type"),
                v.long("file_size"),
                v.str("url").ifEmpty { null },
            )
    }
}

@Serializable
data class Message(
    val id: Long = 0,
    val channelId: String,
    val senderId: String,
    val type: String = "text",
    val content: String = "",
    val metadata: JsonObject = obj(),
    val customType: String? = null,
    val clientMsgId: String = UUID.randomUUID().toString(),
    val parentId: Long? = null,
    val isDeleted: Boolean = false,
    val createdAt: String = Instant.now().toString(),
    val updatedAt: String = "",
    val sender: JsonObject = obj(),
    val attachments: List<Attachment> = emptyList(),
    val sendingStatus: SendingStatus = SendingStatus.sent,
) {
    val isStream
        get() = id == 0L && metadata.flag("agent") && metadata["stream"] is JsonObject

    val resolvedType
        get() =
            when (type) {
                "file" ->
                    when (attachments.firstOrNull()?.kind) {
                        AttachmentKind.image -> "file.image"
                        AttachmentKind.video -> "file.video"
                        else -> "file"
                    }
                "custom",
                "system",
                "text" -> type
                // A newer gateway or a corrupt cache: rendered as the unknown-message fallback.
                else -> "unknown"
            }

    companion object {
        fun fromWire(v: JsonElement) =
            Message(
                v.long("id"),
                v.str("channel_id"),
                v.str("sender_id"),
                v.str("msg_type").ifEmpty { v.str("type") },
                v.str("content"),
                v.objectValue("metadata"),
                v.str("custom_type").ifEmpty { null },
                v.str("client_msg_id"),
                v.long("parent_id").takeIf { it > 0 },
                v.flag("is_deleted"),
                v.str("created_at"),
                v.str("updated_at"),
                v.objectValue("sender"),
                v.array("attachments").map(Attachment::fromWire),
            )
    }
}

/**
 * A channel member as stored. [isOnline] comes from the channel read; a member who joined since is
 * offline until a presence update says otherwise.
 */
@Serializable
data class Participant(
    val userId: String,
    val role: String,
    val metadata: JsonObject = obj(),
    val joinedAt: String = "",
    val isOnline: Boolean = false,
    /** Present on channel reads with a user profile. Membership events may omit it. */
    val nickname: String? = null,
    val profileUrl: String? = null,
) {
    val isAgent
        get() = metadata.flag("agent")

    companion object {
        fun fromWire(v: JsonElement) =
            Participant(
                v.str("user_id"),
                v.str("role"),
                v.objectValue("metadata"),
                v.str("joined_at"),
                v.flag("is_online"),
                v.str("nickname").ifEmpty { null },
                v.str("profile_url").ifEmpty { null },
            )
    }
}

data class Channel(
    val id: String,
    val type: String,
    val status: String,
    val metadata: JsonObject,
    val participants: List<Participant>,
    val myCapabilities: List<String> = emptyList(),
) {
    companion object {
        fun fromWire(v: JsonElement) =
            Channel(
                v.str("id"),
                v.str("type"),
                v.str("status"),
                v.objectValue("metadata"),
                v.array("participants").map(Participant::fromWire),
                capabilities(v.array("my_capabilities")),
            )

        /** The caller's capabilities; one outside CLIENT_ACTIONS fails the read, as in TS. */
        internal fun capabilities(values: List<JsonElement>): List<String> {
            val actions = values.map { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
            if (!actions.all { it in ServerFrameDecoder.clientActions })
                throw KithwireException(5000, "Invalid capabilities")
            return actions.filterNotNull()
        }
    }
}

@Serializable
data class ChannelSummary(
    val id: String,
    val type: String,
    val status: String,
    val participants: List<Participant> = emptyList(),
    val participantCount: Int = participants.size,
    val metadata: JsonObject = obj(),
    val createdAt: String = "",
    val updatedAt: String = "",
    val lastActivityAt: String = "",
    val lastMessage: Message? = null,
    val lastReadMsgId: Long? = null,
    val unreadCount: Int = 0,
    val unreadCountCapped: Boolean = false,
    val myCapabilities: List<String> = emptyList(),
) {
    companion object {
        private val CHANNEL_STATUSES = setOf("active", "ended", "archived")
        private val VALID_MESSAGE_TYPES = setOf("text", "file", "system", "custom")

        private fun requireString(body: JsonObject, key: String, errorKey: String = key): String =
            (body[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
                ?: throw KithwireException(5000, "Invalid $errorKey")

        private fun requireNonEmptyString(
            body: JsonObject,
            key: String,
            errorKey: String = key,
        ): String =
            (body[key] as? JsonPrimitive)
                ?.takeIf { it.isString }
                ?.content
                ?.takeIf { it.isNotEmpty() } ?: throw KithwireException(5000, "Invalid $errorKey")

        private fun requireNonNegativeInt(raw: JsonElement, key: String): Int =
            (raw as? JsonPrimitive)
                ?.takeIf { !it.isString }
                ?.longOrNull
                ?.takeIf { it in 0..Int.MAX_VALUE }
                ?.toInt() ?: throw KithwireException(5000, "Invalid $key")

        private fun requireBoolean(raw: JsonElement, key: String): Boolean =
            (raw as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
                ?: throw KithwireException(5000, "Invalid $key")

        private fun validateOptionalString(body: JsonObject, key: String, errorKey: String) {
            body[key]?.let { raw ->
                if (raw !is JsonPrimitive || !raw.isString) {
                    throw KithwireException(5000, "Invalid $errorKey")
                }
            }
        }

        private fun validateOptionalNullableString(
            body: JsonObject,
            key: String,
            errorKey: String,
            requireNonEmpty: Boolean = false,
        ) {
            body[key]?.let { raw ->
                if (raw !is JsonNull) {
                    if (
                        raw !is JsonPrimitive ||
                            !raw.isString ||
                            (requireNonEmpty && raw.content.isEmpty())
                    ) {
                        throw KithwireException(5000, "Invalid $errorKey")
                    }
                }
            }
        }

        private fun validateOptionalNullableObject(
            body: JsonObject,
            key: String,
            errorKey: String,
        ) {
            body[key]?.let { raw ->
                if (raw !is JsonNull && raw !is JsonObject) {
                    throw KithwireException(5000, "Invalid $errorKey")
                }
            }
        }

        private fun validateNestedParticipant(entry: JsonObject) {
            requireNonEmptyString(entry, "user_id", "participant.user_id")
            requireNonEmptyString(entry, "joined_at", "participant.joined_at")
            validateOptionalString(entry, "role", "participant.role")
            validateOptionalNullableString(entry, "left_at", "participant.left_at")
            entry["is_online"]?.let { rawOnline ->
                requireBoolean(rawOnline, "participant.is_online")
            }
            validateOptionalNullableString(entry, "nickname", "participant.nickname")
            validateOptionalNullableString(entry, "profile_url", "participant.profile_url")
            validateOptionalNullableObject(entry, "metadata", "participant.metadata")
        }

        private fun validateNestedAttachment(entry: JsonObject) {
            entry["id"]?.let { rawId ->
                if (rawId !is JsonNull) {
                    val zeroId =
                        (rawId as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull == 0L
                    if (!zeroId && rawId.wireId() == null) {
                        throw KithwireException(5000, "Invalid last_message.attachments.id")
                    }
                }
            }
            requireNonEmptyString(entry, "storage_key", "last_message.attachments.storage_key")
            requireNonEmptyString(entry, "file_name", "last_message.attachments.file_name")
            requireNonEmptyString(entry, "mime_type", "last_message.attachments.mime_type")
            val rawSize =
                entry["file_size"]
                    ?: throw KithwireException(5000, "Invalid last_message.attachments.file_size")
            requireNonNegativeInt(rawSize, "last_message.attachments.file_size")
            validateOptionalNullableString(
                entry,
                "thumbnail_key",
                "last_message.attachments.thumbnail_key",
            )
            validateOptionalNullableString(entry, "url", "last_message.attachments.url")
        }

        private fun validateNestedMessage(rawLast: JsonObject): String {
            if (rawLast["id"].wireId() == null) {
                throw KithwireException(5000, "Invalid last_message.id")
            }
            requireNonEmptyString(rawLast, "channel_id", "last_message.channel_id")
            requireNonEmptyString(rawLast, "sender_id", "last_message.sender_id")
            val msgType =
                (rawLast["type"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                    ?: throw KithwireException(5000, "Invalid last_message.type")
            if (msgType !in VALID_MESSAGE_TYPES) {
                throw KithwireException(5000, "Invalid last_message.type")
            }
            rawLast["msg_type"]?.let { rawMsgType ->
                if (rawMsgType !is JsonNull) {
                    val alias =
                        (rawMsgType as? JsonPrimitive)?.takeIf { it.isString }?.content
                            ?: throw KithwireException(5000, "Invalid last_message.msg_type")
                    if (alias != msgType) {
                        throw KithwireException(5000, "Invalid last_message.msg_type")
                    }
                }
            }
            requireNonEmptyString(rawLast, "created_at", "last_message.created_at")
            validateOptionalNullableString(
                rawLast,
                "updated_at",
                "last_message.updated_at",
                requireNonEmpty = true,
            )
            validateOptionalNullableString(rawLast, "content", "last_message.content")
            validateOptionalNullableString(rawLast, "custom_type", "last_message.custom_type")
            validateOptionalNullableString(rawLast, "client_msg_id", "last_message.client_msg_id")
            rawLast["parent_id"]?.let { rawParent ->
                if (rawParent !is JsonNull && rawParent.wireId() == null) {
                    throw KithwireException(5000, "Invalid last_message.parent_id")
                }
            }
            rawLast["is_deleted"]?.let { rawDeleted ->
                requireBoolean(rawDeleted, "last_message.is_deleted")
            }
            validateOptionalNullableObject(rawLast, "metadata", "last_message.metadata")
            rawLast["sender"]?.let { rawSender ->
                if (rawSender !is JsonNull) {
                    if (rawSender !is JsonObject) {
                        throw KithwireException(5000, "Invalid last_message.sender")
                    }
                    requireNonEmptyString(rawSender, "userId", "last_message.sender.userId")
                    requireString(rawSender, "nickname", "last_message.sender.nickname")
                    validateOptionalNullableString(
                        rawSender,
                        "profileUrl",
                        "last_message.sender.profileUrl",
                    )
                }
            }
            rawLast["attachments"]?.let { rawAttachments ->
                if (rawAttachments !is JsonNull) {
                    if (rawAttachments !is JsonArray) {
                        throw KithwireException(5000, "Invalid last_message.attachments")
                    }
                    for (entry in rawAttachments) {
                        if (entry !is JsonObject) {
                            throw KithwireException(5000, "Invalid last_message.attachments")
                        }
                        validateNestedAttachment(entry)
                    }
                }
            }
            return msgType
        }

        fun fromWire(v: JsonElement): ChannelSummary {
            val body = v as? JsonObject ?: throw KithwireException(5000, "Invalid channel summary")
            val id = requireNonEmptyString(body, "id")
            val type = requireNonEmptyString(body, "type")
            val createdAt = requireNonEmptyString(body, "created_at")
            val updatedAt = requireNonEmptyString(body, "updated_at")
            val status =
                when (val rawStatus = body["status"]) {
                    null -> "active"
                    is JsonPrimitive ->
                        rawStatus.takeIf { it.isString }?.content?.takeIf { it in CHANNEL_STATUSES }
                            ?: throw KithwireException(5000, "Invalid status")
                    else -> throw KithwireException(5000, "Invalid status")
                }
            val participants =
                when (val rawParticipants = body["participants"]) {
                    null -> emptyList()
                    is JsonArray ->
                        rawParticipants.map { entry ->
                            if (entry !is JsonObject) {
                                throw KithwireException(5000, "Invalid participants")
                            }
                            validateNestedParticipant(entry)
                            Participant.fromWire(entry)
                        }
                    else -> throw KithwireException(5000, "Invalid participants")
                }
            val participantCount =
                when (val rawCount = body["participant_count"]) {
                    null -> participants.size
                    else -> requireNonNegativeInt(rawCount, "participant_count")
                }
            val metadata =
                when (val rawMeta = body["metadata"]) {
                    null,
                    JsonNull -> obj()
                    is JsonObject -> rawMeta
                    else -> throw KithwireException(5000, "Invalid metadata")
                }
            val lastMessage =
                when (val rawLast = body["last_message"]) {
                    null,
                    JsonNull -> null
                    is JsonObject -> {
                        val restType = validateNestedMessage(rawLast)
                        Message.fromWire(rawLast).copy(type = restType)
                    }
                    else -> throw KithwireException(5000, "Invalid last_message")
                }
            val lastActivityAt =
                when (val rawActivity = body["last_activity_at"]) {
                    null -> lastMessage?.createdAt ?: createdAt
                    is JsonPrimitive ->
                        rawActivity.takeIf { it.isString }?.content?.takeIf { it.isNotEmpty() }
                            ?: throw KithwireException(5000, "Invalid last_activity_at")
                    else -> throw KithwireException(5000, "Invalid last_activity_at")
                }
            val lastReadMsgId =
                when (val rawRead = body["last_read_msg_id"]) {
                    null,
                    JsonNull -> null
                    else ->
                        rawRead.wireId()
                            ?: throw KithwireException(5000, "Invalid last_read_msg_id")
                }
            val unreadCount =
                when (val rawUnread = body["unread_count"]) {
                    null -> 0
                    else -> requireNonNegativeInt(rawUnread, "unread_count")
                }
            val unreadCountCapped =
                when (val rawCapped = body["unread_count_capped"]) {
                    null -> false
                    else -> requireBoolean(rawCapped, "unread_count_capped")
                }
            val myCapabilities =
                when (val rawCaps = body["my_capabilities"]) {
                    null -> emptyList()
                    is JsonArray -> Channel.capabilities(rawCaps)
                    else -> throw KithwireException(5000, "Invalid capabilities")
                }
            return ChannelSummary(
                id = id,
                type = type,
                status = status,
                participants = participants,
                participantCount = participantCount,
                metadata = metadata,
                createdAt = createdAt,
                updatedAt = updatedAt,
                lastActivityAt = lastActivityAt,
                lastMessage = lastMessage,
                lastReadMsgId = lastReadMsgId,
                unreadCount = unreadCount,
                unreadCountCapped = unreadCountCapped,
                myCapabilities = myCapabilities,
            )
        }
    }
}

data class ListChannelsParams(
    val cursor: String? = null,
    val limit: Int? = null,
    val status: String? = null,
    val type: String? = null,
)

data class ChannelListPage(val channels: List<ChannelSummary>, val nextCursor: String? = null) {
    companion object {
        fun fromWire(response: JsonElement): ChannelListPage {
            val body =
                response as? JsonObject
                    ?: throw KithwireException(5000, "Invalid channel list page")
            val channels =
                body["channels"] as? JsonArray
                    ?: throw KithwireException(5000, "Invalid channel list page")
            val nextCursor =
                when (val rawCursor = body["next_cursor"]) {
                    null,
                    JsonNull -> null
                    is JsonPrimitive ->
                        if (rawCursor.isString) rawCursor.content
                        else throw KithwireException(5000, "Invalid next_cursor")
                    else -> throw KithwireException(5000, "Invalid next_cursor")
                }
            return ChannelListPage(channels.map(ChannelSummary::fromWire), nextCursor)
        }
    }
}

data class UnreadSummaryParams(val status: String? = null, val type: String? = null)

@Serializable
data class UnreadSummary(
    val unreadChannels: Int = 0,
    val unreadMessages: Int = 0,
    val capped: Boolean = false,
) {
    companion object {
        fun fromWire(response: JsonElement): UnreadSummary {
            val body =
                response as? JsonObject ?: throw KithwireException(5000, "Invalid unread summary")
            val unreadChannels =
                (body["unread_channels"] as? JsonPrimitive)
                    ?.takeIf { !it.isString }
                    ?.longOrNull
                    ?.takeIf { it in 0..Int.MAX_VALUE }
                    ?.toInt() ?: throw KithwireException(5000, "Invalid unread_channels")
            val unreadMessages =
                (body["unread_messages"] as? JsonPrimitive)
                    ?.takeIf { !it.isString }
                    ?.longOrNull
                    ?.takeIf { it in 0..Int.MAX_VALUE }
                    ?.toInt() ?: throw KithwireException(5000, "Invalid unread_messages")
            val capped =
                when (val rawCapped = body["capped"]) {
                    null -> false
                    is JsonPrimitive ->
                        rawCapped.takeIf { !it.isString }?.booleanOrNull
                            ?: throw KithwireException(5000, "Invalid capped")
                    else -> throw KithwireException(5000, "Invalid capped")
                }
            return UnreadSummary(unreadChannels, unreadMessages, capped)
        }
    }
}

/**
 * Client-side hint: when `metadata.visible_to` is an array of user ids, only those users render the
 * message. Absent or malformed values (non-array, or entries that are not strings) leave the
 * message visible to everyone.
 */
fun isVisibleTo(message: Message, currentUserId: String?): Boolean {
    val visibleTo = message.metadata["visible_to"] as? JsonArray ?: return true
    if (visibleTo.any { it !is JsonPrimitive || !it.isString }) return true
    if (currentUserId == null) return false
    return visibleTo.any { (it as JsonPrimitive).content == currentUserId }
}

data class MessagePage(val messages: List<Message>, val hasMore: Boolean) {
    internal companion object {
        /** A REST page; anything without a `messages` array is a failed response, not history. */
        fun fromWire(response: JsonElement): MessagePage {
            val messages =
                (response as? JsonObject)?.get("messages") as? JsonArray
                    ?: throw KithwireException(5000, "Invalid message page")
            if (messages.any { (it as? JsonObject)?.get("id").wireId() == null })
                throw KithwireException(5000, "Invalid message id in page")
            return MessagePage(messages.map(Message::fromWire), response.flag("has_more"))
        }
    }
}

data class PendingMessage(
    val localMessage: Message,
    val result: kotlinx.coroutines.Deferred<Message>,
)

data class ChatEvent(val type: String, val payload: JsonElement)

/**
 * What can happen to a transport (core client/connection-state.ts): `connect` opens a socket (a
 * retry while reconnecting stays reconnecting), `open` completes it, `drop` is a close the
 * transport retries, `refresh` a 4001 it retries once with a new token, `authRejected` a refusal it
 * will not retry, and `disconnect` the client closing on purpose.
 */
@Suppress("EnumEntryName")
enum class ConnectionEvent {
    connect,
    open,
    drop,
    refresh,
    authRejected,
    disconnect,
}

/** The connection state table; the transport changes state only through it. */
fun nextConnectionState(state: ConnectionState, event: ConnectionEvent): ConnectionState =
    when (event) {
        ConnectionEvent.connect ->
            if (state == ConnectionState.reconnecting) state else ConnectionState.connecting
        ConnectionEvent.open -> if (state in live) ConnectionState.connected else state
        ConnectionEvent.drop,
        ConnectionEvent.refresh -> if (state in live) ConnectionState.reconnecting else state
        ConnectionEvent.authRejected -> if (state in live) ConnectionState.unauthorized else state
        ConnectionEvent.disconnect ->
            if (state == ConnectionState.disconnected) state else ConnectionState.disconnected
    }

private val live =
    setOf(ConnectionState.connecting, ConnectionState.connected, ConnectionState.reconnecting)

/** By event name; a name that is no [ConnectionEvent] leaves the state as it is. */
fun nextConnectionState(state: ConnectionState, event: String): ConnectionState =
    ConnectionEvent.entries.firstOrNull { it.name == event }?.let { nextConnectionState(state, it) }
        ?: state

fun nextMessageState(state: SendingStatus, event: String) =
    when {
        state == SendingStatus.pending && event == "ack" -> SendingStatus.sent
        state == SendingStatus.pending && event == "timeout" -> SendingStatus.failed
        state == SendingStatus.failed && event == "retry" -> SendingStatus.pending
        else -> state
    }

fun shouldGroup(a: Message?, b: Message?): Boolean {
    if (
        a == null ||
            b == null ||
            a.senderId != b.senderId ||
            a.type == "system" ||
            b.type == "system" ||
            a.parentId != null ||
            b.parentId != null ||
            a.isDeleted ||
            b.isDeleted ||
            a.sendingStatus != SendingStatus.sent ||
            b.sendingStatus != SendingStatus.sent
    )
        return false
    return runCatching {
            val earlier = Instant.parse(a.createdAt)
            val later = Instant.parse(b.createdAt)
            val zone = java.time.ZoneId.systemDefault()
            earlier.atZone(zone).toLocalDate() == later.atZone(zone).toLocalDate() &&
                (later.toEpochMilli() - earlier.toEpochMilli()) in 0 until 300000
        }
        .getOrDefault(false)
}
