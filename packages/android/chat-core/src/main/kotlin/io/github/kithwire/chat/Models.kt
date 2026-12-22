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
data class Participant(
    val userId: String,
    val role: String,
    val metadata: JsonObject = obj(),
    val joinedAt: String = "",
    val isOnline: Boolean = false,
    /** Present on channel reads with a user profile. Membership events may omit it. */
    val nickname: String? = null,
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
        private fun capabilities(values: List<JsonElement>): List<String> {
            val actions = values.map { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
            if (!actions.all { it in ServerFrameDecoder.clientActions })
                throw KithwireException(5000, "Invalid capabilities")
            return actions.filterNotNull()
        }
    }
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
