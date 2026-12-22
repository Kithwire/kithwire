package io.github.kithwire.chat

import java.util.UUID
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Answers after which the same send may still succeed on a later connection. */
internal val RETRYABLE_SEND_ERRORS = setOf(4029, 5000)

/** A queued send as stored: the TypeScript SDK's entry, so both read each other's. */
internal class QueuedSend(
    val frame: JsonObject,
    val addedAt: Long,
    /** From when (epoch ms) the send is dropped instead of sent. */
    val expiresAt: Long,
    /** Keeps sends of one millisecond apart. */
    val order: Long,
    /** The queue that made the send, the only one that may give it up unanswered. */
    val owner: String,
) {
    val key
        get() = sendKeyOf(frame)

    fun toJson() =
        obj(
            "frame" to frame,
            "addedAt" to addedAt,
            "expiresAt" to expiresAt,
            "order" to order,
            "owner" to owner,
        )

    companion object {
        fun parse(raw: String?): QueuedSend? {
            val entry =
                raw?.let { runCatching { kithwireJson.parseToJsonElement(it) }.getOrNull() }
                    as? JsonObject ?: return null
            val addedAt = entry.number("addedAt") ?: return null
            val expiresAt = entry.number("expiresAt") ?: return null
            val order = entry.number("order") ?: return null
            val owner = entry.text("owner") ?: return null
            val frame = entry["frame"] as? JsonObject ?: return null
            // The transport refuses a frame the protocol does not accept, and a refused send stops
            // the replay: such an entry would hold back every send queued after it. A restored send
            // is held to the rule a new one is.
            val sendable =
                SendLimits.frameProblem(frame) == null &&
                    runCatching { ProtocolValidation.validate(frame) }.isSuccess
            return if (sendable) QueuedSend(frame, addedAt, expiresAt, order, owner) else null
        }

        /** The queue named in a stored entry, whether or not a run could send it. */
        fun ownerOf(raw: String?): String? =
            (raw?.let { runCatching { kithwireJson.parseToJsonElement(it) }.getOrNull() }
                    as? JsonObject)
                ?.text("owner")

        /** A whole number a JavaScript client could have written exactly; null for any other. */
        private fun JsonObject.number(key: String) =
            (this[key] as? JsonPrimitive)?.takeIf { !it.isString }?.content?.let(::safeInteger)

        private fun JsonObject.text(key: String) =
            (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
    }
}

/**
 * The message sends the gateway has not answered yet, in the order they were made. A send stays
 * until it is settled, so one the process did not live to see acknowledged is sent again by the
 * next run (the gateway answers a repeated send with the stored message).
 *
 * Sends are held in memory until [open] names the identity they belong to; from then on each is one
 * storage entry under that identity's keys, and no other identity's entries are read, replaced or
 * removed before they expire. The storage may be shared with other clients of the same identity:
 * this queue also sends what they left unanswered, and gives up ([abandon]) only the sends it made
 * itself.
 *
 * Storage is best effort. A storage call that throws is passed to [reportError] and the queue
 * carries on from memory, so the outcome of a send never depends on it.
 */
internal class OfflineQueue(
    private val storage: CacheStorage?,
    private val now: () -> Long = System::currentTimeMillis,
    private val lifetimeMs: () -> Long = { ChatClientOptions().staleThresholdMs },
    private val reportError: (Exception) -> Unit = { throw it },
    private val owner: String = UUID.randomUUID().toString(),
) {
    private var entries = listOf<QueuedSend>()
    private var prefix: String? = null
    private var nextOrder = 0L
    /** Storage keys of settled sends whose entry could not be removed yet. */
    private val unremoved = mutableSetOf<String>()

    /**
     * Binds the queue to [scope] (a [storageScope]) and takes in the sends stored under it that it
     * does not hold yet: they come first, then those made before the identity was known, which are
     * stored now. Opening the scope it is bound to again takes in what other clients stored since.
     * Entries any identity left to expire are removed.
     */
    @Synchronized
    fun open(scope: String) {
        val next = queueKeyPrefix(scope)
        if (prefix != null && prefix != next) close()
        val unsaved = prefix == null
        val held = entries
        prefix = next
        val stored = restore(next)
        nextOrder = stored.fold(nextOrder) { order, entry -> maxOf(order, entry.order + 1) }
        if (!unsaved) {
            // What storage holds now wins: another client may have queued one of these sends
            // again since, with its own entry.
            val inStorage = stored.map { it.key }.toSet()
            entries = (held.filter { it.key !in inStorage } + stored).sortedWith(inOrder)
        } else {
            val holds = held.map { it.key }.toSet()
            val restored = stored.filter { it.key !in holds }
            val saved =
                held.map { QueuedSend(it.frame, it.addedAt, it.expiresAt, nextOrder++, it.owner) }
            entries = restored + saved
            // Numbered again first, a send is never stored with an unsafe order.
            if (!renumberIfExhausted()) saved.forEach(::write)
        }
        renumberIfExhausted()
    }

    /**
     * Numbers the held sends again from 0, in their order, once the next order would leave the
     * safe-integer range: a restart discards an entry whose order is not a safe integer (as the
     * TypeScript SDK does). Answers whether it did. Only the sends it made itself are stored again:
     * another client's entry stays as that client wrote it.
     */
    private fun renumberIfExhausted(): Boolean {
        if (nextOrder <= MAX_SAFE_INTEGER) return false
        entries =
            entries.mapIndexed { order, it ->
                QueuedSend(it.frame, it.addedAt, it.expiresAt, order.toLong(), it.owner)
            }
        nextOrder = entries.size.toLong()
        entries.filter { it.owner == owner }.forEach(::write)
        return true
    }

    /** Forgets the sends held in memory and the identity; storage keeps its entries. */
    @Synchronized
    fun close() {
        entries = emptyList()
        prefix = null
    }

    /**
     * Adds a send, replacing one already queued for the same channel and `client_msg_id`. When it
     * cannot be stored the failure is reported and the send stays queued in memory: it is sent, but
     * would not survive the process.
     */
    @Synchronized
    fun enqueue(frame: JsonObject) {
        require(frame.str("type") == "message.send")
        renumberIfExhausted()
        val addedAt = now()
        val entry = QueuedSend(frame, addedAt, addedAt + lifetimeMs(), nextOrder++, owner)
        entries = entries.filter { it.key != entry.key } + entry
        write(entry)
    }

    /**
     * Sends every queued frame in order, stopping at the first [send] refuses. Sent frames stay
     * queued until [remove] settles them.
     */
    @Synchronized
    fun flush(send: (JsonObject) -> Boolean) {
        unremoved.toList().forEach(::erase)
        for (entry in entries) if (!send(entry.frame)) return
    }

    /**
     * Settles a send: it is no longer queued, whoever made it. When its stored entry cannot be
     * removed the failure is reported once and the removal is tried again on every later [flush];
     * this queue never sends it again.
     */
    @Synchronized
    fun remove(channelId: String, clientMsgId: String) {
        val key = sendKey(channelId, clientMsgId)
        val remaining = entries.filter { it.key != key }
        if (remaining.size == entries.size) return
        entries = remaining
        eraseEntry(key)
    }

    fun remove(frame: JsonObject) = remove(frame.str("channel_id"), frame.str("client_msg_id"))

    /** The queued send carrying [ref]. */
    @Synchronized
    fun sendOf(ref: String): JsonObject? = entries.firstOrNull { it.frame.str("ref") == ref }?.frame

    /** Removes and returns the frames whose lifetime has passed. */
    @Synchronized
    fun takeExpired(): List<JsonObject> {
        val now = now()
        val expired = entries.filter { it.expiresAt <= now }
        expired.forEach { remove(it.frame) }
        return expired.map { it.frame }
    }

    @Synchronized fun frames(): List<JsonObject> = entries.map { it.frame }

    /**
     * Gives up every send this queue holds. Those it made itself are removed from storage too;
     * those another client stored stay there for whoever opens the identity next, until the gateway
     * answers them or they expire.
     */
    @Synchronized
    fun abandon() {
        entries.filter { it.owner == owner && storesOwn(it) }.forEach { eraseEntry(it.key) }
        entries = emptyList()
    }

    /**
     * Whether the stored entry of a send this queue made is still its own: another client may have
     * queued the same send since, and stored its own.
     */
    private fun storesOwn(entry: QueuedSend): Boolean {
        val key = (prefix ?: return false) + entry.key
        val read = attempt { Read(storage?.getItem(key)) } ?: return false
        // Whether a later run could send it does not decide whose it is.
        return QueuedSend.ownerOf(read.raw) == owner
    }

    /** Reads the identity's entries, oldest first, and tidies what it passes. */
    private fun restore(prefix: String): List<QueuedSend> {
        val restored = mutableListOf<QueuedSend>()
        var unreadable = 0
        for (key in attempt { storage?.getAllKeys() }.orEmpty()) {
            // A settled send is not taken in again because its entry outlived it.
            if (!isQueueEntryKey(key) || key in unremoved) continue
            val read = attempt { Read(storage?.getItem(key)) } ?: continue
            val entry = QueuedSend.parse(read.raw)
            if (!key.startsWith(prefix)) {
                // Its owner would drop it too; nothing else of another identity goes.
                if (entry != null && entry.expiresAt <= now()) erase(key)
            } else if (entry != null && key == prefix + entry.key) restored.add(entry)
            else {
                erase(key)
                unreadable++
            }
        }
        if (unreadable > 0)
            reportError(
                IllegalStateException("Discarded $unreadable unreadable offline queue entries")
            )
        return restored.sortedWith(inOrder)
    }

    /** One storage read, which may find nothing. */
    private class Read(val raw: String?)

    /** Runs one storage call; a failure is reported and answers null. */
    private fun <T> attempt(call: () -> T): T? =
        try {
            call()
        } catch (e: Exception) {
            reportError(e)
            null
        }

    private fun write(entry: QueuedSend) {
        val key = (prefix ?: return) + entry.key
        unremoved.remove(key)
        attempt { storage?.setItem(key, entry.toJson().toString()) }
    }

    private fun eraseEntry(key: String) {
        prefix?.let { erase(it + key) }
    }

    /** Removes one stored entry; a failure is reported once and retried later. */
    private fun erase(key: String) {
        try {
            storage?.removeItem(key)
            unremoved.remove(key)
        } catch (e: Exception) {
            if (unremoved.add(key)) reportError(e)
        }
    }

    private companion object {
        val inOrder = compareBy<QueuedSend>({ it.addedAt }, { it.order })
        const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
    }
}
