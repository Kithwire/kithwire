package io.github.kithwire.chat

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OfflineQueueTest {
    /** A number past a Long, written with a huge exponent, is refused without being expanded. */
    @Test(timeout = 1_000)
    fun aParentIdWrittenWithAHugeExponentIsRefusedAtOnce() {
        val frame =
            """{"type":"message.send","ref":"r","channel_id":"11111111-1111-4111-8111-111111111111",""" +
                """"client_msg_id":"22222222-2222-4222-8222-222222222222","msg_type":"text",""" +
                """"content":"hi","parent_id":1e10000000}"""
        val parsed = kithwireJson.parseToJsonElement(frame)
        assertFalse(runCatching { ProtocolValidation.validate(parsed) }.isSuccess)
        val entry = """{"frame":$frame,"addedAt":1,"expiresAt":2,"order":0,"owner":"o"}"""
        assertEquals(null, QueuedSend.parse(entry))
    }

    private val alice = storageScope("https://chat.example.com", "demo", "alice")
    private val bob = storageScope("https://chat.example.com", "demo", "bob")
    private var now = 1_000L

    private fun uuid(name: String) = java.util.UUID.nameUUIDFromBytes(name.toByteArray()).toString()

    /** A valid send, its ids derived from the readable names given. */
    private fun send(channel: String, clientMsgId: String, content: String = clientMsgId) =
        obj(
            "type" to "message.send",
            "ref" to uuid("ref-$channel-$clientMsgId"),
            "channel_id" to uuid(channel),
            "client_msg_id" to uuid(clientMsgId),
            "msg_type" to "text",
            "content" to content,
            "metadata" to obj(),
        )

    private fun queue(storage: CacheStorage?, owner: String = "owner", lifetime: Long = 1_000) =
        OfflineQueue(storage, now = { now }, lifetimeMs = { lifetime }, owner = owner)

    private fun OfflineQueue.contents() = frames().map { it.str("content") }

    @Test
    fun theSameClientMsgIdInTwoChannelsIsTwoSends() {
        val storage = MemoryStorage()
        val queue = queue(storage).apply { open(alice) }
        queue.enqueue(send("channel-a", "cmid"))
        queue.enqueue(send("channel-b", "cmid"))
        assertEquals(2, queue.frames().size)
        assertEquals(2, storage.values.keys.count(::isQueueEntryKey))
        queue.remove(uuid("channel-a"), uuid("cmid"))
        assertEquals(listOf(uuid("channel-b")), queue.frames().map { it.str("channel_id") })
    }

    @Test
    fun aStoredSendTheProtocolRefusesIsDiscardedInsteadOfHoldingBackTheRest() {
        val storage = MemoryStorage()
        val refused =
            JsonObject(
                send("channel", "refused") + ("client_msg_id" to JsonPrimitive("not-a-uuid"))
            )
        val valid = send("channel", "valid")
        listOf(refused, valid).forEachIndexed { order, frame ->
            storage.setItem(
                queueKeyPrefix(alice) +
                    sendKey(frame.str("channel_id"), frame.str("client_msg_id")),
                QueuedSend(frame, now, now + 1_000, order.toLong(), "earlier").toJson().toString(),
            )
        }
        val errors = mutableListOf<Exception>()
        val queue =
            OfflineQueue(storage, now = { now }, reportError = { errors += it }).apply {
                open(alice)
            }
        assertEquals(listOf("valid"), queue.contents())
        assertEquals(
            listOf("Discarded 1 unreadable offline queue entries"),
            errors.map { it.message },
        )
    }

    @Test
    fun sendsAreNumberedAgainBeforeAnOrderWouldLeaveTheSafeIntegerRange() {
        val storage = MemoryStorage()
        val last = send("channel", "last")
        // Another run's entry keeps its order: it is that run's to write.
        storage.setItem(
            queueKeyPrefix(alice) + sendKey(last.str("channel_id"), last.str("client_msg_id")),
            QueuedSend(last, now - 1, now + 1_000, 9_007_199_254_740_991L, "earlier")
                .toJson()
                .toString(),
        )
        queue(storage).apply { open(alice) }.enqueue(send("channel", "next"))
        val errors = mutableListOf<Exception>()
        val restarted =
            OfflineQueue(storage, now = { now }, reportError = { errors += it }).apply {
                open(alice)
            }
        assertEquals(listOf("last", "next"), restarted.contents())
        assertEquals(emptyList<Exception>(), errors)
    }

    @Test
    fun noOrderOutsideTheSafeIntegerRangeIsEverStoredEvenWhileOpening() {
        val storage = MemoryStorage()
        val last = send("channel", "last")
        storage.setItem(
            queueKeyPrefix(alice) + sendKey(last.str("channel_id"), last.str("client_msg_id")),
            QueuedSend(last, now, now + 1_000, 9_007_199_254_740_991L, "earlier")
                .toJson()
                .toString(),
        )
        val written = mutableListOf<Long>()
        val recording =
            object : CacheStorage by storage {
                override fun setItem(key: String, value: String) {
                    written += checkNotNull(QueuedSend.parse(value)).order
                    storage.setItem(key, value)
                }
            }
        val queue = queue(recording)
        queue.enqueue(send("channel", "before the identity"))
        queue.open(alice)
        assertEquals(listOf("last", "before the identity"), queue.contents())
        assertTrue(written.isNotEmpty())
        assertEquals(emptyList<Long>(), written.filter { it !in 0..9_007_199_254_740_991L })
    }

    @Test
    fun numberingAgainNeverWritesBackOverTheSendAnotherClientStoredSince() {
        val storage = MemoryStorage()
        val first = queue(storage, owner = "first").apply { open(alice) }
        first.enqueue(send("channel", "shared", "first"))
        val second = queue(storage, owner = "second").apply { open(alice) }
        second.enqueue(send("channel", "shared", "second"))
        val other = send("channel", "other")
        second.enqueue(other)
        val otherKey =
            queueKeyPrefix(alice) + sendKey(other.str("channel_id"), other.str("client_msg_id"))
        val stored = checkNotNull(QueuedSend.parse(storage.getItem(otherKey)))
        storage.setItem(
            otherKey,
            QueuedSend(
                    stored.frame,
                    stored.addedAt,
                    stored.expiresAt,
                    9_007_199_254_740_991L,
                    "second",
                )
                .toJson()
                .toString(),
        )
        val sharedKey = queueKeyPrefix(alice) + sendKey(uuid("channel"), uuid("shared"))
        val shared = { checkNotNull(QueuedSend.parse(storage.getItem(sharedKey))) }

        first.open(alice)
        assertEquals("second", shared().owner)
        assertEquals("second", shared().frame.str("content"))
        first.abandon()
        assertEquals("second", shared().owner)
    }

    @Test
    fun aSendItGivesUpLeavesNoEntryEvenWhenNoRunCouldSendIt() {
        val storage = MemoryStorage()
        val queue = queue(storage).apply { open(alice) }
        queue.enqueue(send("channel", "too long", "x".repeat(5001)))
        queue.abandon()
        assertEquals(emptyList<String>(), storage.values.keys.filter(::isQueueEntryKey))
    }

    @Test
    fun aRetriedSendReplacesItsQueuedCopy() {
        val queue = queue(MemoryStorage()).apply { open(alice) }
        queue.enqueue(send("channel", "cmid", "first"))
        queue.enqueue(send("channel", "cmid", "retry"))
        assertEquals(listOf("retry"), queue.contents())
    }

    @Test
    fun anIdentityTakesInOnlyWhatWasStoredUnderIt() {
        val storage = MemoryStorage()
        queue(storage).apply {
            open(alice)
            enqueue(send("channel", "alice's"))
        }
        queue(storage).apply {
            open(bob)
            enqueue(send("channel", "bob's"))
        }
        assertEquals(listOf("alice's"), queue(storage).apply { open(alice) }.contents())
        assertEquals(listOf("bob's"), queue(storage).apply { open(bob) }.contents())
    }

    @Test
    fun sendsMadeBeforeTheIdentityWasKnownFollowItsStoredOnes() {
        val storage = MemoryStorage()
        queue(storage, owner = "earlier").apply {
            open(alice)
            enqueue(send("channel", "stored"))
        }
        val queue = queue(storage)
        queue.enqueue(send("channel", "unsent"))
        assertTrue(storage.values.keys.none { it.startsWith(queueKeyPrefix(bob)) })
        queue.open(alice)
        assertEquals(listOf("stored", "unsent"), queue.contents())
        assertEquals(2, storage.values.keys.count { it.startsWith(queueKeyPrefix(alice)) })
    }

    @Test
    fun abandoningGivesUpOnlyTheSendsThisQueueStored() {
        val storage = MemoryStorage()
        queue(storage, owner = "earlier").apply {
            open(alice)
            enqueue(send("channel", "earlier run"))
        }
        val queue = queue(storage, owner = "current").apply { open(alice) }
        queue.enqueue(send("channel", "this run"))
        queue.abandon()
        assertEquals(emptyList<JsonObject>(), queue.frames())
        assertEquals(listOf("earlier run"), queue(storage).apply { open(alice) }.contents())
    }

    @Test
    fun aSendPastItsLifetimeExpiresAndLeavesStorage() {
        val storage = MemoryStorage()
        val queue = queue(storage, lifetime = 100).apply { open(alice) }
        queue.enqueue(send("channel", "old"))
        now += 50
        queue.enqueue(send("channel", "new"))
        now += 60
        assertEquals(listOf("old"), queue.takeExpired().map { it.str("content") })
        assertEquals(listOf("new"), queue.contents())
        assertEquals(1, storage.values.keys.count(::isQueueEntryKey))
    }

    @Test
    fun aSendThatCannotBeStoredIsReportedAndStillSent() {
        val errors = mutableListOf<Exception>()
        val failing =
            object : CacheStorage {
                override fun getItem(key: String): String? = null

                override fun setItem(key: String, value: String) =
                    throw IllegalStateException("Storage full")

                override fun removeItem(key: String) {}

                override fun getAllKeys() = emptyList<String>()
            }
        val queue =
            OfflineQueue(failing, now = { now }, reportError = { errors += it }).apply {
                open(alice)
            }
        queue.enqueue(send("channel", "note"))
        val sent = mutableListOf<String>()
        queue.flush {
            sent += it.str("content")
            true
        }
        assertEquals(listOf("note"), sent)
        assertEquals(listOf("Storage full"), errors.map { it.message })
    }

    @Test
    fun flushingStopsAtTheFirstRefusedSendAndKeepsEverySentOne() {
        val queue = queue(MemoryStorage()).apply { open(alice) }
        listOf("one", "two", "three").forEach { queue.enqueue(send("channel", it)) }
        val sent = mutableListOf<String>()
        queue.flush {
            sent += it.str("content")
            sent.size < 2
        }
        assertEquals(listOf("one", "two"), sent)
        assertEquals(listOf("one", "two", "three"), queue.contents())
    }

    @Test
    fun clearingKithwireStorageKeepsStoredSendsAndClearingStoredSendsRemovesOneIdentitys() {
        val storage = MemoryStorage()
        queue(storage).apply {
            open(alice)
            enqueue(send("channel", "alice's"))
        }
        queue(storage).apply {
            open(bob)
            enqueue(send("channel", "bob's"))
        }
        storage.setItem("kithwire_messages_channel", "cached")
        storage.setItem("product_preference", "kept")
        clearKithwireStorage(storage) { throw it }
        assertFalse("kithwire_messages_channel" in storage.values)
        assertEquals(2, storage.values.keys.count(::isQueueEntryKey))
        clearStoredSends(storage, "https://chat.example.com", "demo", "alice")
        assertEquals(emptyList<String>(), queue(storage).apply { open(alice) }.contents())
        assertEquals(listOf("bob's"), queue(storage).apply { open(bob) }.contents())
        assertEquals("kept", storage.getItem("product_preference"))
    }
}
