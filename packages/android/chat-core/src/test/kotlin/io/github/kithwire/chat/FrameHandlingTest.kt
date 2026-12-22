package io.github.kithwire.chat

import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class FrameHandlingTest {
    private val channel = "aaaaaaaa-0000-4000-8000-000000000001"

    private class Connected(
        val gateway: TestGateway,
        val client: KithwireChatClient,
        val errors: List<ChatEvent>,
    )

    /** Connects a client to a fresh gateway and records its error events. */
    private fun connected(
        storage: CacheStorage? = null,
        test: suspend CoroutineScope.(Connected) -> Unit,
    ) = runBlocking {
        TestGateway().use { gateway ->
            val client = KithwireChatClient(gateway.url, storage = storage) { "token" }
            val errors = CopyOnWriteArrayList<ChatEvent>()
            val observing =
                launch(start = CoroutineStart.UNDISPATCHED) {
                    client.events.collect { if (it.type == "error") errors.add(it) }
                }
            try {
                client.connect("fixture-user")
                test(Connected(gateway, client, errors))
            } finally {
                observing.cancelAndJoin()
                client.close()
            }
        }
    }

    @Test
    fun malformedFrameIsReportedAndTheSocketKeepsDelivering() = connected { c ->
        c.client.messages(channel)
        c.gateway.send("{\"type\":\"message.new\",")
        c.gateway.send(wireMessage(channel, 1))
        awaitCondition { c.client.messages(channel).value.isNotEmpty() }
        assertEquals(1, c.gateway.connections.get())
        assertEquals(ConnectionState.connected, c.client.connectionState.value)
        // The error is emitted before message 1 is applied, but the observing coroutine collects
        // it on its own schedule.
        awaitCondition { c.errors.isNotEmpty() }
    }

    private class FailingCacheStorage : CacheStorage by MemoryStorage() {
        override fun setItem(key: String, value: String) =
            throw IllegalStateException("Atomic cache write failed")
    }

    @Test
    fun failingFrameHandlerIsReportedAndTheSocketKeepsDelivering() =
        connected(FailingCacheStorage()) { c ->
            c.client.messages(channel)
            c.gateway.send(wireMessage(channel, 1))
            c.gateway.send(wireMessage(channel, 2))
            awaitCondition { c.client.messages(channel).value.size == 2 }
            assertEquals(1, c.gateway.connections.get())
            assertEquals(ConnectionState.connected, c.client.connectionState.value)
            awaitCondition {
                c.errors.any { it.payload.str("message") == "Atomic cache write failed" }
            }
        }

    @Test
    fun unknownFrameTypesAreReportedAndChangeNothing() {
        val storage = MemoryStorage()
        val other = "bbbbbbbb-0000-4000-8000-000000000002"
        connected(storage) { c ->
            val events = CopyOnWriteArrayList<ChatEvent>()
            val observing =
                launch(start = CoroutineStart.UNDISPATCHED) { c.client.events.collect(events::add) }
            c.gateway.send(obj("type" to "future.frame", "channel_id" to other))
            c.gateway.send(wireMessage(channel, 1))
            awaitCondition { events.any { it.type == "message.new" } }
            observing.cancelAndJoin()
            // Refused like the TS decoder (unknown_type): reported, never applied.
            assertEquals(listOf("error", "message.new"), events.map { it.type })
            awaitCondition { c.errors.isNotEmpty() }
            assertEquals(1, c.errors.size)
            assertTrue(storage.values.keys.none { it.endsWith(other) })
        }
    }

    @Test
    fun framesMissingTheFieldsTheyActOnAreDroppedAndReported() = connected { c ->
        val pending = c.client.sendMessage(channel, "pending")
        val ref = c.gateway.nextFrame("message.send").str("ref")
        val streamId = "cccccccc-0000-4000-8000-000000000003"
        c.gateway.send(
            obj(
                "type" to "stream.updated",
                "channel_id" to channel,
                "stream_id" to streamId,
                "sender_id" to "agent",
                "kind" to "text",
                "text" to "thinking",
            )
        )
        awaitCondition { c.client.messages(channel).value.size == 2 }
        val before = c.client.messages(channel).value
        for (frame in
            listOf(
                obj("type" to "message.deleted", "channel_id" to channel),
                obj("type" to "message.updated", "channel_id" to channel, "content" to "forged"),
                obj("type" to "message.ack", "ref" to ref, "channel_id" to channel),
                obj("type" to "message.deleted", "channel_id" to channel, "id" to "x"),
                obj("type" to "card.actioned", "channel_id" to channel, "user_id" to "bob"),
            )) c.gateway.send(frame)
        c.gateway.send(wireMessage(channel, 1))
        awaitCondition { c.client.messages(channel).value.any { it.id == 1L } }
        assertEquals(before, c.client.messages(channel).value.filter { it.id != 1L })
        // The five errors are emitted before message 1 is applied, but the
        // observing coroutine collects them on its own schedule.
        awaitCondition { c.errors.size >= 5 }
        assertEquals(5, c.errors.size)
        assertEquals(false, pending.result.isCompleted)
    }

    @Test
    fun aSlowCollectorReceivesEveryEventInOrder() = connected { c ->
        val release = CompletableDeferred<Unit>()
        val typing = CopyOnWriteArrayList<String>()
        val observing =
            launch(start = CoroutineStart.UNDISPATCHED) {
                c.client.events.collect {
                    release.await()
                    if (it.type == "typing.update") typing.add(it.payload.str("user_id"))
                }
            }
        val users = List(400) { "user-$it" }
        users.forEach {
            c.gateway.send(
                obj(
                    "type" to "typing.update",
                    "channel_id" to channel,
                    "user_id" to it,
                    "is_typing" to true,
                )
            )
        }
        c.gateway.send(wireMessage(channel, 1))
        awaitCondition { c.client.messages(channel).value.isNotEmpty() }
        release.complete(Unit)
        awaitCondition { typing.size >= users.size }
        observing.cancelAndJoin()
        assertEquals(users, typing.toList())
    }

    @Test
    fun aFrameTheSocketRefusesFailsItsRequestOrIsReported() = runBlocking {
        val client =
            KithwireChatClient("http://127.0.0.1", ChatClientOptions(sendTimeoutMs = 60000)) {
                "token"
            }
        val errors = CopyOnWriteArrayList<ChatEvent>()
        val observing =
            launch(start = CoroutineStart.UNDISPATCHED) {
                client.events.collect { if (it.type == "error") errors.add(it) }
            }
        try {
            ScriptedSocket.install(client, accepts = { false })
            client.connect("alice")
            val delete = runCatching { withTimeout(2000) { client.deleteMessage(channel, 1) } }
            assertEquals("Not connected", (delete.exceptionOrNull() as KithwireException).message)
            val pending = client.sendMessage(channel, "queued")
            awaitCondition { errors.isNotEmpty() }
            assertEquals(false, pending.result.isCompleted)
        } finally {
            observing.cancelAndJoin()
            client.close()
        }
    }

    @Test
    fun aCallerTimeoutAbandonsAnAcknowledgedRequestAtOnce() = runBlocking {
        val client =
            KithwireChatClient("http://127.0.0.1", ChatClientOptions(sendTimeoutMs = 5000)) {
                "token"
            }
        try {
            ScriptedSocket.install(client)
            client.connect("alice")
            val started = System.nanoTime()
            val delete = runCatching { withTimeout(100) { client.deleteMessage(channel, 1) } }
            val elapsedMs = (System.nanoTime() - started) / 1_000_000
            assertTrue(delete.exceptionOrNull() is TimeoutCancellationException)
            assertTrue("Waited $elapsedMs ms", elapsedMs < 2000)
        } finally {
            client.close()
        }
    }

    @Test
    fun aDuplicateAnswerWithoutTheStoredMessageFailsTheSendWithItsCode() = runBlocking {
        val client = KithwireChatClient("http://127.0.0.1") { "token" }
        try {
            val sockets = ScriptedSocket.install(client)
            client.connect("alice")
            val send = client.sendMessage(channel, "replayed")
            awaitCondition { sockets.last().sent.any { it.str("type") == "message.send" } }
            val ref = sockets.last().sent.first { it.str("type") == "message.send" }.str("ref")
            sockets
                .last()
                .receive(
                    obj("type" to "error", "ref" to ref, "code" to 4090, "message" to "Duplicate")
                )
            val failure = runCatching { send.result.await() }.exceptionOrNull()
            assertEquals(4090, (failure as KithwireException).code)
            awaitCondition {
                client.messages(channel).value.single().sendingStatus == SendingStatus.failed
            }
        } finally {
            client.close()
        }
    }
}
