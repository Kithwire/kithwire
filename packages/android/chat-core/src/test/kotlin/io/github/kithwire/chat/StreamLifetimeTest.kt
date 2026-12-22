package io.github.kithwire.chat

import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestCoroutineScheduler
import org.junit.Assert.*
import org.junit.Test

class StreamLifetimeTest {
    private fun update(
        id: String = "stream",
        sender: String = "agent",
        kind: String = "text",
        text: String = "working",
    ) =
        obj(
            "type" to "stream.updated",
            "channel_id" to "channel",
            "stream_id" to id,
            "sender_id" to sender,
            "kind" to kind,
            "text" to text,
        )

    private val time = TestCoroutineScheduler()

    private fun collection(idleMs: Long) =
        MessageCollection(StandardTestDispatcher(time)).apply { streamIdleTimeoutMs = idleMs }

    private fun advance(ms: Long) {
        time.advanceTimeBy(ms)
        time.runCurrent()
    }

    @Test
    fun missingTerminalExpiresLocallyAndValidUpdatesResetIdleDeadline() {
        val collection = collection(250)
        try {
            collection.apply(update())
            advance(150)
            collection.apply(update(kind = "reasoning", text = "still thinking"))
            advance(150)
            assertEquals("working", collection.messages.value.single().content)
            assertEquals(
                "still thinking",
                collection.messages.value.single().metadata.objectValue("stream").str("reasoning"),
            )
            advance(100)
            assertTrue(collection.messages.value.isEmpty())
        } finally {
            collection.close()
        }
    }

    @Test
    fun invalidUpdatesAndWrongSenderDoNotExtendReceiverLifetime() {
        for (invalid in
            listOf(
                update(sender = "other"),
                update(kind = "unknown"),
                update(kind = "activity", text = "[{\"label\":\"bad\",\"status\":\"invalid\"}]"),
            )) {
            val collection = collection(200)
            try {
                collection.apply(update())
                advance(120)
                collection.apply(invalid)
                advance(120)
                assertTrue(collection.messages.value.isEmpty())
            } finally {
                collection.close()
            }
        }
    }

    @Test
    fun terminalFinalMessageAndDisconnectCleanupPreservePersistedRows() {
        val collection = collection(80)
        try {
            collection.apply(update("final", kind = "reasoning", text = "thinking"))
            assertTrue(collection.messages.value.single().isStream)
            collection.upsert(
                Message(
                    id = 10,
                    channelId = "channel",
                    senderId = "agent",
                    clientMsgId = "final",
                    content = "complete",
                ),
                true,
            )
            collection.apply(update("ended"))
            collection.apply(
                obj("type" to "stream.ended", "stream_id" to "ended", "sender_id" to "other")
            )
            assertTrue(collection.messages.value.any { it.clientMsgId == "ended" })
            collection.apply(
                obj("type" to "stream.ended", "stream_id" to "ended", "sender_id" to "agent")
            )
            collection.apply(update("ack"))
            // An acknowledgement confirms this client's own sends, never a Stream placeholder.
            collection.ack("ack", 11, "now")
            collection.apply(update("disconnect"))
            collection.clearStreams()
            advance(160)
            assertEquals(listOf(10L), collection.messages.value.map { it.id })
            assertEquals("complete", collection.messages.value.first().content)
            assertFalse(collection.messages.value.any { it.isStream })
        } finally {
            collection.close()
        }
    }

    @Test
    fun closeClearsOnlyEphemeralRowsAndStopsFutureTimerWork() {
        val collection = collection(50)
        collection.upsert(
            Message(id = 1, channelId = "channel", senderId = "agent", content = "saved")
        )
        collection.apply(update())
        collection.close()
        advance(100)
        assertEquals(listOf(1L), collection.messages.value.map { it.id })
    }

    @Test
    fun activityItemsWithoutAnIdAreRejectedLikeTheSenderRejectsThem() {
        val collection = MessageCollection()
        try {
            val withoutId = """[{"label":"Search","status":"running"}]"""
            collection.apply(update(kind = "activity", text = withoutId))
            assertTrue(collection.messages.value.isEmpty())
            collection.apply(
                update(
                    kind = "activity",
                    text = """[{"id":"1","label":"Search","status":"done"}]""",
                )
            )
            assertEquals(1, collection.messages.value.size)
            val client = KithwireChatClient("http://127.0.0.1") { "token" }
            try {
                assertThrows(KithwireException::class.java) {
                    client.streamMessage(
                        "channel",
                        "cccccccc-0000-4000-8000-000000000003",
                        StreamKind.activity,
                        withoutId,
                    )
                }
            } finally {
                client.close()
            }
        } finally {
            collection.close()
        }
    }
}
