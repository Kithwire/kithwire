package io.github.kithwire.chat

import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel as CoroutineChannel
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.channels.SendChannel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

private sealed interface SocketInput {
    data class Frame(val text: String) : SocketInput

    data class Recovery(val channelId: String) : SocketInput
}

/** Turns one socket's OkHttp callbacks, failures included, into ordered [SocketInput]s. */
private class SocketListener(private val incoming: SendChannel<Result<SocketInput>>) :
    WebSocketListener() {
    override fun onMessage(webSocket: WebSocket, text: String) {
        incoming.trySend(Result.success(SocketInput.Frame(text)))
    }

    override fun onMessage(webSocket: WebSocket, bytes: okio.ByteString) {
        incoming.trySend(Result.success(SocketInput.Frame(bytes.utf8())))
    }

    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        val failure =
            when (response?.code) {
                401 -> KithwireException(4001, "Authentication failed")
                429 -> KithwireException(4029, "Connection rate limit exceeded")
                else -> t
            }
        incoming.trySend(Result.failure(failure))
        response?.close()
    }

    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        val recovery = if (code == 1011) recoveryChannel(reason) else null
        recovery?.let { incoming.trySend(Result.success(SocketInput.Recovery(it))) }
        webSocket.close(code, reason)
        val failure =
            when {
                code == 4001 -> KithwireException(4001, "Authentication failed")
                recovery != null -> IOException("WebSocket recovery required")
                else -> IOException("WebSocket closed: $reason")
            }
        incoming.trySend(Result.failure(failure))
    }
}

/**
 * Callbacks the transport owes its host, run in the order they were queued, one at a time, by
 * whichever thread drains first. The transport queues them under its monitor and drains after
 * releasing it, so a handler never runs with the monitor held.
 */
private class CallbackQueue {
    private val queued = ArrayDeque<() -> Unit>()
    private var draining = false

    fun post(callback: () -> Unit) {
        synchronized(queued) { queued.addLast(callback) }
    }

    /**
     * Runs every queued callback, unless a thread is already doing so: that thread (possibly this
     * one, further up the stack) runs the new ones after its current callback returns. A callback
     * that throws does not stop the ones behind it; its failure is rethrown at the end.
     */
    fun drain() {
        synchronized(queued) {
            if (draining) return
            draining = true
        }
        var failure: Throwable? = null
        while (true) {
            val callback =
                synchronized(queued) { queued.removeFirstOrNull().also { draining = it != null } }
                    ?: break
            try {
                callback()
            } catch (e: Throwable) {
                if (failure == null) failure = e
            }
        }
        failure?.let { throw it }
    }
}

/**
 * The socket and its connect loop. The host's callbacks ([onState], [onFrame], [onError]) run one
 * at a time, in the order the transport decided them, and never while the transport's monitor is
 * held: a handler may call back into the transport, and a slow handler delays the callbacks behind
 * it but not [send], [disconnect] or [reconnect] on another thread. [state] has already changed
 * when [onState] runs. A call made while a callback is running (from inside it, or on another
 * thread) returns before its own callbacks are delivered; the running thread delivers them next. A
 * failed attempt is retried only after [onError] has returned, so a handler that disconnects stops
 * the reconnect. This holds whatever dispatcher [scope] has, including one that runs the connect
 * loop inside [connect].
 */
class WebSocketTransport(private val http: HttpClient, private val scope: CoroutineScope) {
    private val mutableState = MutableStateFlow(ConnectionState.disconnected)
    val state = mutableState.asStateFlow()
    private val callbacks = CallbackQueue()
    var onState: (ConnectionState) -> Unit = {}
    var onFrame: (JsonElement) -> Unit = {}
    /**
     * Every frame the decoder accepts; refused ones (unknown types included) go to onFrameError.
     */
    internal var onServerFrame: (ServerFrame) -> Unit = { onFrame(it.payload) }
    internal var onRecoveryHint: (String) -> Unit = {}
    var onError: (Throwable) -> Unit = {}
    /** A frame that cannot be handled; the socket stays open. */
    internal var onFrameError: (Throwable) -> Unit = { onError(it) }
    @Volatile private var socket: WebSocket? = null
    @Volatile private var loop: Job? = null
    private val generation = AtomicInteger()
    internal var newBackoff: () -> Backoff = { Backoff(1000) }
    /**
     * How often the client pings; OkHttp fails a socket whose previous ping got no pong, so a
     * half-open connection is replaced within two intervals. A client with its own interval keeps
     * it.
     */
    internal var pingIntervalMs = 15000L
    internal var openSocket: (Request, WebSocketListener) -> WebSocket = { request, listener ->
        val client =
            if (http.client.pingIntervalMillis > 0) http.client
            else
                http.client.newBuilder().pingInterval(pingIntervalMs, TimeUnit.MILLISECONDS).build()
        client.newWebSocket(request, listener)
    }

    /**
     * Runs [change] under the monitor, then delivers the callbacks it queued outside it. A change
     * made while this thread already holds the monitor leaves delivery to whoever releases it.
     */
    private inline fun <T> change(change: () -> T): T {
        try {
            return synchronized(this, change)
        } finally {
            if (!Thread.holdsLock(this)) callbacks.drain()
        }
    }

    fun connect() {
        var started: Job? = null
        try {
            synchronized(this) {
                if (loop != null) return
                val current = generation.incrementAndGet()
                transition(ConnectionEvent.connect)
                started = scope.launch(start = CoroutineStart.LAZY) { run(current) }
                loop = started
            }
            // Started with the monitor released: a dispatcher that runs the loop right here
            // (Dispatchers.Main.immediate on the main thread) asks for the token, and reports its
            // failure, before this returns.
            started?.start()
        } finally {
            callbacks.drain()
        }
    }

    private enum class Next {
        Refresh,
        Backoff,
        Stop,
    }

    private suspend fun run(current: Int) {
        val backoff = newBackoff()
        var authRetried = false
        while (currentCoroutineContext().isActive && current == generation.get()) {
            val established = {
                backoff.reset()
                authRetried = false
            }
            when (attempt(current, mayRefresh = !authRetried, established)) {
                Next.Refresh -> authRetried = true
                Next.Backoff -> delay(backoff.next())
                Next.Stop -> return
            }
        }
    }

    /** One connection: a token, a socket and its frames until it fails or is superseded. */
    private suspend fun attempt(current: Int, mayRefresh: Boolean, established: () -> Unit): Next {
        val incoming = CoroutineChannel<Result<SocketInput>>(CoroutineChannel.UNLIMITED)
        var providerRejected = false
        var owned: WebSocket? = null
        try {
            val token =
                try {
                    http.tokenProvider()
                } catch (e: KithwireException) {
                    providerRejected = e.code == 4001
                    throw e
                }
            owned = open(current, token, incoming) ?: return Next.Stop
            pump(current, incoming, established)
            return Next.Stop
        } catch (e: Throwable) {
            currentCoroutineContext().ensureActive()
            val failure =
                if (e is CancellationException) IOException("Connection attempt was interrupted", e)
                else e
            // Only a gateway rejection earns a refresh; the provider's own is terminal.
            return afterFailure(current, failure, mayRefresh && !providerRejected)
        } finally {
            incoming.close()
            owned?.cancel()
            synchronized(this) { if (socket === owned) socket = null }
        }
    }

    /** Opens a socket with [token]; null when the attempt was superseded meanwhile. */
    @Synchronized
    private fun open(
        current: Int,
        token: String,
        incoming: SendChannel<Result<SocketInput>>,
    ): WebSocket? {
        if (current != generation.get()) return null
        val request =
            Request.Builder()
                .url(http.baseUrl.trimEnd('/') + "/ws")
                .header("Sec-WebSocket-Protocol", "kithwire, kithwire-token.$token")
                .build()
        return openSocket(request, SocketListener(incoming)).also { socket = it }
    }

    /** Hands frames over until the socket fails (thrown) or the attempt is superseded (returns). */
    private suspend fun pump(
        current: Int,
        incoming: ReceiveChannel<Result<SocketInput>>,
        established: () -> Unit,
    ) {
        for (item in incoming) {
            if (current != generation.get()) return
            val input = item.getOrThrow()
            // Decoding reads no transport state, so it does not hold the monitor either.
            val decoded = (input as? SocketInput.Frame)?.let { ServerFrameDecoder.decode(it.text) }
            change {
                if (current != generation.get()) return
                if (input is SocketInput.Recovery)
                    callbacks.post { onRecoveryHint(input.channelId) }
                if (decoded != null) accept(current, decoded, established)
            }
        }
    }

    /** Applies one decoded frame and queues what the host hears of it; the monitor is held. */
    private fun accept(current: Int, decoded: FrameDecoding, established: () -> Unit) {
        val frame =
            when (decoded) {
                is FrameDecoding.Frame -> decoded.frame
                is FrameDecoding.Unknown ->
                    return callbacks.post {
                        onFrameError(KithwireException(5000, "Unknown frame type ${decoded.type}"))
                    }
                is FrameDecoding.Invalid ->
                    return callbacks.post { onFrameError(KithwireException(5000, decoded.detail)) }
            }
        if (frame.type == ServerFrameType.ConnectionEstablished) {
            established()
            transition(ConnectionEvent.open)
        }
        if (frame.type == ServerFrameType.Error && frame.payload.long("code") == 4001L)
            throw KithwireException(4001, "Authentication failed")
        callbacks.post { handOver(current, frame) }
    }

    /**
     * Gives the host one frame, outside the monitor. A frame of a superseded connection is dropped;
     * one that [disconnect] on another thread overtakes after this check is still handed over.
     */
    private fun handOver(current: Int, frame: ServerFrame) {
        if (current != generation.get()) return
        try {
            onServerFrame(frame)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            onFrameError(e)
        }
    }

    /**
     * Reports a failed attempt and decides what follows. The error handler may disconnect, so the
     * decision waits until the host has heard the error, however long the callbacks ahead of it on
     * another thread take.
     */
    private suspend fun afterFailure(current: Int, failure: Throwable, mayRefresh: Boolean): Next {
        val unauthorized = failure is KithwireException && failure.code == 4001
        val heard = CompletableDeferred<Unit>()
        change {
            if (current != generation.get()) return Next.Stop
            if (unauthorized && mayRefresh) {
                transition(ConnectionEvent.refresh)
                return Next.Refresh
            }
            callbacks.post {
                try {
                    onError(failure)
                } finally {
                    heard.complete(Unit)
                }
            }
        }
        heard.await()
        return change {
            if (current != generation.get()) return Next.Stop
            if (unauthorized) {
                loop = null
                transition(ConnectionEvent.authRejected)
                Next.Stop
            } else {
                transition(ConnectionEvent.drop)
                Next.Backoff
            }
        }
    }

    @Synchronized
    fun send(frame: JsonElement) {
        ProtocolValidation.validate(frame)
        if (state.value != ConnectionState.connected || socket?.send(frame.toString()) != true)
            throw KithwireException(0, "Not connected")
    }

    /** Whether a connect loop is alive (connecting, connected or waiting to reconnect). */
    internal val isRunning
        @Synchronized get() = loop != null

    @Synchronized
    fun reconnect() {
        socket?.cancel()
    }

    fun unauthorized() {
        change {
            stop()
            transition(ConnectionEvent.authRejected)
        }
    }

    fun disconnect() {
        change {
            stop()
            transition(ConnectionEvent.disconnect)
        }
    }

    private fun stop() {
        generation.incrementAndGet()
        loop?.cancel()
        loop = null
        socket?.close(1000, "Disconnect")
        socket = null
    }

    /**
     * The only way the state changes: through the connection state table, with the monitor held.
     * The host hears of it once the monitor is released.
     */
    private fun transition(event: ConnectionEvent) {
        val value = nextConnectionState(mutableState.value, event)
        if (mutableState.value != value) {
            mutableState.value = value
            callbacks.post { onState(value) }
        }
    }
}
