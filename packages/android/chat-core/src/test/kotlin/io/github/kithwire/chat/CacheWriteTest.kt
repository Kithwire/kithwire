package io.github.kithwire.chat

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

class CacheWriteTest {
    private val channel = "aaaaaaaa-0000-4000-8000-000000000001"
    private val streaming = "bbbbbbbb-0000-4000-8000-000000000002"

    /** Counts writes per cache key. */
    private class CountingStorage : CacheStorage by MemoryStorage() {
        val writes = ConcurrentHashMap<String, AtomicInteger>()
        private val values = MemoryStorage()

        override fun getItem(key: String) = values.getItem(key)

        override fun getAllKeys() = values.getAllKeys()

        override fun removeItem(key: String) = values.removeItem(key)

        override fun setItem(key: String, value: String) {
            writes.getOrPut(key) { AtomicInteger() }.incrementAndGet()
            values.setItem(key, value)
        }
    }

    private fun streamUpdate(index: Int) =
        obj(
            "type" to "stream.updated",
            "channel_id" to streaming,
            "stream_id" to "cccccccc-0000-4000-8000-000000000003",
            "sender_id" to "agent",
            "kind" to "text",
            "text" to "token $index",
        )

    private fun typing(index: Int) =
        obj(
            "type" to "typing.update",
            "channel_id" to streaming,
            "user_id" to "user-$index",
            "is_typing" to true,
        )

    @Test
    fun aBurstOfMessagesIsWrittenOnceAndEphemeralFramesNever() = runBlocking {
        val storage = CountingStorage()
        val client = KithwireChatClient("http://127.0.0.1", storage = storage) { "token" }
        try {
            val burst =
                (1..20L).map { wireMessage(channel, it) } +
                    (1..50).flatMap { listOf(streamUpdate(it), typing(it)) }
            ScriptedSocket.install(client, burst)
            client.messages(channel)
            client.messages(streaming)
            client.connect("alice")
            awaitCondition { MessageCache(storage).load(channel).size == 20 }
            awaitCondition { client.messages(streaming).value.isNotEmpty() }
            assertEquals(1, storage.writes["kithwire_messages_$channel"]?.get())
            assertEquals(null, storage.writes["kithwire_messages_$streaming"])
        } finally {
            client.close()
        }
    }
}
