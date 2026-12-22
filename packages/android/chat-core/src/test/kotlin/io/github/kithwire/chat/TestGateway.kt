package io.github.kithwire.chat

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonElement
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest

internal class MemoryStorage(val values: MutableMap<String, String> = ConcurrentHashMap()) :
    CacheStorage {
    override fun getItem(key: String) = values[key]

    override fun setItem(key: String, value: String) {
        values[key] = value
    }

    override fun removeItem(key: String) {
        values.remove(key)
    }

    override fun getAllKeys() = values.keys.toList()
}

/**
 * A MockWebServer gateway: every `/ws` upgrade sends `connection.established`, other requests are
 * answered by [http]. Tests push frames with [send] and read client frames from [received].
 */
internal class TestGateway(
    private val http: (RecordedRequest) -> MockResponse = { MockResponse().setResponseCode(404) }
) : AutoCloseable {
    private val server = MockWebServer()
    private val sockets = LinkedBlockingQueue<WebSocket>()
    val connections = AtomicInteger()
    val received = LinkedBlockingQueue<JsonElement>()
    val requests = CopyOnWriteArrayList<RecordedRequest>()
    @Volatile private var current: WebSocket? = null

    init {
        server.dispatcher =
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.requestUrl!!.encodedPath != "/ws") {
                        requests.add(request)
                        return http(request)
                    }
                    connections.incrementAndGet()
                    return MockResponse().withWebSocketUpgrade(listener)
                }
            }
        server.start()
    }

    private val listener =
        object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                current = webSocket
                webSocket.send(established().toString())
                sockets.add(webSocket)
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                received.add(kithwireJson.parseToJsonElement(text))
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(code, reason)
            }
        }

    val url: String
        get() = server.url("/").toString()

    /** Waits for the next socket the client opens. */
    fun nextSocket(): WebSocket =
        checkNotNull(sockets.poll(5, TimeUnit.SECONDS)) { "No WebSocket connection arrived" }

    fun send(frame: JsonElement) = send(frame.toString())

    fun send(text: String) {
        check(checkNotNull(current) { "No WebSocket connection" }.send(text))
    }

    fun nextFrame(type: String): JsonElement {
        while (true) {
            val frame =
                checkNotNull(received.poll(5, TimeUnit.SECONDS)) { "No $type frame arrived" }
            if (frame.str("type") == type) return frame
        }
    }

    override fun close() {
        current?.close(1000, "Test complete")
        server.shutdown()
    }
}

internal fun wireMessage(channel: String, id: Long, content: String = "message $id") =
    obj(
        "type" to "message.new",
        "channel_id" to channel,
        "id" to id,
        "sender_id" to "fixture-user",
        "msg_type" to "text",
        "content" to content,
        "metadata" to obj(),
        "client_msg_id" to java.util.UUID.nameUUIDFromBytes("message-$id".toByteArray()).toString(),
        "created_at" to "2026-10-05T00:00:00Z",
    )

/** Polls [condition] until it holds; fails after five seconds. */
internal suspend fun awaitCondition(condition: () -> Boolean) =
    withTimeout(5000) { while (!condition()) delay(5) }

/** A Backoff that always waits its whole ceiling, as before jitter: 1, 2, 4 ... 30 s from 1 s. */
internal fun unjitteredBackoff(baseMs: Long) =
    Backoff(
        baseMs,
        30000,
        object : kotlin.random.Random() {
            override fun nextBits(bitCount: Int) = 0

            override fun nextLong(until: Long) = until - 1
        },
    )

/** A valid connection.established frame (the decoder refuses one without its fields). */
internal fun established() =
    obj(
        "type" to "connection.established",
        "user_id" to "fixture-user",
        "connected_at" to "2026-10-05T00:00:00Z",
    )
