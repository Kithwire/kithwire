package io.github.kithwire.chat

import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class IdentityTest {
    private val channel = "11111111-1111-4111-8111-111111111111"

    private fun client(
        baseUrl: String = "http://127.0.0.1",
        storage: CacheStorage = MemoryStorage(),
        applicationId: String? = null,
        token: suspend () -> String = { "token" },
    ) =
        KithwireChatClient(
                baseUrl,
                options = ChatClientOptions(applicationId = applicationId),
                storage = storage,
                tokenProvider = token,
            )
            .also { it.transport.newBackoff = { unjitteredBackoff(60000) } }

    /** The `identity.reset` reasons [client] reports from now on. */
    private fun CoroutineScope.resets(client: KithwireChatClient) =
        CopyOnWriteArrayList<String>().also { reasons ->
            launch(Dispatchers.Unconfined, start = CoroutineStart.UNDISPATCHED) {
                client.events.collect {
                    if (it.type == "identity.reset") reasons += it.payload.jsonPrimitive.content
                }
            }
        }

    private fun storedContents(storage: MemoryStorage) =
        storage.values.filterKeys(::isQueueEntryKey).values.map {
            checkNotNull(QueuedSend.parse(it)).frame.str("content")
        }

    @Test
    fun connectingAsAnotherUserResetsTheIdentityOnce() = runBlocking {
        val client = client()
        val job = coroutineContext
        try {
            ScriptedSocket.install(client)
            val resets = resets(client)
            client.connect("alice")
            client.connect("alice")
            assertEquals(emptyList<String>(), resets)
            assertEquals(0L, client.identityEpoch)
            client.connect("bob")
            awaitCondition { resets.isNotEmpty() }
            assertEquals(listOf("switched"), resets)
            assertEquals(1L, client.identityEpoch)
            assertEquals("bob", client.currentUserId)
        } finally {
            client.close()
            job.cancelChildren()
        }
    }

    @Test
    fun aSendMadeWhileConnectedIsReplayedOnlyByTheSameIdentity() = runBlocking {
        val storage = MemoryStorage()
        val first = client(storage = storage, applicationId = "alpha")
        try {
            ScriptedSocket.install(first)
            first.connect("alice")
            first.sendMessage(channel, "unanswered")
            awaitCondition { storedContents(storage) == listOf("unanswered") }
        } finally {
            first.close()
        }
        val otherApplication = client(storage = storage, applicationId = "beta")
        try {
            val sockets = ScriptedSocket.install(otherApplication)
            otherApplication.connect("alice")
            awaitCondition { sockets.last().sent.any { it.str("type") == "sync.request" } }
            assertTrue(sockets.flatMap { it.sent }.none { it.str("type") == "message.send" })
        } finally {
            otherApplication.close()
        }
        val sameIdentity = client(storage = storage, applicationId = "alpha")
        try {
            val sockets = ScriptedSocket.install(sameIdentity)
            sameIdentity.connect("alice")
            awaitCondition { sockets.flatMap { it.sent }.any { it.str("content") == "unanswered" } }
        } finally {
            sameIdentity.close()
        }
    }

    /**
     * Uploads as alice through a gateway whose PUT waits until bob has signed in and then answers
     * [putStatus]: the upload is superseded, and nothing is posted or shown as bob's.
     */
    private fun anUploadOverlappingASwitch(putStatus: Int) = runBlocking {
        val release = CountDownLatch(1)
        lateinit var url: String
        TestGateway { request ->
                when (request.method) {
                    "PUT" -> {
                        release.await(5, TimeUnit.SECONDS)
                        MockResponse().setResponseCode(putStatus)
                    }
                    else ->
                        if (request.path!!.endsWith("/uploads"))
                            MockResponse()
                                .setBody(
                                    obj("upload_url" to "${url}put", "storage_key" to "uploads/k")
                                        .toString()
                                )
                        else MockResponse().setBody(wireMessage(channel, 9).toString())
                }
            }
            .use { gateway ->
                url = gateway.url
                val client = client(baseUrl = gateway.url)
                try {
                    ScriptedSocket.install(client)
                    client.connect("alice")
                    val upload = async {
                        runCatching { client.upload(channel, "a.png", "image/png", byteArrayOf(1)) }
                    }
                    awaitCondition { gateway.requests.any { it.method == "PUT" } }
                    client.connect("bob")
                    release.countDown()
                    val failure = upload.await().exceptionOrNull()
                    assertTrue(
                        "Expected superseded, got $failure",
                        failure is RequestSupersededException,
                    )
                    assertTrue(gateway.requests.none { it.path!!.endsWith("/messages") })
                    assertTrue(client.messages(channel).value.none { it.id == 9L })
                } finally {
                    client.close()
                }
            }
    }

    @Test fun anUploadWhosePutSucceedsAfterASwitchIsNotPosted() = anUploadOverlappingASwitch(200)

    @Test
    fun anUploadWhosePutFailsAfterASwitchIsSupersededNotFailed() = anUploadOverlappingASwitch(500)

    @Test
    fun aSendMadeAsAliceWhileBobSignsInIsNeverQueuedForBob() = runBlocking {
        val hold = java.util.concurrent.atomic.AtomicBoolean(false)
        val held = CountDownLatch(1)
        val release = CountDownLatch(1)
        // Holds the switch to bob part-way, while it clears alice's storage.
        val storage =
            object : CacheStorage by MemoryStorage() {
                val inner = MemoryStorage()

                override fun getItem(key: String) = inner.getItem(key)

                override fun setItem(key: String, value: String) = inner.setItem(key, value)

                override fun removeItem(key: String) = inner.removeItem(key)

                override fun getAllKeys(): List<String> {
                    if (hold.compareAndSet(true, false)) {
                        held.countDown()
                        release.await(5, TimeUnit.SECONDS)
                    }
                    return inner.getAllKeys()
                }
            }
        val client = client(storage = storage)
        try {
            val sockets = ScriptedSocket.install(client)
            client.connect("alice")
            hold.set(true)
            val switching = async(kotlinx.coroutines.Dispatchers.IO) { client.connect("bob") }
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                held.await(5, TimeUnit.SECONDS)
            }
            // Made as alice, it reaches the client while the switch to bob holds it.
            var made: PendingMessage? = null
            val sender = Thread { made = client.sendMessage(channel, "alice's") }
            sender.start()
            awaitCondition { sender.state == Thread.State.BLOCKED || !sender.isAlive }
            release.countDown()
            switching.await()
            sender.join(5000)
            val send = checkNotNull(made)
            assertEquals("alice", send.localMessage.senderId)
            val failure = runCatching { send.result.await() }.exceptionOrNull()
            assertTrue("Expected superseded, got $failure", failure is RequestSupersededException)
            assertTrue(storage.inner.values.keys.none(::isQueueEntryKey))
            assertTrue(sockets.flatMap { it.sent }.none { it.str("content") == "alice's" })
            // Bob's timeline never shows it, not even for a moment.
            assertTrue(client.messages(channel).value.none { it.content == "alice's" })
        } finally {
            client.close()
        }
    }

    @Test
    fun aConnectThatFailsWhileItsSuccessorStartsLeavesTheSuccessorConnected() = runBlocking {
        val hold = java.util.concurrent.atomic.AtomicBoolean(false)
        val held = CountDownLatch(1)
        val release = CountDownLatch(1)
        val storage =
            object : CacheStorage by MemoryStorage() {
                val inner = MemoryStorage()

                override fun getItem(key: String) = inner.getItem(key)

                override fun setItem(key: String, value: String) = inner.setItem(key, value)

                override fun removeItem(key: String) = inner.removeItem(key)

                override fun getAllKeys(): List<String> {
                    if (hold.compareAndSet(true, false)) {
                        held.countDown()
                        release.await(5, TimeUnit.SECONDS)
                    }
                    return inner.getAllKeys()
                }
            }
        val timeoutMs = 100L
        val client =
            KithwireChatClient(
                    "http://127.0.0.1",
                    options = ChatClientOptions(connectTimeoutMs = timeoutMs),
                    storage = storage,
                ) {
                    "token"
                }
                .also { it.transport.newBackoff = { unjitteredBackoff(60000) } }
        try {
            // Alice's socket opens but never says it is established; bob's does.
            var opened = 0
            client.transport.openSocket = { _, listener ->
                ScriptedSocket(listener).also { if (opened++ > 0) it.receive(established()) }
            }
            val alice = async { runCatching { client.connect("alice") } }
            awaitCondition { opened == 1 }
            hold.set(true)
            val bob = async(kotlinx.coroutines.Dispatchers.IO) { client.connect("bob") }
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                held.await(5, TimeUnit.SECONDS)
                // Alice's connect times out while bob's is held part-way through starting.
                Thread.sleep(timeoutMs * 5)
            }
            release.countDown()
            assertTrue(alice.await().exceptionOrNull() is RequestSupersededException)
            bob.await()
            awaitCondition { client.connectionState.value == ConnectionState.connected }
            assertTrue(client.transport.isRunning)
        } finally {
            client.close()
        }
    }

    @Test
    fun aHistoryPageRequestedBeforeAReconnectIsSuperseded() = runBlocking {
        val release = CountDownLatch(1)
        TestGateway {
                release.await(5, TimeUnit.SECONDS)
                MockResponse()
                    .setBody(
                        obj("messages" to listOf(wireMessage(channel, 5)), "has_more" to false)
                            .toString()
                    )
            }
            .use { gateway ->
                val client = client(baseUrl = gateway.url)
                try {
                    ScriptedSocket.install(client)
                    client.connect("alice")
                    val page = async { runCatching { client.getMessages(channel) } }
                    awaitCondition { gateway.requests.size == 1 }
                    // The same identity connects again: what was asked for before it is stale.
                    client.connect("alice")
                    release.countDown()
                    val failure = page.await().exceptionOrNull()
                    assertTrue(
                        "Expected superseded, got $failure",
                        failure is RequestSupersededException,
                    )
                    assertTrue(client.messages(channel).value.none { it.id == 5L })
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun historyReadBeforeConnectingIsNeverCachedUnderAnotherIdentitysRecord() = runBlocking {
        TestGateway {
                MockResponse()
                    .setBody(
                        obj(
                                "messages" to listOf(wireMessage(channel, 41, "alice's history")),
                                "has_more" to false,
                            )
                            .toString()
                    )
            }
            .use { gateway ->
                val storage = MemoryStorage()
                // Run 1 connects as bob: the session record names bob.
                val first = client(baseUrl = gateway.url, storage = storage)
                try {
                    ScriptedSocket.install(first)
                    first.connect("bob")
                } finally {
                    first.close()
                }
                // Run 2 holds alice's token and reads history before it connects, then ends.
                val second = client(baseUrl = gateway.url, storage = storage)
                try {
                    second.getMessages(channel)
                } finally {
                    second.close()
                }
                // Run 3 is bob again: his record is reusable, and alice's rows must not be his.
                val third = client(baseUrl = gateway.url, storage = storage)
                try {
                    ScriptedSocket.install(third)
                    third.connect("bob")
                    assertTrue(third.messages(channel).value.none { it.id == 41L })
                    assertTrue(MessageCache(storage).load(channel).none { it.id == 41L })
                } finally {
                    third.close()
                }
            }
    }

    @Test
    fun userIdsThatAreCanonicallyEquivalentAreStillTwoIdentities() = runBlocking {
        val client = client()
        val job = coroutineContext
        try {
            val sockets = ScriptedSocket.install(client)
            val resets = resets(client)
            client.connect("josé")
            client.connect("josé")
            awaitCondition { resets.isNotEmpty() }
            assertEquals(listOf("switched"), resets)
            assertEquals("josé", client.currentUserId)
            assertEquals(2, sockets.size)
        } finally {
            client.close()
            job.cancelChildren()
        }
    }

    @Test
    fun aRestResponseThatArrivesAfterASwitchIsSuperseded() = runBlocking {
        val release = CountDownLatch(1)
        TestGateway {
                release.await(5, TimeUnit.SECONDS)
                MockResponse().setBody("{}")
            }
            .use { gateway ->
                val client = client(baseUrl = gateway.url)
                try {
                    ScriptedSocket.install(client)
                    client.connect("alice")
                    val late = async { runCatching { client.getChannel(channel) } }
                    awaitCondition { gateway.requests.size == 1 }
                    client.connect("bob")
                    release.countDown()
                    val failure = late.await().exceptionOrNull()
                    assertTrue(
                        "Expected superseded, got $failure",
                        failure is RequestSupersededException,
                    )
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun aRefusedSessionSendsNoRequestUntilSomeoneSignsIn() = runBlocking {
        TestGateway { MockResponse().setResponseCode(401) }
            .use { gateway ->
                val client = client(baseUrl = gateway.url)
                val job = coroutineContext
                try {
                    val resets = resets(client)
                    val refusal = runCatching { client.getChannel(channel) }.exceptionOrNull()
                    assertEquals(4001, (refusal as KithwireException).code)
                    val asked = gateway.requests.size
                    assertEquals(ConnectionState.unauthorized, client.connectionState.value)
                    val again = runCatching { client.getChannel(channel) }.exceptionOrNull()
                    assertEquals(4001, (again as KithwireException).code)
                    assertEquals(asked, gateway.requests.size)
                    assertEquals(listOf("unauthorized"), resets)
                    assertEquals(1L, client.identityEpoch)
                    ScriptedSocket.install(client)
                    client.connect("alice")
                    awaitCondition { resets.size == 2 }
                    assertEquals(listOf("unauthorized", "signed_in"), resets)
                    assertEquals(2L, client.identityEpoch)
                    assertEquals(ConnectionState.connected, client.connectionState.value)
                } finally {
                    client.close()
                    job.cancelChildren()
                }
            }
    }

    @Test
    fun aSendMadeWhileTheSessionIsRefusedIsNotShownAfterTheNextSignIn() = runBlocking {
        TestGateway { MockResponse().setResponseCode(401) }
            .use { gateway ->
                val client = client(baseUrl = gateway.url)
                try {
                    runCatching { client.getChannel(channel) }
                    assertEquals(ConnectionState.unauthorized, client.connectionState.value)
                    val send = client.sendMessage(channel, "while refused")
                    val failure = runCatching { send.result.await() }.exceptionOrNull()
                    assertEquals(4001, (failure as KithwireException).code)
                    assertEquals(SendingStatus.failed, send.localMessage.sendingStatus)
                    assertTrue(client.messages(channel).value.isEmpty())
                    ScriptedSocket.install(client)
                    client.connect("alice")
                    assertTrue(
                        client.messages(channel).value.none { it.content == "while refused" }
                    )
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun aSendWhoseMetadataNestsDeeperThanTheGatewayAcceptsIsRefusedAndNeverStored() = runBlocking {
        val storage = MemoryStorage()
        val client = client(storage = storage)
        try {
            val sockets = ScriptedSocket.install(client)
            client.connect("alice")
            var nested = obj()
            repeat(32) { nested = obj("next" to nested) }
            val send = client.sendMessage(channel, "deep", metadata = nested)
            val failure = runCatching { send.result.await() }.exceptionOrNull()
            assertEquals(4000, (failure as KithwireException).code)
            assertTrue(storage.values.keys.none(::isQueueEntryKey))
            assertTrue(sockets.flatMap { it.sent }.none { it.str("content") == "deep" })
        } finally {
            client.close()
        }
    }

    private fun uuid(name: String) = java.util.UUID.nameUUIDFromBytes(name.toByteArray()).toString()

    /** Stores a send an earlier run of alice left unanswered, as that run's queue stored it. */
    private fun restored(storage: MemoryStorage, content: String) =
        OfflineQueue(storage).run {
            open(storageScope("http://127.0.0.1", null, "alice"))
            val frame =
                obj(
                    "type" to "message.send",
                    "ref" to uuid("ref-$content"),
                    "channel_id" to channel,
                    "client_msg_id" to uuid("cmid-$content"),
                    "msg_type" to "text",
                    "content" to content,
                    "metadata" to obj(),
                )
            enqueue(frame)
            frame
        }

    private fun error(ref: String, code: Int) =
        obj("type" to "error", "ref" to ref, "code" to code, "message" to "refused")

    @Test
    fun aRestoredSendRefusedForGoodLeavesTheQueue() = runBlocking {
        val storage = MemoryStorage()
        val frame = restored(storage, "denied")
        val client = client(storage = storage)
        try {
            val sockets = ScriptedSocket.install(client)
            client.connect("alice")
            awaitCondition { sockets.last().sent.any { it.str("content") == "denied" } }
            sockets.last().receive(error(frame.str("ref"), 4003))
            awaitCondition { storedContents(storage).isEmpty() }
        } finally {
            client.close()
        }
    }

    @Test
    fun aRestoredSendRefusedForNowStaysQueued() = runBlocking {
        val storage = MemoryStorage()
        val frame = restored(storage, "later")
        val client = client(storage = storage)
        try {
            val sockets = ScriptedSocket.install(client)
            client.connect("alice")
            awaitCondition { sockets.last().sent.any { it.str("content") == "later" } }
            sockets.last().receive(error(frame.str("ref"), 4029))
            // Frames are handled in order: once the next one is, the refusal was.
            sockets.last().receive(wireMessage(channel, 7))
            awaitCondition { client.messages(channel).value.any { it.id == 7L } }
            assertEquals(listOf("later"), storedContents(storage))
        } finally {
            client.close()
        }
    }
}

private fun kotlin.coroutines.CoroutineContext.cancelChildren() =
    this[kotlinx.coroutines.Job]?.children?.forEach { it.cancel() }
