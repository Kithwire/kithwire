package io.github.kithwire.chat

import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.*
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.*
import okhttp3.mockwebserver.*
import okhttp3.mockwebserver.Dispatcher
import org.junit.Assert.*
import org.junit.Test

class ResyncRecoveryTest {
    private fun message(channel: String, id: Long, content: String, metadata: JsonElement = obj()) =
        obj(
            "type" to "message.new",
            "channel_id" to channel,
            "id" to id,
            "content" to content,
            "sender_id" to "fixture-user",
            "msg_type" to "text",
            "metadata" to metadata,
            "client_msg_id" to UUID.nameUUIDFromBytes("message-$id".toByteArray()).toString(),
            "created_at" to "2026-10-05T00:00:00Z",
        )

    /** The row form REST pages and sync.response carry: `type` is the message type. */
    private fun stored(channel: String, id: Long, content: String) =
        JsonObject(message(channel, id, content) + ("type" to JsonPrimitive("text")))

    private fun storage(values: ConcurrentHashMap<String, String>) =
        object : CacheStorage {
            override fun getItem(key: String) = values[key]

            override fun setItem(key: String, value: String) {
                values[key] = value
            }

            override fun removeItem(key: String) {
                values.remove(key)
            }

            override fun getAllKeys() = values.keys.toList()
        }

    private fun upgrade(
        peer: AtomicReference<WebSocket>,
        opened: (WebSocket) -> Unit,
        received: (WebSocket, JsonElement) -> Unit,
    ) =
        MockResponse()
            .withWebSocketUpgrade(
                object : WebSocketListener() {
                    override fun onOpen(ws: WebSocket, response: Response) {
                        peer.set(ws)
                        opened(ws)
                    }

                    override fun onClosing(ws: WebSocket, code: Int, reason: String) {
                        ws.close(code, reason)
                    }

                    override fun onMessage(ws: WebSocket, text: String) {
                        received(ws, kithwireJson.parseToJsonElement(text))
                    }
                }
            )

    @Test
    fun unseenRecoveryFetchesOnlyLatestPageAndKeepsHintPrivate() = runBlocking {
        val target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        val tracked = List(100) { UUID.randomUUID().toString() }
        val server = MockWebServer()
        val peer = AtomicReference<WebSocket>()
        val connections = AtomicInteger()
        val requests = CopyOnWriteArrayList<String>()
        val synced = CompletableDeferred<JsonElement>()
        val values = ConcurrentHashMap<String, String>()
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.requestUrl!!.encodedPath == "/ws") {
                        val index = connections.incrementAndGet()
                        return upgrade(
                            peer,
                            { ws ->
                                ws.send(established().toString())
                                if (index == 1) {
                                    tracked.forEach {
                                        ws.send(message(it, 1, "tracked").toString())
                                    }
                                }
                            },
                            { ws, frame ->
                                val cursor =
                                    frame.array("channels").firstOrNull {
                                        it.str("channel_id") == target
                                    }
                                if (frame.str("type") == "sync.request" && cursor != null) {
                                    synced.complete(frame)
                                    ws.send(
                                        obj(
                                                "type" to "sync.response",
                                                "channel_id" to target,
                                                "messages" to emptyList<JsonElement>(),
                                                "has_more" to false,
                                            )
                                            .toString()
                                    )
                                }
                            },
                        )
                    }
                    requests.add(request.path!!)
                    val page =
                        if (request.requestUrl!!.queryParameter("after") == null)
                            (19901L..20000L).map { message(target, it, "latest-$it") }
                        else emptyList()
                    return MockResponse()
                        .setBody(
                            obj("messages" to page, "has_more" to page.isNotEmpty()).toString()
                        )
                }
            }
        server.start()
        val client =
            KithwireChatClient(server.url("/").toString(), storage = storage(values)) {
                "NON_CREDENTIAL_LOOPBACK_MARKER"
            }
        val events = CopyOnWriteArrayList<ChatEvent>()
        val observing =
            launch(start = CoroutineStart.UNDISPATCHED) { client.events.collect { events.add(it) } }
        try {
            client.connect("fixture-user")
            withTimeout(3000) {
                while (tracked.any { client.messages(it).value.isEmpty() }) delay(10)
            }
            peer.get().close(1011, "sync:$target")
            withTimeout(10000) {
                while (client.messages(target).value.lastOrNull()?.id != 20000L) delay(10)
            }
            val sync = withTimeout(5000) { synced.await() }.array("channels")
            assertEquals(1, sync.size)
            assertEquals(target, sync.first().str("channel_id"))
            assertEquals(20000L, sync.first().long("last_msg_id"))
            assertEquals(100, client.messages(target).value.size)
            assertEquals(listOf("/channels/$target/messages?limit=100"), requests.toList())
            assertFalse(events.any { it.type == "connection.closing" })
            assertFalse(
                events.any { it.type == "message.new" && it.payload.str("channel_id") == target }
            )
            assertEquals(100, MessageCache(storage(values)).load(target).size)
            assertEquals(ConnectionState.connected, client.connectionState.value)
        } finally {
            observing.cancelAndJoin()
            client.close()
            peer.get()?.close(1000, "Test complete")
            server.shutdown()
        }
    }

    @Test
    fun knownRecoveryRefreshesMutationsAndKeepsCatchUpCursorAndPublicShutdown() = runBlocking {
        val target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        val server = MockWebServer()
        val peer = AtomicReference<WebSocket>()
        val connections = AtomicInteger()
        val requests = CopyOnWriteArrayList<String>()
        val synced = CompletableDeferred<JsonElement>()
        val values = ConcurrentHashMap<String, String>()
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.requestUrl!!.encodedPath == "/ws") {
                        val index = connections.incrementAndGet()
                        return upgrade(
                            peer,
                            { ws ->
                                ws.send(established().toString())
                                if (index == 1) {
                                    for (id in 400L..402L) ws.send(
                                        message(target, id, "old-$id").toString()
                                    )
                                } else
                                    ws.send(
                                        obj(
                                                "type" to "connection.closing",
                                                "reason" to "Server restarting",
                                            )
                                            .toString()
                                    )
                            },
                            { ws, frame ->
                                val cursor =
                                    frame.array("channels").firstOrNull {
                                        it.str("channel_id") == target
                                    }
                                if (
                                    index == 2 &&
                                        frame.str("type") == "sync.request" &&
                                        cursor != null
                                ) {
                                    synced.complete(frame)
                                    ws.send(
                                        obj(
                                                "type" to "sync.response",
                                                "channel_id" to target,
                                                "messages" to
                                                    listOf(
                                                        message(target, 403, "new since cursor")
                                                    ),
                                                "has_more" to false,
                                            )
                                            .toString()
                                    )
                                }
                            },
                        )
                    }
                    requests.add(request.path!!)
                    return MockResponse()
                        .setBody(
                            obj(
                                    "messages" to
                                        listOf(
                                            message(target, 400, "edited"),
                                            message(
                                                target,
                                                402,
                                                "actioned",
                                                obj(
                                                    "_actions" to listOf(obj("action" to "confirm"))
                                                ),
                                            ),
                                            message(target, 403, "new since cursor"),
                                        ),
                                    "has_more" to false,
                                )
                                .toString()
                        )
                }
            }
        server.start()
        val client =
            KithwireChatClient(server.url("/").toString(), storage = storage(values)) {
                "NON_CREDENTIAL_LOOPBACK_MARKER"
            }
        val events = CopyOnWriteArrayList<ChatEvent>()
        val observing =
            launch(start = CoroutineStart.UNDISPATCHED) { client.events.collect { events.add(it) } }
        try {
            client.connect("fixture-user")
            withTimeout(3000) { while (client.messages(target).value.size != 3) delay(10) }
            peer.get().close(1011, "sync:$target")
            val sync = withTimeout(10000) { synced.await() }.array("channels")
            assertEquals(target, sync.first().str("channel_id"))
            assertEquals(402L, sync.first().long("last_msg_id"))
            withTimeout(5000) {
                while (
                    client.messages(target).value.firstOrNull { it.id == 400L }?.content != "edited"
                ) delay(10)
            }
            val page = client.messages(target).value
            assertEquals(listOf(400L, 402L, 403L), page.map { it.id })
            assertEquals(
                "confirm",
                page.first { it.id == 402L }.metadata.array("_actions").first().str("action"),
            )
            assertEquals(listOf("/channels/$target/messages?limit=100"), requests.toList())
            withTimeout(3000) { while (events.none { it.type == "connection.closing" }) delay(10) }
            assertEquals(
                listOf("Server restarting"),
                events.filter { it.type == "connection.closing" }.map { it.payload.str("reason") },
            )
            assertFalse(events.any { it.type == "message.new" && it.payload.long("id") == 403L })
            withTimeout(3000) {
                while (
                    MessageCache(storage(values)).load(target).map { it.id } !=
                        listOf(400L, 402L, 403L)
                ) delay(10)
            }
            assertEquals(
                listOf(400L, 402L, 403L),
                MessageCache(storage(values)).load(target).map { it.id },
            )
        } finally {
            observing.cancelAndJoin()
            client.close()
            peer.get()?.close(1000, "Test complete")
            server.shutdown()
        }
    }

    @Test
    fun recoveryRefreshUsesOfflineBaseWithLiveMutationsDuringActualHttpRequest() = runBlocking {
        val target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        val server = MockWebServer()
        val peer = AtomicReference<WebSocket>()
        val connections = AtomicInteger()
        val liveEvents = AtomicInteger()
        fun card(id: Long, at: String) =
            obj(
                "type" to "card.actioned",
                "channel_id" to target,
                "message_id" to id,
                "user_id" to "live-user",
                "at" to at,
                "action" to "confirm",
                "data" to obj(),
            )
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.requestUrl!!.encodedPath == "/ws") {
                        val index = connections.incrementAndGet()
                        return upgrade(
                            peer,
                            { ws ->
                                ws.send(established().toString())
                                if (index == 1) {
                                    ws.send(message(target, 400, "revision1").toString())
                                    ws.send(message(target, 502, "deleted").toString())
                                    ws.send(
                                        obj(
                                                "type" to "message.updated",
                                                "channel_id" to target,
                                                "id" to 400,
                                                "content" to "pre-request older edit",
                                                "metadata" to obj("revision" to 1),
                                                "updated_at" to "before",
                                            )
                                            .toString()
                                    )
                                }
                            },
                            { ws, frame ->
                                if (index == 2 && frame.str("type") == "sync.request") {
                                    ws.send(
                                        obj(
                                                "type" to "sync.response",
                                                "channel_id" to target,
                                                "messages" to emptyList<JsonElement>(),
                                                "has_more" to false,
                                            )
                                            .toString()
                                    )
                                }
                            },
                        )
                    }
                    peer.get().send(card(400, "live").toString())
                    peer
                        .get()
                        .send(
                            obj(
                                    "type" to "message.updated",
                                    "channel_id" to target,
                                    "id" to 500,
                                    "content" to "live edit for uncached row",
                                    "metadata" to obj("live" to true),
                                    "updated_at" to "during",
                                )
                                .toString()
                        )
                    peer.get().send(card(501, "uncached-live").toString())
                    peer
                        .get()
                        .send(
                            obj("type" to "message.deleted", "channel_id" to target, "id" to 502)
                                .toString()
                        )
                    val deadline = System.nanoTime() + 3_000_000_000L
                    while (liveEvents.get() < 4 && System.nanoTime() < deadline) Thread.sleep(5)
                    val earlier =
                        obj(
                            "user_id" to "offline-user",
                            "at" to "earlier",
                            "action" to "confirm",
                            "data" to obj(),
                        )
                    return MockResponse()
                        .setBody(
                            obj(
                                    "messages" to
                                        listOf(
                                            message(
                                                target,
                                                400,
                                                "revision2",
                                                obj("revision" to 2, "_actions" to listOf(earlier)),
                                            ),
                                            message(target, 500, "stale fetched"),
                                            message(target, 501, "uncached card"),
                                            message(target, 502, "stale deleted"),
                                        ),
                                    "has_more" to false,
                                )
                                .toString()
                        )
                }
            }
        server.start()
        val client =
            KithwireChatClient(server.url("/").toString()) { "NON_CREDENTIAL_LOOPBACK_MARKER" }
        val observing =
            launch(start = CoroutineStart.UNDISPATCHED) {
                client.events.collect {
                    if (
                        it.type == "card.actioned" ||
                            it.type == "message.deleted" ||
                            (it.type == "message.updated" && it.payload.long("id") == 500L)
                    )
                        liveEvents.incrementAndGet()
                }
            }
        try {
            client.connect("fixture-user")
            withTimeout(3000) {
                while (
                    client.messages(target).value.firstOrNull { it.id == 400L }?.content !=
                        "pre-request older edit"
                ) delay(10)
            }
            peer.get().close(1011, "sync:$target")
            withTimeout(10000) {
                while (
                    client.messages(target).value.firstOrNull { it.id == 400L }?.content !=
                        "revision2"
                ) delay(10)
            }
            val values = client.messages(target).value
            assertEquals(4, liveEvents.get())
            assertEquals(2L, values.first { it.id == 400L }.metadata.long("revision"))
            assertEquals(
                listOf("earlier", "live"),
                values.first { it.id == 400L }.metadata.array("_actions").map { it.str("at") },
            )
            assertEquals("live edit for uncached row", values.first { it.id == 500L }.content)
            assertEquals(
                "uncached-live",
                values.first { it.id == 501L }.metadata.array("_actions").single().str("at"),
            )
            assertFalse(values.any { it.id == 502L })
        } finally {
            observing.cancelAndJoin()
            client.close()
            peer.get()?.close(1000, "Test complete")
            server.shutdown()
        }
    }

    @Test
    fun boundedLatestProviderTimeoutPreservesConnectedCacheAndNeverBecomesAuthFailure() =
        runBlocking {
            val target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
            val server = MockWebServer()
            val peer = AtomicReference<WebSocket>()
            val calls = AtomicInteger()
            val releaseProvider = CompletableDeferred<Unit>()
            val values = ConcurrentHashMap<String, String>()
            repeat(2) {
                server.enqueue(
                    upgrade(
                        peer,
                        { ws ->
                            ws.send(established().toString())
                            ws.send(message(target, 1, "saved").toString())
                        },
                        { _, _ -> },
                    )
                )
            }
            server.start()
            val client =
                KithwireChatClient(server.url("/").toString(), storage = storage(values)) {
                    if (calls.incrementAndGet() == 3) {
                        withContext(NonCancellable) { releaseProvider.await() }
                        throw KithwireException(4001, "obsolete late provider rejection")
                    }
                    "NON_CREDENTIAL_LOOPBACK_MARKER"
                }
            client.recoveryRefreshTimeoutMs = 50
            // A retry inside the test would be a fourth provider call. Full jitter can make even a
            // long delay short, so this retry waits its whole minute.
            client.recoveryNewRetryBackoff = { unjitteredBackoff(60000) }
            val events = CopyOnWriteArrayList<ChatEvent>()
            val observing =
                launch(start = CoroutineStart.UNDISPATCHED) {
                    client.events.collect { events.add(it) }
                }
            try {
                client.connect("fixture-user")
                withTimeout(3000) { while (client.messages(target).value.isEmpty()) delay(10) }
                peer.get().close(1011, "sync:$target")
                withTimeout(10000) {
                    while (
                        events.none {
                            it.type == "error" &&
                                it.payload.str("message") == "Recovery refresh was interrupted"
                        }
                    ) delay(10)
                }
                assertEquals(ConnectionState.connected, client.connectionState.value)
                assertEquals("saved", client.messages(target).value.single().content)
                assertEquals("saved", MessageCache(storage(values)).load(target).single().content)
                assertFalse(events.any { it.type == "error" && it.payload.long("code") == 4001L })
                releaseProvider.complete(Unit)
                delay(100)
                assertEquals(3, calls.get())
                assertEquals("saved", MessageCache(storage(values)).load(target).single().content)
                assertFalse(events.any { it.type == "auth.error" })
            } finally {
                releaseProvider.complete(Unit)
                observing.cancelAndJoin()
                client.close()
                peer.get()?.close(1000, "Test complete")
                server.shutdown()
            }
        }

    @Test
    fun delayedSyncPageCannotRepopulateCacheAfterTerminalAuthCleanup() = runBlocking {
        val target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        val server = MockWebServer()
        val peer = AtomicReference<WebSocket>()
        val started = CompletableDeferred<Unit>()
        val released = java.util.concurrent.CountDownLatch(1)
        val values = ConcurrentHashMap<String, String>()
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.requestUrl!!.encodedPath == "/ws")
                        return upgrade(
                            peer,
                            { it.send(established().toString()) },
                            { ws, frame ->
                                if (frame.str("type") == "sync.request")
                                    ws.send(
                                        obj(
                                                "type" to "sync.response",
                                                "channel_id" to target,
                                                "messages" to listOf(stored(target, 1, "saved")),
                                                "has_more" to true,
                                            )
                                            .toString()
                                    )
                            },
                        )
                    if (request.requestUrl!!.encodedPath == "/reject")
                        return MockResponse().setResponseCode(401)
                    started.complete(Unit)
                    released.await(3, java.util.concurrent.TimeUnit.SECONDS)
                    return MockResponse()
                        .setBody(
                            obj(
                                    "messages" to listOf(message(target, 999, "obsolete page")),
                                    "has_more" to false,
                                )
                                .toString()
                        )
                }
            }
        server.start()
        val client =
            KithwireChatClient(server.url("/").toString(), storage = storage(values)) {
                "NON_CREDENTIAL_LOOPBACK_MARKER"
            }
        try {
            client.connect("fixture-user")
            withTimeout(3000) { started.await() }
            val rejected = runCatching { client.http.request("GET", "reject") }.exceptionOrNull()
            assertEquals(4001, (rejected as KithwireException).code)
            released.countDown()
            delay(150)
            assertEquals(ConnectionState.unauthorized, client.connectionState.value)
            assertTrue(client.messages(target).value.isEmpty())
            assertTrue(MessageCache(storage(values)).load(target).isEmpty())
            assertFalse(values.keys.any { it.startsWith("kithwire_") })
        } finally {
            released.countDown()
            client.close()
            peer.get()?.close(1000, "Test complete")
            server.shutdown()
        }
    }

    @Test
    fun stableDisconnectedRestWorksButStalePublicRestCannotRepopulateAfterAuthCleanup() =
        runBlocking {
            val target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
            val server = MockWebServer()
            val started = CompletableDeferred<Unit>()
            val released = java.util.concurrent.CountDownLatch(1)
            val pages = AtomicInteger()
            val values = ConcurrentHashMap<String, String>()
            server.dispatcher =
                object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse {
                        if (request.requestUrl!!.encodedPath == "/reject")
                            return MockResponse().setResponseCode(401)
                        if (pages.incrementAndGet() == 2) {
                            started.complete(Unit)
                            released.await(3, java.util.concurrent.TimeUnit.SECONDS)
                        }
                        return MockResponse()
                            .setBody(
                                obj(
                                        "messages" to listOf(message(target, 1, "saved")),
                                        "has_more" to false,
                                    )
                                    .toString()
                            )
                    }
                }
            server.start()
            val client =
                KithwireChatClient(server.url("/").toString(), storage = storage(values)) {
                    "NON_CREDENTIAL_LOOPBACK_MARKER"
                }
            try {
                assertEquals("saved", client.getMessages(target).messages.single().content)
                val stale = async { runCatching { client.getMessages(target) } }
                withTimeout(3000) { started.await() }
                runCatching { client.http.request("GET", "reject") }
                released.countDown()
                assertTrue(withTimeout(3000) { stale.await() }.isFailure)
                assertTrue(client.messages(target).value.isEmpty())
                assertTrue(MessageCache(storage(values)).load(target).isEmpty())
            } finally {
                released.countDown()
                client.close()
                server.shutdown()
            }
        }

    @Test
    fun cancelledNoncooperativeProviderCannotRejectCurrentAuthentication() = runBlocking {
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val callbacks = AtomicInteger()
        val calls = AtomicInteger()
        val http =
            HttpClient("http://127.0.0.1:1", OkHttpClient()) {
                calls.incrementAndGet()
                withContext(NonCancellable) {
                    started.complete(Unit)
                    release.await()
                }
                throw KithwireException(4001, "late obsolete rejection")
            }
        http.onUnauthorized = { callbacks.incrementAndGet() }
        val request = launch { runCatching { http.request("GET", "channels") } }
        started.await()
        request.cancel()
        release.complete(Unit)
        withTimeout(1000) { request.join() }
        assertEquals(1, calls.get())
        assertEquals(0, callbacks.get())
    }

    @Test
    fun automaticReconnectMakesOldRestRejectionHarmless() = runBlocking {
        val target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        val server = MockWebServer()
        val peer = AtomicReference<WebSocket>()
        val connections = AtomicInteger()
        val started = CompletableDeferred<Unit>()
        val requests = AtomicInteger()
        val values = ConcurrentHashMap<String, String>()
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.requestUrl!!.encodedPath == "/ws") {
                        connections.incrementAndGet()
                        return upgrade(
                            peer,
                            { ws ->
                                ws.send(established().toString())
                                ws.send(message(target, 1, "saved").toString())
                            },
                            { _, _ -> },
                        )
                    }
                    requests.incrementAndGet()
                    started.complete(Unit)
                    return MockResponse()
                        .setResponseCode(401)
                        .setBody("{}")
                        .setBodyDelay(2, java.util.concurrent.TimeUnit.SECONDS)
                }
            }
        server.start()
        val client =
            KithwireChatClient(server.url("/").toString(), storage = storage(values)) {
                "NON_CREDENTIAL_LOOPBACK_MARKER"
            }
        val events = CopyOnWriteArrayList<ChatEvent>()
        val observing =
            launch(start = CoroutineStart.UNDISPATCHED) { client.events.collect { events.add(it) } }
        try {
            client.connect("fixture-user")
            withTimeout(3000) { while (client.messages(target).value.isEmpty()) delay(10) }
            val old = async { runCatching { client.getMessages(target) } }
            withTimeout(3000) { started.await() }
            peer.get().close(1011, "Connection reset")
            withTimeout(10000) {
                while (
                    connections.get() != 2 ||
                        client.connectionState.value != ConnectionState.connected
                ) delay(10)
            }
            assertTrue(withTimeout(5000) { old.await() }.isFailure)
            assertEquals(1, requests.get())
            assertEquals(ConnectionState.connected, client.connectionState.value)
            assertEquals("saved", MessageCache(storage(values)).load(target).single().content)
            assertFalse(events.any { it.type == "auth.error" })
        } finally {
            observing.cancelAndJoin()
            client.close()
            peer.get()?.close(1000, "Test complete")
            server.shutdown()
        }
    }

    @Test
    fun initialRestBeforeAndDuringFirstBlockedConnectStillLoadsHistory() = runBlocking {
        for (beforeConnect in listOf(true, false)) {
            val target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
            val server = MockWebServer()
            val started = CompletableDeferred<Unit>()
            server.dispatcher =
                object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse {
                        if (request.requestUrl!!.encodedPath == "/ws")
                            return MockResponse().setResponseCode(503)
                        started.complete(Unit)
                        return MockResponse()
                            .setBody(
                                obj(
                                        "messages" to listOf(message(target, 1, "REST history")),
                                        "has_more" to false,
                                    )
                                    .toString()
                            )
                            .setBodyDelay(250, java.util.concurrent.TimeUnit.MILLISECONDS)
                    }
                }
            server.start()
            val values = ConcurrentHashMap<String, String>()
            val client =
                KithwireChatClient(
                    server.url("/").toString(),
                    ChatClientOptions(connectTimeoutMs = 150),
                    storage(values),
                ) {
                    "NON_CREDENTIAL_LOOPBACK_MARKER"
                }
            try {
                var history: Deferred<MessagePage>? = null
                if (beforeConnect) {
                    history = async { client.getMessages(target) }
                    started.await()
                }
                val connecting = async { runCatching { client.connect("fixture-user") } }
                if (!beforeConnect) {
                    withTimeout(1000) {
                        while (client.connectionState.value == ConnectionState.disconnected) delay(
                            5
                        )
                    }
                    history = async { client.getMessages(target) }
                }
                assertTrue(withTimeout(3000) { connecting.await() }.isFailure)
                assertEquals(
                    "REST history",
                    withTimeout(3000) { history!!.await() }.messages.single().content,
                )
                assertEquals("REST history", client.messages(target).value.single().content)
                assertEquals(
                    "REST history",
                    MessageCache(storage(values)).load(target).single().content,
                )
            } finally {
                client.close()
                server.shutdown()
            }
        }
    }

    @Test
    fun appliedRestMutationSucceedsAcrossAutomaticReconnect() = runBlocking {
        val target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        val server = MockWebServer()
        val peer = AtomicReference<WebSocket>()
        val started = CompletableDeferred<Unit>()
        val connections = AtomicInteger()
        val mutations = AtomicInteger()
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.requestUrl!!.encodedPath == "/ws") {
                        connections.incrementAndGet()
                        return upgrade(peer, { it.send(established().toString()) }, { _, _ -> })
                    }
                    mutations.incrementAndGet()
                    started.complete(Unit)
                    return MockResponse()
                        .setBody(
                            obj("id" to target, "type" to "group", "status" to "active").toString()
                        )
                        .setBodyDelay(2, java.util.concurrent.TimeUnit.SECONDS)
                }
            }
        server.start()
        val client =
            KithwireChatClient(server.url("/").toString()) { "NON_CREDENTIAL_LOOPBACK_MARKER" }
        try {
            client.connect("fixture-user")
            val created = async { client.createChannel("group", emptyList()) }
            started.await()
            peer.get().close(1011, "Connection reset")
            withTimeout(10000) {
                while (
                    connections.get() != 2 ||
                        client.connectionState.value != ConnectionState.connected
                ) delay(10)
            }
            assertEquals(target, withTimeout(5000) { created.await() }.id)
            assertEquals(1, mutations.get())
        } finally {
            client.close()
            peer.get()?.close(1000, "Test complete")
            server.shutdown()
        }
    }

    @Test
    fun healthySocketRetriesFailedUnseenLatestWithoutReplayingOldHistory() = runBlocking {
        val target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        val server = MockWebServer()
        val peer = AtomicReference<WebSocket>()
        val connections = AtomicInteger()
        val attempts = AtomicInteger()
        val synced = CompletableDeferred<JsonElement>()
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.requestUrl!!.encodedPath == "/ws") {
                        connections.incrementAndGet()
                        return upgrade(
                            peer,
                            { it.send(established().toString()) },
                            { ws, frame ->
                                if (
                                    frame.str("type") == "sync.request" &&
                                        frame.array("channels").any {
                                            it.str("channel_id") == target
                                        }
                                ) {
                                    synced.complete(frame)
                                    ws.send(
                                        obj(
                                                "type" to "sync.response",
                                                "channel_id" to target,
                                                "messages" to emptyList<JsonElement>(),
                                                "has_more" to false,
                                            )
                                            .toString()
                                    )
                                }
                            },
                        )
                    }
                    if (attempts.incrementAndGet() == 1)
                        return MockResponse().setResponseCode(503).setBody("{}")
                    return MockResponse()
                        .setBody(
                            obj(
                                    "messages" to
                                        (19901L..20000L).map { message(target, it, "latest-$it") },
                                    "has_more" to true,
                                )
                                .toString()
                        )
                }
            }
        server.start()
        val client =
            KithwireChatClient(server.url("/").toString()) { "NON_CREDENTIAL_LOOPBACK_MARKER" }
        client.recoveryRetryDelayMs = 20
        try {
            client.connect("fixture-user")
            peer.get().close(1011, "sync:$target")
            val sync = withTimeout(10000) { synced.await() }.array("channels").single()
            assertEquals(20000L, sync.long("last_msg_id"))
            assertEquals(2, attempts.get())
            assertEquals(2, connections.get())
            assertEquals(100, client.messages(target).value.size)
            assertEquals(ConnectionState.connected, client.connectionState.value)
        } finally {
            client.close()
            peer.get()?.close(1000, "Test complete")
            server.shutdown()
        }
    }

    @Test
    fun journalCoalescesDuplicateCardsAndInvalidatesOverflowInsteadOfLosingLiveDeltas() {
        val channel = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        val collection = MessageCollection()
        collection.set(listOf(Message.fromWire(message(channel, 400, "live"))))
        var overflow = 0
        val snapshot = collection.beginLatestRefresh { overflow++ }
        val card =
            obj(
                "type" to "card.actioned",
                "message_id" to 400,
                "user_id" to "agent",
                "at" to "same",
                "action" to "confirm",
                "data" to obj(),
            )
        repeat(2000) { collection.apply(card) }
        assertFalse(snapshot.invalidated)
        assertEquals(1, snapshot.cards[400L]!!.size)
        repeat(256) { id ->
            collection.apply(
                obj(
                    "type" to "message.updated",
                    "id" to id + 1000,
                    "content" to "live edit",
                    "metadata" to obj(),
                )
            )
        }
        assertTrue(snapshot.invalidated)
        assertEquals(1, overflow)
        assertTrue(snapshot.updates.isEmpty() && snapshot.cards.isEmpty())
        repeat(1000) { collection.apply(card) }
        assertEquals(1, overflow)
        collection.reconcileLatest(
            listOf(Message.fromWire(message(channel, 400, "stale"))),
            false,
            snapshot,
        )
        assertEquals("live", collection.messages.value.single().content)
        collection.endLatestRefresh(snapshot)
        val fresh = collection.beginLatestRefresh()
        collection.reconcileLatest(
            listOf(Message.fromWire(message(channel, 400, "fresh"))),
            false,
            fresh,
        )
        collection.endLatestRefresh(fresh)
        assertEquals("fresh", collection.messages.value.single().content)
        collection.close()
    }

    @Test
    fun changingChannelReconnectsKeepOneNoncooperativeActualRecoveryRequest() = runBlocking {
        val server = MockWebServer()
        val peer = AtomicReference<WebSocket>()
        val connections = AtomicInteger()
        val calls = AtomicInteger()
        val release = CompletableDeferred<Unit>()
        val blocked = CompletableDeferred<Unit>()
        val restRequests = AtomicInteger()
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.requestUrl!!.encodedPath == "/ws") {
                        connections.incrementAndGet()
                        return upgrade(peer, { it.send(established().toString()) }, { _, _ -> })
                    }
                    restRequests.incrementAndGet()
                    return MockResponse()
                        .setBody(
                            obj("messages" to emptyList<JsonElement>(), "has_more" to false)
                                .toString()
                        )
                }
            }
        server.start()
        val client =
            KithwireChatClient(server.url("/").toString()) {
                if (calls.incrementAndGet() == 3)
                    withContext(NonCancellable) {
                        blocked.complete(Unit)
                        release.await()
                    }
                "NON_CREDENTIAL_LOOPBACK_MARKER"
            }
        client.recoveryRefreshTimeoutMs = 20
        client.recoveryRetryDelayMs = 20
        // Reconnect at once: a jittered wait makes the reconnecting state too brief to observe.
        client.transport.newBackoff = { Backoff(0) }
        try {
            client.connect("fixture-user")
            for (index in 1..100) {
                val channel = "00000000-0000-4000-8000-${index.toString().padStart(12, '0')}"
                peer.get().close(1011, "sync:$channel")
                withTimeout(3000) {
                    while (
                        connections.get() != index + 1 ||
                            client.connectionState.value != ConnectionState.connected
                    ) delay(5)
                }
                if (index == 1) withTimeout(3000) { blocked.await() }
            }
            assertEquals(102, calls.get())
            assertEquals(0, restRequests.get())
            assertEquals(ConnectionState.connected, client.connectionState.value)
        } finally {
            client.close()
            release.complete(Unit)
            peer.get()?.close(1000, "Test complete")
            server.shutdown()
        }
    }

    @Test
    fun failedChannelDoesNotStarveNewChannelAndRecoversLaterOnHealthySocket() = runBlocking {
        val a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        val b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        val server = MockWebServer()
        val peer = AtomicReference<WebSocket>()
        val paths = CopyOnWriteArrayList<String>()
        val firstFailed = CompletableDeferred<Unit>()
        val aCanRecover = java.util.concurrent.atomic.AtomicBoolean()
        val connections = AtomicInteger()
        val synced = CopyOnWriteArrayList<String>()
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.requestUrl!!.encodedPath == "/ws") {
                        connections.incrementAndGet()
                        return upgrade(
                            peer,
                            { it.send(established().toString()) },
                            { ws, frame ->
                                for (channel in frame.array("channels")) {
                                    val id = channel.str("channel_id")
                                    synced.add(id)
                                    ws.send(
                                        obj(
                                                "type" to "sync.response",
                                                "channel_id" to id,
                                                "messages" to emptyList<JsonElement>(),
                                                "has_more" to false,
                                            )
                                            .toString()
                                    )
                                }
                            },
                        )
                    }
                    val channel = request.requestUrl!!.pathSegments[1]
                    paths.add(channel)
                    if (channel == a && !aCanRecover.get()) {
                        firstFailed.complete(Unit)
                        return MockResponse().setResponseCode(503).setBody("{}")
                    }
                    if (channel == b) aCanRecover.set(true)
                    return MockResponse()
                        .setBody(
                            obj(
                                    "messages" to
                                        listOf(
                                            message(
                                                channel,
                                                if (channel == a) 777 else 888,
                                                "recovered",
                                            )
                                        ),
                                    "has_more" to false,
                                )
                                .toString()
                        )
                }
            }
        server.start()
        val client =
            KithwireChatClient(server.url("/").toString()) { "NON_CREDENTIAL_LOOPBACK_MARKER" }
        client.recoveryRetryDelayMs = 20
        try {
            client.connect("fixture-user")
            peer.get().close(1011, "sync:$a")
            withTimeout(10000) { firstFailed.await() }
            peer.get().close(1011, "sync:$b")
            withTimeout(10000) {
                while (
                    client.messages(b).value.none { it.id == 888L } ||
                        client.messages(a).value.none { it.id == 777L } ||
                        b !in synced
                ) delay(10)
            }
            assertTrue(paths.indexOf(b) > 0)
            assertTrue(paths.drop(paths.indexOf(b) + 1).contains(a))
            assertEquals(777L, client.messages(a).value.single().id)
            assertEquals(3, connections.get())
        } finally {
            client.close()
            peer.get()?.close(1000, "Test complete")
            server.shutdown()
        }
    }

    @Test
    fun permanentHttpDenialsRetireRecoveryAndLetNextHintProceed() = runBlocking {
        for (status in listOf(403, 404)) {
            val a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
            val b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
            val server = MockWebServer()
            val peer = AtomicReference<WebSocket>()
            val paths = CopyOnWriteArrayList<String>()
            val events = CopyOnWriteArrayList<ChatEvent>()
            val connections = AtomicInteger()
            server.dispatcher =
                object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse {
                        if (request.requestUrl!!.encodedPath == "/ws") {
                            connections.incrementAndGet()
                            return upgrade(
                                peer,
                                { it.send(established().toString()) },
                                { ws, frame ->
                                    for (channel in frame.array("channels")) ws.send(
                                        obj(
                                                "type" to "sync.response",
                                                "channel_id" to channel.str("channel_id"),
                                                "messages" to emptyList<JsonElement>(),
                                                "has_more" to false,
                                            )
                                            .toString()
                                    )
                                },
                            )
                        }
                        val channel = request.requestUrl!!.pathSegments[1]
                        paths.add(channel)
                        if (channel == a)
                            return MockResponse().setResponseCode(status).setBody("{}")
                        return MockResponse()
                            .setBody(
                                obj(
                                        "messages" to listOf(message(b, 888, "accessible")),
                                        "has_more" to false,
                                    )
                                    .toString()
                            )
                    }
                }
            server.start()
            val client =
                KithwireChatClient(server.url("/").toString()) { "NON_CREDENTIAL_LOOPBACK_MARKER" }
            client.recoveryRetryDelayMs = 20
            val observing = launch { client.events.collect { events.add(it) } }
            try {
                client.connect("fixture-user")
                peer.get().close(1011, "sync:$a")
                withTimeout(10000) {
                    while (
                        paths.isEmpty() || client.connectionState.value != ConnectionState.connected
                    ) delay(10)
                }
                delay(180)
                assertEquals(
                    "HTTP $status must retire inaccessible recovery",
                    1,
                    paths.count { it == a },
                )
                peer.get().close(1011, "sync:$b")
                withTimeout(10000) {
                    while (client.messages(b).value.none { it.id == 888L }) delay(10)
                }
                peer.get().close(1001, "Ordinary reconnect")
                withTimeout(10000) {
                    while (
                        connections.get() < 4 ||
                            client.connectionState.value != ConnectionState.connected
                    ) delay(10)
                }
                delay(100)
                assertEquals(1, paths.count { it == a })
                assertTrue(
                    events.none {
                        it.type == "auth.error" ||
                            (it.type == "error" && it.payload.str("message") == "HTTP $status")
                    }
                )
            } finally {
                observing.cancel()
                client.close()
                peer.get()?.close(1000, "Test complete")
                server.shutdown()
            }
        }
    }

    @Test
    fun explicitDisconnectClearsFailedRecoveryBeforeSameUserConnect() = runBlocking {
        val a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        val b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        val server = MockWebServer()
        val peer = AtomicReference<WebSocket>()
        val paths = CopyOnWriteArrayList<String>()
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.requestUrl!!.encodedPath == "/ws")
                        return upgrade(
                            peer,
                            { it.send(established().toString()) },
                            { ws, frame ->
                                for (channel in frame.array("channels")) ws.send(
                                    obj(
                                            "type" to "sync.response",
                                            "channel_id" to channel.str("channel_id"),
                                            "messages" to emptyList<JsonElement>(),
                                            "has_more" to false,
                                        )
                                        .toString()
                                )
                            },
                        )
                    val channel = request.requestUrl!!.pathSegments[1]
                    paths.add(channel)
                    if (channel == a) return MockResponse().setResponseCode(503).setBody("{}")
                    return MockResponse()
                        .setBody(
                            obj(
                                    "messages" to listOf(message(b, 888, "accessible")),
                                    "has_more" to false,
                                )
                                .toString()
                        )
                }
            }
        server.start()
        val client =
            KithwireChatClient(server.url("/").toString()) { "NON_CREDENTIAL_LOOPBACK_MARKER" }
        client.recoveryRetryDelayMs = 10000
        try {
            client.connect("fixture-user")
            peer.get().close(1011, "sync:$a")
            withTimeout(10000) {
                while (
                    paths.isEmpty() || client.connectionState.value != ConnectionState.connected
                ) delay(10)
            }
            client.disconnect()
            client.connect("fixture-user")
            delay(120)
            assertEquals(1, paths.count { it == a })
            peer.get().close(1011, "sync:$b")
            withTimeout(10000) { while (client.messages(b).value.none { it.id == 888L }) delay(10) }
            assertEquals(1, paths.count { it == a })
            assertEquals(1, paths.count { it == b })
        } finally {
            client.close()
            peer.get()?.close(1000, "Test complete")
            server.shutdown()
        }
    }

    @Test
    fun providerStatusLookalikesRemainTransientUntilActualHttpRecoverySucceeds() = runBlocking {
        for (code in listOf(4003, 4004)) {
            val channel = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
            val server = MockWebServer()
            val peer = AtomicReference<WebSocket>()
            val calls = AtomicInteger()
            val synced = CompletableDeferred<Unit>()
            server.dispatcher =
                object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse {
                        if (request.requestUrl!!.encodedPath == "/ws")
                            return upgrade(
                                peer,
                                { it.send(established().toString()) },
                                { ws, frame ->
                                    if (
                                        frame.array("channels").any {
                                            it.str("channel_id") == channel
                                        }
                                    ) {
                                        synced.complete(Unit)
                                        ws.send(
                                            obj(
                                                    "type" to "sync.response",
                                                    "channel_id" to channel,
                                                    "messages" to emptyList<JsonElement>(),
                                                    "has_more" to false,
                                                )
                                                .toString()
                                        )
                                    }
                                },
                            )
                        return MockResponse()
                            .setBody(
                                obj(
                                        "messages" to listOf(message(channel, 888, "recovered")),
                                        "has_more" to false,
                                    )
                                    .toString()
                            )
                    }
                }
            server.start()
            val client =
                KithwireChatClient(server.url("/").toString()) {
                    if (calls.incrementAndGet() == 3)
                        throw KithwireException(code, "Provider status lookalike")
                    "NON_CREDENTIAL_LOOPBACK_MARKER"
                }
            client.recoveryRetryDelayMs = 20
            try {
                client.connect("fixture-user")
                peer.get().close(1011, "sync:$channel")
                withTimeout(10000) { synced.await() }
                assertEquals(4, calls.get())
                assertEquals(888L, client.messages(channel).value.single().id)
                assertEquals(ConnectionState.connected, client.connectionState.value)
            } finally {
                client.close()
                peer.get()?.close(1000, "Test complete")
                server.shutdown()
            }
        }
    }

    @Test
    fun explicitDisconnectWhileAlreadyDisconnectedMakesLateRestRejectionHarmless() = runBlocking {
        val target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        val server = MockWebServer()
        server.enqueue(
            MockResponse()
                .setResponseCode(401)
                .setBody("{}")
                .setBodyDelay(150, java.util.concurrent.TimeUnit.MILLISECONDS)
        )
        server.start()
        val values = ConcurrentHashMap<String, String>()
        MessageCache(storage(values))
            .save(target, listOf(Message.fromWire(message(target, 1, "saved"))))
        val client =
            KithwireChatClient(server.url("/").toString(), storage = storage(values)) {
                "NON_CREDENTIAL_LOOPBACK_MARKER"
            }
        val events = CopyOnWriteArrayList<ChatEvent>()
        val observing =
            launch(start = CoroutineStart.UNDISPATCHED) { client.events.collect { events.add(it) } }
        try {
            val old = async(Dispatchers.IO) { runCatching { client.getMessages(target) } }
            assertNotNull(server.takeRequest(2, java.util.concurrent.TimeUnit.SECONDS))
            client.disconnect()
            assertTrue(withTimeout(3000) { old.await() }.isFailure)
            assertEquals(1, server.requestCount)
            assertEquals(ConnectionState.disconnected, client.connectionState.value)
            assertEquals("saved", MessageCache(storage(values)).load(target).single().content)
            assertFalse(events.any { it.type == "auth.error" })
        } finally {
            observing.cancelAndJoin()
            client.close()
            server.shutdown()
        }
    }

    @Test
    fun publicHistoryBlockedOnCollectionCannotCommitAfterClose() = runBlocking {
        val target = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        val server = MockWebServer()
        server.enqueue(
            MockResponse()
                .setBody(
                    obj("messages" to listOf(message(target, 999, "obsolete")), "has_more" to false)
                        .toString()
                )
        )
        server.start()
        val values = ConcurrentHashMap<String, String>()
        MessageCache(storage(values))
            .save(target, listOf(Message.fromWire(message(target, 1, "saved"))))
        val client =
            KithwireChatClient(server.url("/").toString(), storage = storage(values)) {
                "NON_CREDENTIAL_LOOPBACK_MARKER"
            }
        val collection = client.collection(target)
        lateinit var request: Deferred<Result<MessagePage>>
        try {
            synchronized(collection) {
                request = async(Dispatchers.IO) { runCatching { client.getMessages(target) } }
                val deadline = System.nanoTime() + 3_000_000_000L
                fun blocked() =
                    Thread.getAllStackTraces().any { (thread, stack) ->
                        thread.state == Thread.State.BLOCKED &&
                            stack.any {
                                it.className == "io.github.kithwire.chat.KithwireChatClient" &&
                                    it.methodName == "commitMessagePage"
                            }
                    }
                while (!blocked() && System.nanoTime() < deadline) Thread.sleep(5)
                assertTrue("History commit must be admitted and blocked on collection", blocked())
                client.close()
            }
            assertTrue(withTimeout(3000) { request.await() }.isFailure)
            assertEquals(listOf(1L), collection.messages.value.map { it.id })
            assertEquals(listOf(1L), MessageCache(storage(values)).load(target).map { it.id })
        } finally {
            client.close()
            server.shutdown()
        }
    }

    @Test
    fun latestSnapshotPreservesConcurrentLiveChangesAndPendingMessages() {
        val channel = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        val collection = MessageCollection()
        val original = (400L..402L).map { Message.fromWire(message(channel, it, "old-$it")) }
        collection.set(original)
        val snapshot = collection.beginLatestRefresh()
        collection.upsert(original.first().copy(content = "newer live edit"), true)
        collection.upsert(Message.fromWire(message(channel, 404, "new live message")), true)
        val pending =
            Message(
                channelId = channel,
                senderId = "fixture-user",
                content = "pending",
                sendingStatus = SendingStatus.pending,
            )
        collection.upsert(pending)
        collection.reconcileLatest(
            listOf(
                Message.fromWire(message(channel, 400, "stale HTTP edit")),
                Message.fromWire(message(channel, 402, "refreshed")),
            ),
            false,
            snapshot,
        )
        collection.endLatestRefresh(snapshot)
        val page = collection.messages.value
        assertEquals("newer live edit", page.first { it.id == 400L }.content)
        assertFalse(page.any { it.id == 401L })
        assertTrue(page.any { it.id == 404L && it.content == "new live message" })
        assertTrue(
            page.any {
                it.clientMsgId == pending.clientMsgId && it.sendingStatus == SendingStatus.pending
            }
        )
    }

    @Test
    fun latestBaseCombinesOnlyCurrentRequestMutationsAndNeverResurrectsDeletedRows() {
        val channel = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        val collection = MessageCollection()
        collection.set(
            listOf(
                Message.fromWire(message(channel, 400, "revision1")),
                Message.fromWire(message(channel, 502, "deleted")),
            )
        )
        collection.apply(
            obj(
                "type" to "message.updated",
                "id" to 400,
                "content" to "pre-request older edit",
                "metadata" to obj("revision" to 1),
                "updated_at" to "before",
            )
        )
        val snapshot = collection.beginLatestRefresh()
        fun card(id: Long, at: String) =
            obj(
                "type" to "card.actioned",
                "message_id" to id,
                "user_id" to "live-user",
                "at" to at,
                "action" to "confirm",
                "data" to obj(),
            )
        collection.apply(card(400, "live"))
        collection.apply(
            obj(
                "type" to "message.updated",
                "id" to 500,
                "content" to "live edit for uncached row",
                "metadata" to obj("live" to true),
                "updated_at" to "during",
            )
        )
        collection.apply(card(501, "uncached-live"))
        collection.apply(obj("type" to "message.deleted", "id" to 502))
        val earlier =
            obj(
                "user_id" to "offline-user",
                "at" to "earlier",
                "action" to "confirm",
                "data" to obj(),
            )
        collection.reconcileLatest(
            listOf(
                Message.fromWire(
                    message(
                        channel,
                        400,
                        "revision2",
                        obj("revision" to 2, "_actions" to listOf(earlier)),
                    )
                ),
                Message.fromWire(message(channel, 500, "stale fetched")),
                Message.fromWire(message(channel, 501, "uncached card")),
                Message.fromWire(message(channel, 502, "stale deleted")),
            ),
            false,
            snapshot,
        )
        collection.endLatestRefresh(snapshot)
        val values = collection.messages.value
        val merged = values.first { it.id == 400L }
        assertEquals("revision2", merged.content)
        assertEquals(2L, merged.metadata.long("revision"))
        assertEquals(
            listOf("earlier", "live"),
            merged.metadata.array("_actions").map { it.str("at") },
        )
        assertEquals("live edit for uncached row", values.first { it.id == 500L }.content)
        assertEquals(
            "uncached-live",
            values.first { it.id == 501L }.metadata.array("_actions").single().str("at"),
        )
        assertFalse(values.any { it.id == 502L })
        collection.close()
    }

    @Test
    fun onlyCanonicalSyncReasonsAreAccepted() {
        val id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        assertEquals(id, recoveryChannel("sync:$id"))
        for (reason in
            listOf(
                "sync:${id.uppercase()}",
                "sync:${id}extra",
                "restart:$id",
                "sync:../arbitrary",
                "sync:{$id}",
            )) assertNull(recoveryChannel(reason))
    }
}
