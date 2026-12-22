package io.github.kithwire.chat

import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.*

/** [timers] runs the Stream idle timers; tests pass a dispatcher on virtual time. */
class MessageCollection internal constructor(timers: CoroutineDispatcher) : AutoCloseable {
    constructor() : this(Dispatchers.Default.limitedParallelism(1))

    private var closed = false
    private val streamScope = CoroutineScope(SupervisorJob() + timers)
    private val streamTimers = mutableMapOf<String, Pair<String, Job>>()
    internal var streamIdleTimeoutMs = 60000L
    private val mutable = MutableStateFlow<List<Message>>(emptyList())
    val messages = mutable.asStateFlow()

    @Synchronized
    fun set(values: List<Message>) {
        if (closed) return
        mutable.value = values.filterNot { it.isDeleted }
        cancelFinishedStreamTimers()
    }

    /**
     * Adds or replaces [message] (core collection/message-reducer.ts). A server message replaces
     * the entry with its id only when [reconcile]; otherwise it confirms the unconfirmed entry its
     * own sender created under the same clientMsgId (an optimistic send or a Stream placeholder)
     * and is dropped when that entry is already confirmed. An unconfirmed entry replaces the
     * unconfirmed one with its clientMsgId. Tombstones are dropped.
     */
    @Synchronized
    fun upsert(message: Message, reconcile: Boolean = false) {
        if (closed || message.isDeleted) return
        val list = mutable.value.toMutableList()
        if (!upsertInto(list, message, reconcile)) return
        mutable.value = ordered(list)
        cancelFinishedStreamTimers()
    }

    /** Applies a whole page in one atomic update so observers never see half-merged prepends. */
    @Synchronized
    internal fun upsertAll(messages: List<Message>, reconcile: Boolean = false) {
        if (closed || messages.isEmpty()) return
        val list = mutable.value.toMutableList()
        var changed = false
        for (message in messages) {
            if (!message.isDeleted && upsertInto(list, message, reconcile)) {
                changed = true
            }
        }
        if (!changed) return
        mutable.value = ordered(list)
        cancelFinishedStreamTimers()
    }

    private fun upsertInto(
        list: MutableList<Message>,
        message: Message,
        reconcile: Boolean,
    ): Boolean {
        if (message.id > 0) latestSnapshots.forEach { it.protect(message.id) }
        val sameId = list.indexOfFirst { message.id > 0 && it.id == message.id }
        val index =
            if (sameId >= 0) sameId
            else if (message.id > 0)
                list.indexOfFirst { sendKey(it) == sendKey(message) && sendKey(it) != null }
            else list.indexOfFirst { it.id == 0L && it.clientMsgId == message.clientMsgId }
        when {
            index < 0 -> list.add(message)
            list[index].id == 0L || (reconcile && index == sameId) -> list[index] = message
            else -> return false
        }
        return true
    }

    internal class LatestSnapshot(
        val baseline: List<Message>,
        private val onOverflow: (() -> Unit)?,
    ) {
        val protectedIds = mutableSetOf<Long>()
        val deletedIds = mutableSetOf<Long>()
        val updates = mutableMapOf<Long, JsonElement>()
        val cards = mutableMapOf<Long, MutableList<JsonElement>>()
        var invalidated = false
            private set

        private val ids = mutableSetOf<Long>()
        private var cardCount = 0

        private fun track(id: Long): Boolean {
            if (invalidated) return false
            ids.add(id)
            if (ids.size + cardCount > 256) {
                invalidate()
                return false
            }
            return true
        }

        private fun invalidate() {
            if (invalidated) return
            invalidated = true
            ids.clear()
            protectedIds.clear()
            deletedIds.clear()
            updates.clear()
            cards.clear()
            cardCount = 0
            onOverflow?.invoke()
        }

        fun protect(id: Long) {
            if (track(id)) protectedIds.add(id)
        }

        fun delete(id: Long) {
            if (track(id)) deletedIds.add(id)
        }

        fun update(id: Long, frame: JsonElement) {
            if (!track(id)) return
            updates[id] = frame
            cardCount -= cards.remove(id)?.size ?: 0
        }

        fun card(id: Long, frame: JsonElement) {
            if (!track(id)) return
            if (
                cards[id].orEmpty().any {
                    it.str("user_id") == frame.str("user_id") && it.str("at") == frame.str("at")
                }
            )
                return
            if (ids.size + cardCount + 1 > 256) {
                invalidate()
                return
            }
            cards.getOrPut(id) { mutableListOf() }.add(frame)
            cardCount++
        }
    }

    private val latestSnapshots = mutableSetOf<LatestSnapshot>()

    @Synchronized
    internal fun beginLatestRefresh(onOverflow: (() -> Unit)? = null) =
        LatestSnapshot(mutable.value, onOverflow).also { latestSnapshots.add(it) }

    @Synchronized
    internal fun endLatestRefresh(snapshot: LatestSnapshot) {
        latestSnapshots.remove(snapshot)
    }

    @Synchronized
    internal fun reconcileLatest(page: List<Message>, hasMore: Boolean, snapshot: LatestSnapshot) {
        if (closed) return
        if (snapshot.invalidated) return
        val prior = snapshot.baseline.filter { it.id > 0 }.associateBy { it.id }
        val ids = page.map { it.id }.toSet()
        val floor = page.minOfOrNull { it.id } ?: Long.MAX_VALUE
        val values =
            mutable.value
                .filter {
                    it.id !in snapshot.deletedIds &&
                        (it.id <= 0 ||
                            prior[it.id] != it ||
                            it.id in ids ||
                            (hasMore && it.id < floor))
                }
                .toMutableList()
        for (fetched in page) {
            if (fetched.isDeleted || fetched.id in snapshot.deletedIds) continue
            val index =
                values.indexOfFirst {
                    (fetched.id != 0L && it.id == fetched.id) ||
                        (it.id == 0L && sendKey(it) != null && sendKey(it) == sendKey(fetched))
                }
            if (fetched.id in snapshot.protectedIds && index >= 0 && values[index].id > 0) continue
            var message = fetched
            snapshot.updates[fetched.id]?.let {
                message =
                    message.copy(
                        content = it.str("content"),
                        metadata = it.objectValue("metadata"),
                        updatedAt = it.str("updated_at"),
                    )
            }
            snapshot.cards[fetched.id].orEmpty().forEach { message = applyCard(message, it) }
            if (index >= 0) values[index] = message else values.add(message)
        }
        val confirmed = values.filter { it.id > 0 }.mapNotNull(::sendKey).toSet()
        mutable.value = ordered(values.filterNot { it.id <= 0 && sendKey(it) in confirmed })
        cancelFinishedStreamTimers()
    }

    private fun applyCard(message: Message, frame: JsonElement): Message {
        val actions = message.metadata.array("_actions")
        if (
            actions.any {
                it.str("user_id") == frame.str("user_id") && it.str("at") == frame.str("at")
            }
        )
            return message
        return message.copy(
            metadata =
                JsonObject(
                    message.metadata +
                        ("_actions" to
                            JsonArray(
                                actions +
                                    obj(
                                        "user_id" to frame.str("user_id"),
                                        "at" to frame.str("at"),
                                        "action" to frame.str("action"),
                                        "data" to frame.objectValue("data"),
                                    )
                            ))
                )
        )
    }

    /**
     * Confirms this client's own unconfirmed send: `updatedAt` takes the server's `createdAt` (the
     * value the gateway stores for both, so the row never reads as edited) and the list re-sorts.
     */
    @Synchronized
    fun ack(clientId: String, id: Long, at: String) {
        if (closed) return
        latestSnapshots.forEach { it.protect(id) }
        val index = mutable.value.indexOfFirst { isOwnSend(it, clientId) && it.id == 0L }
        if (index < 0) return
        val list = mutable.value.toMutableList()
        list[index] =
            list[index].copy(
                id = id,
                createdAt = at,
                updatedAt = at,
                sendingStatus = SendingStatus.sent,
            )
        mutable.value = ordered(list)
        cancelFinishedStreamTimers()
    }

    /** Sends made before the first connect, with no sender yet, belong to [senderId]. */
    @Synchronized
    internal fun adoptUnsentSends(senderId: String) {
        if (closed) return
        mutable.value =
            mutable.value.map {
                if (it.id == 0L && it.senderId.isEmpty() && !it.isStream)
                    it.copy(senderId = senderId)
                else it
            }
    }

    @Synchronized
    fun status(clientId: String, status: SendingStatus) {
        if (closed) return
        mutable.value =
            mutable.value.map {
                if (isOwnSend(it, clientId)) it.copy(sendingStatus = status) else it
            }
    }

    @Synchronized
    fun remove(id: Long) {
        if (closed || id <= 0) return
        latestSnapshots.forEach { it.delete(id) }
        mutable.value = mutable.value.filterNot { it.id == id }
        cancelFinishedStreamTimers()
    }

    @Synchronized
    fun clearStreams() {
        streamTimers.values.forEach { it.second.cancel() }
        streamTimers.clear()
        mutable.value = mutable.value.filterNot { it.isStream }
    }

    /** Applies a server frame; a frame of another type or missing a field it needs is ignored. */
    @Synchronized
    fun apply(frame: JsonElement) {
        if (closed) return
        val decoded = ServerFrameDecoder.decode(frame, channelScoped = false)
        val type = (decoded as? FrameDecoding.Frame)?.frame?.type ?: return
        when (type) {
            ServerFrameType.MessageNew -> upsert(Message.fromWire(frame))
            ServerFrameType.MessageUpdated -> {
                latestSnapshots.forEach { it.update(frame.long("id"), frame) }
                mutable.value =
                    mutable.value.map {
                        if (it.id == frame.long("id"))
                            it.copy(
                                content = frame.str("content"),
                                metadata = frame.objectValue("metadata"),
                                updatedAt = frame.str("updated_at"),
                            )
                        else it
                    }
            }
            ServerFrameType.MessageDeleted -> remove(frame.long("id"))
            ServerFrameType.StreamUpdated -> {
                val id = frame.str("stream_id")
                val sender = frame.str("sender_id")
                val kind = frame.str("kind")
                val value =
                    if (kind == StreamKind.activity.name)
                        StreamActivity.parse(frame.str("text")) ?: return
                    else JsonPrimitive(frame.str("text"))
                val old = mutable.value.firstOrNull { it.clientMsgId == id }
                if (old != null && (!old.isStream || old.senderId != sender)) return
                val stream =
                    JsonObject((old?.metadata?.objectValue("stream") ?: obj()) + (kind to value))
                val m =
                    (old
                            ?: Message(
                                channelId = frame.str("channel_id"),
                                senderId = sender,
                                clientMsgId = id,
                            ))
                        .copy(
                            content = stream.str("text"),
                            metadata = obj("agent" to true, "stream" to stream),
                            sendingStatus = SendingStatus.pending,
                        )
                upsert(m, true)
                armStreamTimer(id, sender)
            }
            ServerFrameType.StreamEnded -> {
                val id = frame.str("stream_id")
                val sender = frame.str("sender_id")
                if (streamTimers[id]?.first == sender) streamTimers.remove(id)?.second?.cancel()
                mutable.value =
                    mutable.value.filterNot {
                        it.isStream && it.clientMsgId == id && it.senderId == sender
                    }
            }
            ServerFrameType.CardActioned -> {
                val id = frame.long("message_id")
                latestSnapshots.forEach { it.card(id, frame) }
                mutable.value = mutable.value.map { if (it.id == id) applyCard(it, frame) else it }
            }
            else -> Unit
        }
    }

    private fun cancelFinishedStreamTimers() {
        streamTimers.keys
            .toList()
            .filter { id ->
                mutable.value.none {
                    it.isStream && it.clientMsgId == id && it.senderId == streamTimers[id]?.first
                }
            }
            .forEach { streamTimers.remove(it)?.second?.cancel() }
    }

    private fun armStreamTimer(id: String, sender: String) {
        streamTimers.remove(id)?.second?.cancel()
        val timer =
            streamScope.launch(start = CoroutineStart.LAZY) {
                delay(streamIdleTimeoutMs)
                val owner = currentCoroutineContext()[Job]
                synchronized(this@MessageCollection) {
                    if (streamTimers[id]?.second !== owner) return@synchronized
                    streamTimers.remove(id)
                    mutable.value =
                        mutable.value.filterNot {
                            it.isStream && it.clientMsgId == id && it.senderId == sender
                        }
                }
            }
        streamTimers[id] = sender to timer
        timer.start()
    }

    @Synchronized
    override fun close() {
        if (closed) return
        closed = true
        latestSnapshots.clear()
        clearStreams()
        streamScope.cancel()
    }

    private fun isOwnSend(message: Message, clientId: String) =
        message.clientMsgId == clientId && !message.isStream

    private companion object {
        fun sendKey(message: Message) =
            message.clientMsgId.takeIf { it.isNotEmpty() }?.let { message.senderId to it }

        /** Confirmed messages ascend by id; unconfirmed entries follow in arrival order. */
        fun ordered(messages: List<Message>) =
            messages.sortedBy { if (it.id == 0L) Long.MAX_VALUE else it.id }
    }
}
