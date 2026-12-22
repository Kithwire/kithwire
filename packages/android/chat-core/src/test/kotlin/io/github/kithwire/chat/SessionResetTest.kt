package io.github.kithwire.chat

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionResetTest {
    private val channel = "11111111-1111-4111-8111-111111111111"
    private val now = 1_791_158_400_000L

    private fun client(storage: CacheStorage, token: suspend () -> String = { "token" }) =
        KithwireChatClient("http://127.0.0.1", storage = storage, tokenProvider = token).also {
            it.now = { now }
            it.transport.newBackoff = { unjitteredBackoff(60000) }
        }

    private fun sends(sockets: List<ScriptedSocket>) =
        sockets
            .flatMap { it.sent }
            .filter { it.str("type") == "message.send" }
            .map { it.str("content") }

    /**
     * The sends once a connection's replay is done: the replay goes out right after its
     * sync.request, and disconnect() runs on the client's thread after it.
     */
    private suspend fun replayed(
        client: KithwireChatClient,
        sockets: List<ScriptedSocket>,
    ): List<String> {
        awaitCondition { sockets.last().sent.any { it.str("type") == "sync.request" } }
        client.disconnect()
        return sends(sockets)
    }

    private fun queued(content: String) =
        obj(
            "type" to "message.send",
            "ref" to "22222222-2222-4222-8222-222222222222",
            "channel_id" to channel,
            "msg_type" to "text",
            "content" to content,
            "metadata" to obj(),
            "client_msg_id" to "33333333-3333-4333-8333-333333333333",
        )

    private fun scopeOf(userId: String) = storageScope("http://127.0.0.1", null, userId)

    /**
     * A storage an earlier run of [owner] left: its session record, written at [savedAt], and the
     * sends it queued then and never saw answered.
     */
    private fun stored(owner: String, savedAt: Long, vararg frames: JsonElement) =
        MemoryStorage().also { storage ->
            SessionRecord.write(storage, scopeOf(owner), savedAt)
            OfflineQueue(storage, now = { savedAt }).apply {
                open(scopeOf(owner))
                frames.forEach { enqueue(it as kotlinx.serialization.json.JsonObject) }
            }
        }

    /** The sends stored for [userId], as the next client of that identity would take them in. */
    private fun storedSends(storage: CacheStorage, userId: String = "alice") =
        OfflineQueue(storage, now = { now }).apply { open(scopeOf(userId)) }.frames()

    @Test
    fun anExplicitDisconnectRejectsPendingSendsAndGivesUpOnlyItsOwn() = runBlocking {
        val storage = stored("alice", now, queued("earlier run"))
        val client = client(storage)
        try {
            val sockets = ScriptedSocket.install(client)
            client.connect("alice")
            // connected is published before the persisted queue's replay coroutine runs.
            awaitCondition { sends(sockets).isNotEmpty() }
            sockets.last().fail()
            awaitCondition { client.connectionState.value == ConnectionState.reconnecting }
            val pending = client.sendMessage(channel, "draft")
            awaitCondition { storedSends(storage).size == 2 }
            client.disconnect()
            assertEquals(
                "Disconnected",
                (runCatching { pending.result.await() }.exceptionOrNull() as KithwireException)
                    .message,
            )
            // The earlier run's send was never answered: it waits for the identity's next sign-in.
            assertEquals(listOf("earlier run"), storedSends(storage).map { it.str("content") })
            client.connect("alice")
            assertEquals(listOf("earlier run"), sends(sockets.take(1)))
            val after = sockets.size - 1
            assertEquals(listOf("earlier run"), replayed(client, sockets.drop(after)))
        } finally {
            client.close()
        }
    }

    @Test
    fun aCollectionLoadedBeforeTheFirstConnectDropsAnotherIdentitysCache() = runBlocking {
        val storage = stored("alice", now)
        MessageCache(storage)
            .save(channel, listOf(Message.fromWire(wireMessage(channel, 41, "alice's history"))))
        val client = client(storage)
        try {
            ScriptedSocket.install(client)
            assertEquals(listOf(41L), client.messages(channel).value.map { it.id })
            client.connect("bob")
            assertEquals(emptyList<Long>(), client.messages(channel).value.map { it.id })
        } finally {
            client.close()
        }
    }

    @Test
    fun historyCachedBeforeAnyHandshakeRecordedItsOwnerIsNotTheNextIdentitys() = runBlocking {
        // An earlier run cached alice's history and ended before its first handshake wrote the
        // session record: nothing names the rows' owner.
        val storage = MemoryStorage()
        MessageCache(storage)
            .save(channel, listOf(Message.fromWire(wireMessage(channel, 41, "alice's history"))))
        val client = client(storage)
        try {
            ScriptedSocket.install(client)
            val draft = client.sendMessage(channel, "bob's draft")
            client.connect("bob")
            assertEquals(listOf("bob's draft"), client.messages(channel).value.map { it.content })
            assertEquals(null, MessageCache(storage).load(channel).firstOrNull { it.id == 41L })
            draft.result.cancel()
        } finally {
            client.close()
        }
    }

    @Test
    fun aRunEndedBeforeItsFirstHandshakeStillNamesTheOwnerOfWhatItCached() = runBlocking {
        val storage = MemoryStorage()
        val first = client(storage)
        try {
            ScriptedSocket.install(first, establish = false)
            runCatching { kotlinx.coroutines.withTimeout(200) { first.connect("alice") } }
            MessageCache(storage)
                .save(
                    channel,
                    listOf(Message.fromWire(wireMessage(channel, 41, "alice's history"))),
                )
        } finally {
            first.close()
        }
        val next = client(storage)
        try {
            ScriptedSocket.install(next)
            next.connect("bob")
            assertEquals(emptyList<Long>(), next.messages(channel).value.map { it.id })
        } finally {
            next.close()
        }
    }

    @Test
    fun aDraftKeepsOnlyItsOwnChannelsRowWhenAnotherChannelCachedTheSameClientMsgId() = runBlocking {
        val other = "44444444-4444-4444-8444-444444444444"
        val shared = "aaaaaaaa-0000-4000-8000-00000000000a"
        val storage = stored("alice", now)
        MessageCache(storage)
            .save(
                other,
                listOf(
                    Message(
                        channelId = other,
                        senderId = "alice",
                        content = "alice's pending",
                        clientMsgId = shared,
                        sendingStatus = SendingStatus.pending,
                    )
                ),
            )
        val client = client(storage)
        try {
            ScriptedSocket.install(client)
            assertEquals(listOf("alice's pending"), client.messages(other).value.map { it.content })
            client.sendMessage(channel, "bob's draft", clientMsgId = shared)
            client.connect("bob")
            assertEquals(emptyList<String>(), client.messages(other).value.map { it.content })
            assertEquals(listOf("bob's draft"), client.messages(channel).value.map { it.content })
        } finally {
            client.close()
        }
    }

    @Test
    fun aFileChosenAsAnIdentityThatHasEndedIsNotUploadedAsTheNext() = runBlocking {
        val client = client(MemoryStorage())
        try {
            ScriptedSocket.install(client)
            client.connect("alice")
            val chosenAs = client.identityEpoch
            client.connect("bob")
            val failure =
                runCatching {
                        client.upload(
                            channel,
                            "a.pdf",
                            "application/pdf",
                            byteArrayOf(1),
                            epoch = chosenAs,
                        )
                    }
                    .exceptionOrNull()
            assertTrue(failure is RequestSupersededException)
        } finally {
            client.close()
        }
    }

    @Test
    fun aCustomTypeIsCountedInCodePointsByNewAndRestoredSendsAlike() = runBlocking {
        val name = "\uD83D\uDE80".repeat(33)
        val frame =
            kotlinx.serialization.json.JsonObject(
                queued("restored") + obj("msg_type" to "custom", "custom_type" to name)
            )
        val storage = stored("alice", now, frame)
        assertEquals(listOf(frame), storedSends(storage))
        val client = client(storage)
        try {
            val sockets = ScriptedSocket.install(client)
            client.connect("alice")
            awaitCondition { sends(sockets).isNotEmpty() }
            client.sendMessage(channel, "new", type = "custom", customType = name)
            awaitCondition { sends(sockets).size == 2 }
            assertEquals(listOf("restored", "new"), sends(sockets))
        } finally {
            client.close()
        }
    }

    @Test
    fun aDroppedCacheTakesAnotherIdentitysPendingSendsButKeepsThisClientsDraft() = runBlocking {
        val storage = stored("alice", now)
        MessageCache(storage)
            .save(
                channel,
                listOf(
                    Message(
                        channelId = channel,
                        senderId = "alice",
                        content = "alice's pending",
                        clientMsgId = "aaaaaaaa-0000-4000-8000-00000000000a",
                        sendingStatus = SendingStatus.pending,
                    )
                ),
            )
        val client = client(storage)
        try {
            ScriptedSocket.install(client)
            assertEquals(
                listOf("alice's pending"),
                client.messages(channel).value.map { it.content },
            )
            client.sendMessage(channel, "bob's draft")
            client.connect("bob")
            assertEquals(listOf("bob's draft"), client.messages(channel).value.map { it.content })
        } finally {
            client.close()
        }
    }

    @Test
    fun aDisconnectBeforeConnectingKeepsWhatAnEarlierRunQueued() = runBlocking {
        val storage = stored("alice", now, queued("earlier run"))
        val client = client(storage)
        try {
            val sockets = ScriptedSocket.install(client)
            client.disconnect()
            client.connect("alice")
            assertEquals(listOf("earlier run"), replayed(client, sockets))
        } finally {
            client.close()
        }
    }

    @Test
    fun theNextUserSendsNothingOfThePreviousUsers() = runBlocking {
        val storage = MemoryStorage()
        val client = client(storage)
        try {
            val sockets = ScriptedSocket.install(client)
            client.connect("alice")
            sockets.last().receive(wireMessage(channel, 41))
            awaitCondition { client.messages(channel).value.isNotEmpty() }
            storage.setItem("kithwire_messages_alice", "cached for alice")
            sockets.last().fail()
            awaitCondition { client.connectionState.value == ConnectionState.reconnecting }
            val note = client.sendMessage(channel, "alice's note")
            val firstBobSocket = sockets.size
            client.connect("bob")
            assertEquals(
                "Disconnected",
                (runCatching { note.result.await() }.exceptionOrNull() as KithwireException).message,
            )
            val bobs = sockets.drop(firstBobSocket)
            assertEquals(emptyList<String>(), replayed(client, bobs))
            assertTrue(
                bobs
                    .flatMap { it.sent }
                    .filter { it.str("type") == "sync.request" }
                    .all { it.array("channels").isEmpty() }
            )
            assertFalse(storage.values.containsKey("kithwire_messages_alice"))
            assertTrue(client.messages(channel).value.isEmpty())
        } finally {
            client.close()
        }
    }

    /** Storage whose next read of [key], once armed, waits until the test lets it through. */
    private class PausedRead(private val storage: CacheStorage, private val key: String) :
        CacheStorage by storage {
        private val armed = java.util.concurrent.atomic.AtomicBoolean()
        private val entered = java.util.concurrent.CountDownLatch(1)
        private val released = java.util.concurrent.CountDownLatch(1)

        fun arm() = armed.set(true)

        fun awaitEntered() = assertTrue(entered.await(5, java.util.concurrent.TimeUnit.SECONDS))

        fun release() = released.countDown()

        override fun getItem(key: String): String? {
            if (key == this.key && armed.compareAndSet(true, false)) {
                entered.countDown()
                released.await(5, java.util.concurrent.TimeUnit.SECONDS)
            }
            return storage.getItem(key)
        }
    }

    /**
     * close() does not wait for a frame that is in its handler. What that handler still does after
     * close() has returned must not reach storage: the app's next client owns it by then.
     */
    @Test
    fun anAcknowledgementStillInItsHandlerAfterCloseLeavesTheNextClientsQueueAlone() = runBlocking {
        val storage = stored("alice", now, queued("earlier run"))
        val paused = PausedRead(storage, "kithwire_messages_$channel")
        val closed = client(paused)
        var next: KithwireChatClient? = null
        try {
            val sockets = ScriptedSocket.install(closed)
            val handled = java.util.concurrent.CountDownLatch(1)
            val receive = closed.transport.onServerFrame
            closed.transport.onServerFrame = { frame ->
                try {
                    receive(frame)
                } finally {
                    if (frame.type == ServerFrameType.MessageAck) handled.countDown()
                }
            }
            closed.connect("alice")
            awaitCondition { sends(sockets) == listOf("earlier run") }
            // The acknowledgement of the earlier run's send first reads the channel's cache, and
            // is held there: after the handler's own closed check, before it updates the queue.
            paused.arm()
            sockets
                .last()
                .receive(
                    obj(
                        "type" to "message.ack",
                        "ref" to queued("earlier run").str("ref"),
                        "channel_id" to channel,
                        "client_msg_id" to queued("earlier run").str("client_msg_id"),
                        "id" to 41,
                        "created_at" to "2026-10-05T00:00:00Z",
                    )
                )
            paused.awaitEntered()
            closed.close()
            next = client(storage).also { ScriptedSocket.install(it) }
            next.connect("alice")
            val send = next.sendMessage(channel, "next client's send")
            val queuedNext = { storedSends(storage).map { it.str("client_msg_id") } }
            awaitCondition { send.localMessage.clientMsgId in queuedNext() }
            paused.release()
            assertTrue(handled.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertTrue(send.localMessage.clientMsgId in queuedNext())
        } finally {
            paused.release()
            closed.close()
            next?.close()
        }
    }

    @Test
    fun aQueuePersistedUnderAnotherUserIsNeverSentByThem() = runBlocking {
        val storage = stored("alice", now, queued("alice's offline note"))
        val client = client(storage)
        try {
            val sockets = ScriptedSocket.install(client)
            client.connect("bob")
            assertEquals(emptyList<String>(), replayed(client, sockets))
            assertEquals(emptyList<JsonElement>(), storedSends(storage, "bob"))
            // It stays Alice's, for her next sign-in.
            assertEquals(
                listOf("alice's offline note"),
                storedSends(storage).map { it.str("content") },
            )
        } finally {
            client.close()
        }
    }

    @Test
    fun aSendQueuedLongerThanTheStaleThresholdExpires() = runBlocking {
        val storage = stored("alice", now - 25 * 3_600_000L, queued("yesterday's note"))
        val client = client(storage)
        try {
            val sockets = ScriptedSocket.install(client)
            client.connect("alice")
            assertEquals(emptyList<String>(), replayed(client, sockets))
            assertEquals(emptyList<JsonElement>(), storedSends(storage))
        } finally {
            client.close()
        }
    }

    @Test
    fun aQueuePersistedInTheSameUsersRecentSessionIsSent() = runBlocking {
        val client = client(stored("alice", now, queued("offline note")))
        try {
            val sockets = ScriptedSocket.install(client)
            client.connect("alice")
            awaitCondition { sends(sockets).isNotEmpty() }
            assertEquals(listOf("offline note"), sends(sockets))
        } finally {
            client.close()
        }
    }

    @Test
    fun sendsMadeBeforeTheFirstConnectBelongToTheFirstUser() = runBlocking {
        val storage = MemoryStorage()
        val client = client(storage)
        try {
            val sockets = ScriptedSocket.install(client)
            client.sendMessage(channel, "before connect")
            // Held in memory until connect() names the identity, then stored under it.
            client.connect("alice")
            awaitCondition { sends(sockets).isNotEmpty() }
            assertEquals(listOf("before connect"), sends(sockets))
            assertEquals("alice", client.messages(channel).value.single().senderId)
        } finally {
            client.close()
        }
    }

    @Test
    fun theNextUsersSendsNeverLeaveOnThePreviousUsersSocket() = runBlocking {
        val calls = java.util.concurrent.atomic.AtomicInteger()
        val release = CompletableDeferred<Unit>()
        val storage = MemoryStorage()
        val client =
            client(storage) {
                if (calls.incrementAndGet() == 2) release.await()
                "token"
            }
        try {
            val sockets = ScriptedSocket.install(client)
            client.connect("bob")
            val switching = async { client.connect("alice") }
            awaitCondition { calls.get() == 2 }
            client.sendMessage(channel, "alice's note")
            awaitCondition { storedSends(storage).any { it.str("content") == "alice's note" } }
            assertEquals(emptyList<String>(), sends(sockets))
            assertTrue(client.connectionState.value != ConnectionState.connected)
            release.complete(Unit)
            switching.await()
            awaitCondition { sends(sockets).isNotEmpty() }
            assertEquals(listOf("alice's note"), sends(sockets.drop(1)))
        } finally {
            release.complete(Unit)
            client.close()
        }
    }

    @Test
    fun reusingAPendingSendsClientMsgIdJoinsThatSend() = runBlocking {
        val client = client(MemoryStorage())
        try {
            val sockets = ScriptedSocket.install(client)
            client.connect("alice")
            // Start after initial replay so this tests joining a send without a replay racing it.
            awaitCondition { sockets.last().sent.any { it.str("type") == "sync.request" } }
            val id = "44444444-4444-4444-8444-444444444444"
            val first = client.sendMessage(channel, "once", clientMsgId = id)
            val again = client.sendMessage(channel, "once", clientMsgId = id)
            assertTrue(first === again)
            awaitCondition { sends(sockets).isNotEmpty() }
            client.disconnect()
            assertEquals(listOf("once"), sends(sockets))
            assertEquals(1, client.messages(channel).value.size)
            assertTrue(runCatching { again.result.await() }.isFailure)
        } finally {
            client.close()
        }
    }

    private class UnremovableStorage : CacheStorage by MemoryStorage() {
        override fun removeItem(key: String) = throw IllegalStateException("Remove failed")
    }

    @Test
    fun aFailingStorageDoesNotStopTheAuthenticationFailureFromReachingAnyone() = runBlocking {
        val client =
            KithwireChatClient(
                "http://127.0.0.1",
                storage =
                    UnremovableStorage().also { it.setItem("kithwire_messages_$channel", "cached") },
            ) {
                throw KithwireException(4001, "Session denied")
            }
        val events = java.util.concurrent.CopyOnWriteArrayList<ChatEvent>()
        val observing =
            launch(start = CoroutineStart.UNDISPATCHED) { client.events.collect(events::add) }
        try {
            client.collection(channel)
            val failure = runCatching { client.getChannel(channel) }.exceptionOrNull()
            assertEquals(4001, (failure as KithwireException).code)
            assertEquals(ConnectionState.unauthorized, client.connectionState.value)
            awaitCondition { events.any { it.type == "auth.error" } }
            assertTrue(
                events.any { it.type == "error" && it.payload.str("message") == "Remove failed" }
            )
        } finally {
            observing.cancelAndJoin()
            client.close()
        }
    }
}
