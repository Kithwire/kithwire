package io.github.kithwire.chat

import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.serialization.json.JsonElement
import okhttp3.Request
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString

/** An in-process WebSocket for transport tests; [accepts] decides whether each send succeeds. */
internal class ScriptedSocket(
    private val listener: WebSocketListener,
    private val accepts: () -> Boolean = { true },
) : WebSocket {
    val sent = CopyOnWriteArrayList<JsonElement>()

    override fun request() = Request.Builder().url("http://127.0.0.1/ws").build()

    override fun queueSize() = 0L

    override fun send(text: String) =
        accepts().also { if (it) sent.add(kithwireJson.parseToJsonElement(text)) }

    override fun send(bytes: ByteString) = false

    override fun close(code: Int, reason: String?) = true

    override fun cancel() {}

    fun receive(frame: JsonElement) = receive(frame.toString())

    fun receive(text: String) = listener.onMessage(this, text)

    /** The connection drops, as OkHttp reports a network failure. */
    fun fail() = listener.onFailure(this, java.io.IOException("Connection dropped"), null)

    companion object {
        /**
         * Makes [client] open scripted sockets that are established at once (unless not
         * [establish]) and have already received [preload] when the client starts reading them.
         */
        fun install(
            client: KithwireChatClient,
            preload: List<JsonElement> = emptyList(),
            accepts: () -> Boolean = { true },
            establish: Boolean = true,
        ): List<ScriptedSocket> {
            val sockets = CopyOnWriteArrayList<ScriptedSocket>()
            client.transport.openSocket = { _, listener ->
                ScriptedSocket(listener, accepts).also { socket ->
                    sockets.add(socket)
                    if (establish) socket.receive(established())
                    preload.forEach(socket::receive)
                }
            }
            return sockets
        }
    }
}
