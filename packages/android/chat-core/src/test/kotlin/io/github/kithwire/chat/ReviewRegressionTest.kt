package io.github.kithwire.chat

import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import okhttp3.Call
import okhttp3.EventListener
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.*
import org.junit.Test

class ReviewRegressionTest {
    @Test
    fun responseBodyIsReadOffTheCallerDispatcher() = runBlocking {
        val server = MockWebServer()
        server.enqueue(MockResponse().setBody(obj("content" to "x".repeat(65536)).toString()))
        server.start()
        val readThread = AtomicReference<String>()
        val http =
            OkHttpClient.Builder()
                .eventListener(
                    object : EventListener() {
                        override fun responseBodyEnd(call: Call, byteCount: Long) {
                            readThread.set(Thread.currentThread().name)
                        }
                    }
                )
                .build()
        try {
            Executors.newSingleThreadExecutor { Thread(it, "kithwire-test-ui") }
                .asCoroutineDispatcher()
                .use { ui ->
                    withContext(ui) {
                        val result =
                            HttpClient(server.url("/").toString(), http) { "invalid-test-fixture" }
                                .request("GET", "history")
                        assertEquals(65536, result.str("content").length)
                    }
                }
            assertNotNull(readThread.get())
            assertFalse(
                "Response body was read on ${readThread.get()}",
                readThread.get().startsWith("kithwire-test-ui"),
            )
        } finally {
            server.shutdown()
        }
    }

    /** The sends stored in [values] under any identity: what a later client could replay. */
    private fun stored(values: Map<String, String>) = values.filterKeys(::isQueueEntryKey)

    /** A cache alice's earlier session left at [baseUrl], with the record naming her its owner. */
    private fun cacheOfAlice(values: ConcurrentHashMap<String, String>, baseUrl: String) {
        SessionRecord.write(
            testStorage(values),
            storageScope(baseUrl, null, "alice"),
            System.currentTimeMillis(),
        )
        values["kithwire_messages_secret"] = "cached"
    }

    private fun testStorage(values: ConcurrentHashMap<String, String>) =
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

    @Test
    fun transientInitialProviderErrorsPreservePendingSendsAndCache() = runBlocking {
        for (failure in
            listOf(IOException("Provider offline"), CancellationException("Cancelled"))) {
            val values = ConcurrentHashMap<String, String>()
            val calls = AtomicInteger()
            val client =
                KithwireChatClient("http://127.0.0.1", storage = testStorage(values)) {
                    calls.incrementAndGet()
                    throw failure
                }
            try {
                values["kithwire_messages_secret"] = "cached"
                val pending = client.sendMessage(UUID.randomUUID().toString(), "queued")
                val queued = stored(values)
                assertSame(failure, runCatching { client.getChannel("channel") }.exceptionOrNull())
                assertEquals(1, calls.get())
                assertEquals(ConnectionState.disconnected, client.connectionState.value)
                assertEquals("cached", values["kithwire_messages_secret"])
                assertEquals(queued, stored(values))
                assertFalse(pending.result.isCompleted)
            } finally {
                client.close()
            }
        }
    }

    @Test
    fun transientConnectTimeoutPreservesPendingSendsAndCache() = runBlocking {
        val values = ConcurrentHashMap<String, String>()
        val failure = IOException("Provider offline")
        val client =
            KithwireChatClient(
                "http://127.0.0.1",
                options = ChatClientOptions(connectTimeoutMs = 200),
                storage = testStorage(values),
            ) {
                throw failure
            }
        try {
            cacheOfAlice(values, "http://127.0.0.1")
            val pending = client.sendMessage(UUID.randomUUID().toString(), "queued")
            assertSame(failure, runCatching { client.connect("alice") }.exceptionOrNull())
            assertEquals(ConnectionState.disconnected, client.connectionState.value)
            assertEquals("cached", values["kithwire_messages_secret"])
            // connect() named the identity, so the unanswered send is now stored under it.
            assertEquals(
                listOf("queued"),
                stored(values).values.map { QueuedSend.parse(it)?.frame?.str("content") },
            )
            assertFalse(pending.result.isCompleted)
        } finally {
            client.close()
        }
    }

    @Test
    fun localProviderCancellationRetriesAndConnectCompletes() = runBlocking {
        for (timeout in listOf(false, true)) {
            val peer = AtomicReference<WebSocket>()
            val server = MockWebServer()
            server.enqueue(
                MockResponse()
                    .withWebSocketUpgrade(
                        object : WebSocketListener() {
                            override fun onOpen(ws: WebSocket, response: Response) {
                                peer.set(ws)
                                ws.send(established().toString())
                            }

                            override fun onClosing(ws: WebSocket, code: Int, reason: String) {
                                ws.close(code, reason)
                            }

                            override fun onMessage(ws: WebSocket, text: String) {
                                val frame = kithwireJson.parseToJsonElement(text)
                                if (frame.str("type") == "message.send")
                                    ws.send(
                                        obj(
                                                "type" to "message.ack",
                                                "ref" to frame.str("ref"),
                                                "channel_id" to frame.str("channel_id"),
                                                "client_msg_id" to frame.str("client_msg_id"),
                                                "id" to 1,
                                                "created_at" to "2026-10-03T08:55:00Z",
                                            )
                                            .toString()
                                    )
                            }
                        }
                    )
            )
            server.start()
            val values = ConcurrentHashMap<String, String>()
            val calls = AtomicInteger()
            val release = CompletableDeferred<Unit>()
            val client =
                KithwireChatClient(server.url("/").toString(), storage = testStorage(values)) {
                    when (calls.incrementAndGet()) {
                        1 ->
                            if (timeout)
                                withTimeout(20) {
                                    delay(10000)
                                    "unreachable"
                                }
                            else throw CancellationException("Provider-local cancellation")
                        else -> {
                            release.await()
                            "non-credential-fixture"
                        }
                    }
                }
            val connecting = async { client.connect("alice") }
            try {
                cacheOfAlice(values, server.url("/").toString())
                val pending = client.sendMessage(UUID.randomUUID().toString(), "queued")
                withTimeout(3000) { while (stored(values).isEmpty()) delay(10) }
                val queued = stored(values)
                withTimeout(3000) {
                    client.connectionState.first { it == ConnectionState.reconnecting }
                }
                assertTrue(connecting.isActive)
                assertEquals("cached", values["kithwire_messages_secret"])
                assertEquals(queued, stored(values))
                assertFalse(pending.result.isCompleted)
                release.complete(Unit)
                withTimeout(5000) { connecting.await() }
                assertEquals(1L, withTimeout(3000) { pending.result.await() }.id)
                assertEquals(ConnectionState.connected, client.connectionState.value)
                assertEquals(2, calls.get())
                assertEquals(1, server.requestCount)
            } finally {
                connecting.cancel()
                client.close()
                peer.get()?.close(1000, "Test complete")
                server.shutdown()
            }
        }
    }

    @Test
    fun providerLocalTimeoutIsAnOrdinaryConnectFailureAndPreservesPendingSends() = runBlocking {
        val values = ConcurrentHashMap<String, String>()
        val client =
            KithwireChatClient(
                "http://127.0.0.1",
                options = ChatClientOptions(connectTimeoutMs = 200),
                storage = testStorage(values),
            ) {
                withTimeout(20) {
                    delay(10000)
                    "unreachable"
                }
            }
        try {
            cacheOfAlice(values, "http://127.0.0.1")
            val pending = client.sendMessage(UUID.randomUUID().toString(), "queued")
            val failure = runCatching { client.connect("alice") }.exceptionOrNull()
            assertTrue("Expected ordinary I/O failure, got $failure", failure is IOException)
            assertTrue(failure?.cause is TimeoutCancellationException)
            assertTrue(currentCoroutineContext().isActive)
            assertEquals(ConnectionState.disconnected, client.connectionState.value)
            assertEquals("cached", values["kithwire_messages_secret"])
            // connect() named the identity, so the unanswered send is now stored under it.
            assertEquals(
                listOf("queued"),
                stored(values).values.map { QueuedSend.parse(it)?.frame?.str("content") },
            )
            assertFalse(pending.result.isCompleted)
        } finally {
            client.close()
        }
    }

    @Test
    fun cancellingConnectCallerStopsTransportAndPreservesPendingSends() = runBlocking {
        val values = ConcurrentHashMap<String, String>()
        val entered = CompletableDeferred<Unit>()
        val calls = AtomicInteger()
        val client =
            KithwireChatClient("http://127.0.0.1", storage = testStorage(values)) {
                calls.incrementAndGet()
                entered.complete(Unit)
                awaitCancellation()
            }
        try {
            cacheOfAlice(values, "http://127.0.0.1")
            val pending = client.sendMessage(UUID.randomUUID().toString(), "queued")
            val connecting = launch { client.connect("alice") }
            withTimeout(3000) { entered.await() }
            connecting.cancelAndJoin()
            assertFalse(client.transport.isRunning)
            assertEquals(1, calls.get())
            assertEquals(ConnectionState.disconnected, client.connectionState.value)
            assertEquals("cached", values["kithwire_messages_secret"])
            // connect() named the identity, so the unanswered send is now stored under it.
            assertEquals(
                listOf("queued"),
                stored(values).values.map { QueuedSend.parse(it)?.frame?.str("content") },
            )
            assertFalse(pending.result.isCompleted)
        } finally {
            client.close()
        }
    }

    @Test
    fun transientProviderFailureAfterRestRejectionPreservesPendingSendsAndCache() = runBlocking {
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(401))
        server.start()
        val values = ConcurrentHashMap<String, String>()
        val calls = AtomicInteger()
        val failure = IOException("Provider offline")
        val client =
            KithwireChatClient(server.url("/").toString(), storage = testStorage(values)) {
                if (calls.incrementAndGet() == 1) "revoked" else throw failure
            }
        try {
            values["kithwire_messages_secret"] = "cached"
            val pending = client.sendMessage(UUID.randomUUID().toString(), "queued")
            val queued = stored(values)
            assertSame(failure, runCatching { client.getChannel("channel") }.exceptionOrNull())
            assertEquals(2, calls.get())
            assertEquals(1, server.requestCount)
            assertEquals(ConnectionState.disconnected, client.connectionState.value)
            assertEquals("cached", values["kithwire_messages_secret"])
            assertEquals(queued, stored(values))
            assertFalse(pending.result.isCompleted)
        } finally {
            client.close()
            server.shutdown()
        }
    }

    @Test
    fun networkFailureAfterRestRejectionDoesNotBecomeUnauthorized() = runBlocking {
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(401))
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        server.start()
        var unauthorized = 0
        val http =
            HttpClient(
                server.url("/").toString(),
                OkHttpClient.Builder().retryOnConnectionFailure(false).build(),
            ) {
                "token"
            }
        http.onUnauthorized = { unauthorized++ }
        try {
            assertTrue(
                runCatching { http.request("GET", "history") }.exceptionOrNull() is IOException
            )
            assertEquals(0, unauthorized)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun explicitProviderRejectionIsTerminalWithoutAnotherProviderCall() = runBlocking {
        for (operation in listOf("rest", "socket")) {
            val calls = AtomicInteger()
            val values = ConcurrentHashMap<String, String>()
            val rejection = KithwireException(4001, "Session denied")
            val client =
                KithwireChatClient("http://127.0.0.1", storage = testStorage(values)) {
                    calls.incrementAndGet()
                    throw rejection
                }
            try {
                values["kithwire_messages_secret"] = "cached"
                val failure =
                    runCatching {
                            if (operation == "rest") client.getChannel("channel")
                            else client.connect("alice")
                        }
                        .exceptionOrNull()
                assertSame(operation, rejection, failure)
                assertEquals(operation, 1, calls.get())
                assertEquals(operation, ConnectionState.unauthorized, client.connectionState.value)
                assertNull(operation, values["kithwire_messages_secret"])
            } finally {
                client.close()
            }
        }
    }

    @Test
    fun transientWebSocketRefreshPreservesPendingSendsUntilProviderRecovers() = runBlocking {
        val peer = AtomicReference<WebSocket>()
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(401))
        server.enqueue(
            MockResponse()
                .withWebSocketUpgrade(
                    object : WebSocketListener() {
                        override fun onOpen(ws: WebSocket, response: Response) {
                            peer.set(ws)
                            ws.send(established().toString())
                        }

                        override fun onClosing(ws: WebSocket, code: Int, reason: String) {
                            ws.close(code, reason)
                        }

                        override fun onMessage(ws: WebSocket, text: String) {
                            val frame = kithwireJson.parseToJsonElement(text)
                            if (frame.str("type") == "message.send")
                                ws.send(
                                    obj(
                                            "type" to "message.ack",
                                            "ref" to frame.str("ref"),
                                            "channel_id" to frame.str("channel_id"),
                                            "client_msg_id" to frame.str("client_msg_id"),
                                            "id" to 1,
                                            "created_at" to "2026-10-03T07:20:00Z",
                                        )
                                        .toString()
                                )
                        }
                    }
                )
        )
        server.start()
        val values = ConcurrentHashMap<String, String>()
        val calls = AtomicInteger()
        val release = CompletableDeferred<Unit>()
        val failure = IOException("Provider offline")
        val client =
            KithwireChatClient(server.url("/").toString(), storage = testStorage(values)) {
                when (calls.incrementAndGet()) {
                    1 -> "revoked"
                    2 -> throw failure
                    else -> {
                        release.await()
                        "fresh"
                    }
                }
            }
        try {
            values["kithwire_messages_secret"] = "cached"
            val pending = client.sendMessage(UUID.randomUUID().toString(), "queued")
            val queued = stored(values)
            client.transport.connect()
            withTimeout(3000) { while (calls.get() < 2) delay(10) }
            withTimeout(3000) {
                client.connectionState.first {
                    it == ConnectionState.reconnecting || it == ConnectionState.unauthorized
                }
            }
            assertEquals(ConnectionState.reconnecting, client.connectionState.value)
            assertEquals("cached", values["kithwire_messages_secret"])
            assertEquals(queued, stored(values))
            assertFalse(pending.result.isCompleted)
            assertEquals(1, server.requestCount)
            release.complete(Unit)
            assertEquals(1L, withTimeout(5000) { pending.result.await() }.id)
            assertEquals(ConnectionState.connected, client.connectionState.value)
            assertEquals(3, calls.get())
            assertEquals(2, server.requestCount)
        } finally {
            client.close()
            peer.get()?.close(1000, "Test complete")
            server.shutdown()
        }
    }

    @Test
    fun restRejectionClearsPendingAndFutureSendsBeforeReturning() = runBlocking {
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(401))
        server.enqueue(MockResponse().setResponseCode(401))
        server.start()
        val values = ConcurrentHashMap<String, String>()
        val storage =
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
        val client = KithwireChatClient(server.url("/").toString(), storage = storage) { "revoked" }
        val channelId = UUID.randomUUID().toString()
        try {
            values["kithwire_messages_secret"] = "cached"
            values["product_preference"] = "preserve"
            val pending = client.sendMessage(channelId, "queued")
            val error = runCatching { client.getChannel(channelId) }.exceptionOrNull()
            assertEquals(4001, (error as KithwireException).code)
            assertEquals(ConnectionState.unauthorized, client.connectionState.value)
            assertEquals(
                4001,
                (runCatching { pending.result.await() }.exceptionOrNull() as KithwireException).code,
            )
            assertFalse(values.keys.any { it.startsWith("kithwire_") })
            assertEquals("preserve", values["product_preference"])
            val future = client.sendMessage(channelId, "blocked")
            assertEquals(
                4001,
                (runCatching { withTimeout(1000) { future.result.await() } }.exceptionOrNull()
                        as KithwireException)
                    .code,
            )
            assertEquals(
                4001,
                (runCatching { client.sendCardAction(channelId, 1, "accept") }.exceptionOrNull()
                        as KithwireException)
                    .code,
            )
            assertFalse(values.keys.any { it.startsWith("kithwire_") })
            assertNotNull(server.takeRequest(1, TimeUnit.SECONDS))
            assertNotNull(server.takeRequest(1, TimeUnit.SECONDS))
            assertNull(server.takeRequest(200, TimeUnit.MILLISECONDS))
        } finally {
            client.close()
            server.shutdown()
        }
    }

    @Test
    fun authenticationIsTerminalAndExplicitReconnectWorks() = runBlocking {
        val server = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(401))
        server.enqueue(MockResponse().setResponseCode(401))
        server.start()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val transport =
            WebSocketTransport(
                HttpClient(server.url("/").toString(), OkHttpClient()) { "revoked" },
                scope,
            )
        val error = CompletableDeferred<Throwable>()
        transport.onError = { error.complete(it) }
        try {
            transport.connect()
            assertEquals(4001, (withTimeout(3000) { error.await() } as KithwireException).code)
            withTimeout(3000) { transport.state.first { it == ConnectionState.unauthorized } }
            assertNotNull(server.takeRequest(1, TimeUnit.SECONDS))
            assertNotNull(server.takeRequest(1, TimeUnit.SECONDS))
            assertNull(server.takeRequest(1200, TimeUnit.MILLISECONDS))
            transport.connect()
            assertNotNull(server.takeRequest(3, TimeUnit.SECONDS))
        } finally {
            transport.disconnect()
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun disconnectWhileTokenProviderIsSuspendedCannotOpenSocket() = runBlocking {
        val server = MockWebServer()
        server.start()
        val entered = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val transport =
            WebSocketTransport(
                HttpClient(server.url("/").toString(), OkHttpClient()) {
                    entered.complete(Unit)
                    withContext(NonCancellable) { release.await() }
                    "token"
                },
                scope,
            )
        try {
            transport.connect()
            withTimeout(3000) { entered.await() }
            transport.disconnect()
            release.complete(Unit)
            assertNull(server.takeRequest(300, TimeUnit.MILLISECONDS))
            assertEquals(ConnectionState.disconnected, transport.state.value)
        } finally {
            transport.disconnect()
            scope.cancel()
            server.shutdown()
        }
    }

    @Test
    fun restErrorsUseProtocolCodesEvenForNonJsonBodies() = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            val http = HttpClient(server.url("/").toString(), OkHttpClient()) { "token" }
            for ((status, code) in
                mapOf(
                    400 to 4000,
                    401 to 4001,
                    403 to 4003,
                    404 to 4004,
                    409 to 4090,
                    429 to 4029,
                    503 to 5000,
                )) {
                server.enqueue(MockResponse().setResponseCode(status).setBody("Proxy error"))
                if (status == 401)
                    server.enqueue(MockResponse().setResponseCode(401).setBody("Proxy error"))
                val error = runCatching { http.request("GET", "missing") }.exceptionOrNull()
                assertEquals(code, (error as KithwireException).code)
            }
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun cacheWritesDoNotScanOtherChannelsAfterIndexInitialization() {
        val values = mutableMapOf<String, String>()
        var reads = 0
        var scans = 0
        val storage =
            object : CacheStorage {
                override fun getItem(key: String): String? {
                    reads++
                    return values[key]
                }

                override fun setItem(key: String, value: String) {
                    values[key] = value
                }

                override fun removeItem(key: String) {
                    values.remove(key)
                }

                override fun getAllKeys(): List<String> {
                    scans++
                    return values.keys.toList()
                }
            }
        val cache = MessageCache(storage)
        cache.save("first", emptyList())
        reads = 0
        scans = 0
        repeat(100) { cache.save("channel-$it", emptyList()) }
        assertEquals(0, reads)
        assertEquals(0, scans)
        assertEquals(100, values.keys.count { it.startsWith("kithwire_messages_") })
        reads = 0
        scans = 0
        MessageCache(storage).save("restart", emptyList())
        assertEquals(1, reads)
        assertEquals(0, scans)
    }
}
