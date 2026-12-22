package io.github.kithwire.chat

import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonElement
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The transport's callbacks run outside its monitor, one at a time and in order. */
class TransportCallbackTest {
    private val channel = "aaaaaaaa-0000-4000-8000-000000000001"

    /**
     * A transport whose connect loop runs on [dispatcher] and whose scripted sockets have already
     * received [frames] when it starts reading them.
     */
    private class Host(
        frames: List<JsonElement> = listOf(established()),
        dispatcher: CoroutineDispatcher = Dispatchers.Default,
        token: suspend () -> String = { "token" },
    ) : AutoCloseable {
        private val scope = CoroutineScope(SupervisorJob() + dispatcher)
        private val otherThread = Executors.newSingleThreadExecutor()
        val sockets = CopyOnWriteArrayList<ScriptedSocket>()
        val events = CopyOnWriteArrayList<String>()
        val transport =
            WebSocketTransport(HttpClient("http://127.0.0.1", OkHttpClient(), token), scope)

        init {
            transport.newBackoff = { Backoff(0) }
            transport.openSocket = { _, listener ->
                ScriptedSocket(listener).also { socket ->
                    sockets.add(socket)
                    frames.forEach(socket::receive)
                }
            }
            transport.onState = { events.add(it.name) }
        }

        /**
         * Connects and waits until the host has heard so. connect() has returned by then, so the
         * test's thread delivers none of the callbacks for frames received from here on: the
         * connect loop's thread does.
         */
        suspend fun connected() {
            transport.connect()
            awaitCondition { events.contains("connected") }
        }

        /** Starts [call] on a thread other than the test's and the transport's. */
        fun <T> onAnotherThread(call: () -> T): Future<T> = otherThread.submit(call)

        /** Makes [call] on another thread and waits for it; a call that does not return fails. */
        fun <T> fromAnotherThread(call: () -> T): T = onAnotherThread(call).get(2, TimeUnit.SECONDS)

        /** Whether [call], made on another thread, returns while this one waits for it. */
        fun returnsOnAnotherThread(call: () -> Unit) =
            try {
                fromAnotherThread(call)
                true
            } catch (e: TimeoutException) {
                false
            }

        override fun close() {
            transport.disconnect()
            scope.cancel()
            otherThread.shutdownNow()
        }
    }

    /**
     * A message handler that reports it was entered and then waits to be released, for no longer
     * than a failing test may take.
     */
    private class BlockedHandler(private val host: Host) : (JsonElement) -> Unit {
        private val entered = CountDownLatch(1)
        private val released = CountDownLatch(1)

        override fun invoke(frame: JsonElement) {
            if (frame.str("type") != "message.new") return
            host.events.add("message ${frame.long("id")} entered")
            entered.countDown()
            released.await(5, TimeUnit.SECONDS)
            host.events.add("message ${frame.long("id")} returned")
        }

        fun awaitEntered() = assertTrue(entered.await(5, TimeUnit.SECONDS))

        fun release() = released.countDown()
    }

    @Test
    fun disconnectOnAnotherThreadReturnsWhileAFrameHandlerIsBlocked() = runBlocking {
        Host().use { host ->
            val handler = BlockedHandler(host)
            host.transport.onFrame = handler
            try {
                host.connected()
                host.sockets.single().receive(wireMessage(channel, 1))
                handler.awaitEntered()
                host.fromAnotherThread { host.transport.disconnect() }
                assertEquals(ConnectionState.disconnected, host.transport.state.value)
            } finally {
                handler.release()
            }
        }
    }

    @Test
    fun sendOnAnotherThreadGoesOutWhileAFrameHandlerIsBlocked() = runBlocking {
        Host().use { host ->
            val handler = BlockedHandler(host)
            host.transport.onFrame = handler
            val typing = obj("type" to "typing.start", "channel_id" to channel)
            try {
                host.connected()
                host.sockets.single().receive(wireMessage(channel, 1))
                handler.awaitEntered()
                host.fromAnotherThread { host.transport.send(typing) }
                assertEquals(listOf<JsonElement>(typing), host.sockets.single().sent.toList())
            } finally {
                handler.release()
            }
        }
    }

    @Test
    fun aStateChangeMadeDuringAHandlerIsHeardAfterTheHandlerReturns() = runBlocking {
        Host().use { host ->
            val handler = BlockedHandler(host)
            host.transport.onFrame = handler
            try {
                host.connected()
                host.sockets.single().receive(wireMessage(channel, 1))
                handler.awaitEntered()
                host.fromAnotherThread { host.transport.disconnect() }
                assertEquals(
                    listOf("connecting", "connected", "message 1 entered"),
                    host.events.toList(),
                )
            } finally {
                handler.release()
            }
            awaitCondition { host.events.last() == "disconnected" }
            assertEquals(
                listOf(
                    "connecting",
                    "connected",
                    "message 1 entered",
                    "message 1 returned",
                    "disconnected",
                ),
                host.events.toList(),
            )
        }
    }

    @Test
    fun aHandlerThatDisconnectsHearsNoLaterFrame() = runBlocking {
        val frames = listOf(established(), wireMessage(channel, 1), wireMessage(channel, 2))
        Host(frames).use { host ->
            host.transport.onFrame = {
                if (it.str("type") == "message.new") {
                    host.events.add("message ${it.long("id")}")
                    host.transport.disconnect()
                    host.events.add("disconnect returned")
                }
            }
            host.transport.connect()
            awaitCondition { host.events.last() == "disconnected" }
            // The frames behind the first were already read from the socket.
            host.fromAnotherThread {}
            assertEquals(
                listOf(
                    "connecting",
                    "connected",
                    "message 1",
                    "disconnect returned",
                    "disconnected",
                ),
                host.events.toList(),
            )
        }
    }

    @Test
    fun anErrorHandlerThatDisconnectsStopsTheReconnect() = runBlocking {
        Host().use { host ->
            host.transport.onError = {
                host.events.add("error")
                host.transport.disconnect()
            }
            host.connected()
            host.sockets.single().fail()
            awaitCondition { host.events.last() == "disconnected" }
            assertEquals(
                listOf("connecting", "connected", "error", "disconnected"),
                host.events.toList(),
            )
            assertEquals(1, host.sockets.size)
        }
    }

    /**
     * With a dispatcher that runs the connect loop inside connect() (Dispatchers.Main.immediate on
     * the main thread, Dispatchers.Unconfined), a token provider that fails without suspending
     * reaches the error handler before connect() returns.
     */
    @Test
    fun anErrorOfALoopThatRunsInsideConnectIsHeardOutsideTheMonitor() {
        val tokens = AtomicInteger()
        val failsOnce: suspend () -> String = {
            if (tokens.incrementAndGet() > 1) awaitCancellation()
            throw IOException("No token")
        }
        Host(dispatcher = Dispatchers.Unconfined, token = failsOnce).use { host ->
            host.transport.onError = {
                host.events.add("error")
                // disconnect() needs the monitor: it returns only if this handler does not hold it.
                val returned = host.returnsOnAnotherThread { host.transport.disconnect() }
                host.events.add(if (returned) "disconnect returned" else "disconnect blocked")
            }
            host.transport.connect()
            assertEquals(
                listOf("connecting", "error", "disconnect returned", "disconnected"),
                host.events.toList(),
            )
        }
    }

    /**
     * The thread that called connect() is still delivering `connecting` when the attempt fails on
     * the loop's thread. The loop may not decide to retry until the host has heard the error: its
     * handler's disconnect() must stop the reconnect, even with no backoff to wait out.
     */
    @Test
    fun aFailedAttemptIsNotRetriedBeforeItsErrorIsHeard() = runBlocking {
        val loopThread = Executors.newSingleThreadExecutor()
        val tokens = AtomicInteger()
        val delivering = CountDownLatch(1)
        val released = CountDownLatch(1)
        val host =
            Host(dispatcher = loopThread.asCoroutineDispatcher()) {
                // A second request is the retry this test forbids; it goes no further.
                if (tokens.incrementAndGet() > 1) awaitCancellation()
                throw IOException("No token")
            }
        try {
            host.transport.onState = {
                host.events.add(it.name)
                if (it == ConnectionState.connecting) {
                    delivering.countDown()
                    released.await(5, TimeUnit.SECONDS)
                }
            }
            host.transport.onError = {
                host.events.add("error")
                host.transport.disconnect()
            }
            val connect = host.onAnotherThread { host.transport.connect() }
            assertTrue(delivering.await(5, TimeUnit.SECONDS))
            awaitCondition { tokens.get() >= 1 }
            // The loop's thread takes other work once the loop waits: for its error to be heard,
            // or (the defect) inside a second token request.
            loopThread.submit {}.get(5, TimeUnit.SECONDS)
            assertEquals(1, tokens.get())
            released.countDown()
            connect.get(5, TimeUnit.SECONDS)
            awaitCondition { host.events.last() == "disconnected" }
            assertEquals(listOf("connecting", "error", "disconnected"), host.events.toList())
            assertEquals(1, tokens.get())
            assertEquals(0, host.sockets.size)
        } finally {
            released.countDown()
            host.close()
            loopThread.shutdownNow()
        }
    }
}
