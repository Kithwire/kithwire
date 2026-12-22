package io.github.kithwire.chat

import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

class HeartbeatTest {
    /**
     * Completes each WebSocket handshake, sends connection.established and then goes silent: it
     * never reads again, so pings are never answered (a half-open connection).
     */
    private class SilentGateway : AutoCloseable {
        private val server = ServerSocket(0)
        val sockets = CopyOnWriteArrayList<Socket>()
        val url = "http://127.0.0.1:${server.localPort}"

        init {
            thread(isDaemon = true) {
                while (!server.isClosed) {
                    val socket = runCatching { server.accept() }.getOrNull() ?: break
                    sockets.add(socket)
                    handshake(socket)
                }
            }
        }

        private fun handshake(socket: Socket) {
            val reader = socket.getInputStream().bufferedReader()
            val key =
                generateSequence { reader.readLine() }
                    .takeWhile { it.isNotEmpty() }
                    .first { it.startsWith("Sec-WebSocket-Key:", ignoreCase = true) }
                    .substringAfter(':')
                    .trim()
            val accept =
                Base64.getEncoder()
                    .encodeToString(
                        MessageDigest.getInstance("SHA-1")
                            .digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray())
                    )
            val established = established().toString().toByteArray()
            socket.getOutputStream().apply {
                write(
                    ("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n" +
                            "Connection: Upgrade\r\nSec-WebSocket-Accept: $accept\r\n" +
                            "Sec-WebSocket-Protocol: kithwire\r\n\r\n")
                        .toByteArray()
                )
                write(byteArrayOf(0x81.toByte(), established.size.toByte()) + established)
                flush()
            }
        }

        override fun close() {
            server.close()
            sockets.forEach { it.close() }
        }
    }

    @Test
    fun aConnectionThatStopsAnsweringPingsIsReplaced() = runBlocking {
        SilentGateway().use { gateway ->
            val client = KithwireChatClient(gateway.url) { "token" }
            client.transport.pingIntervalMs = 100
            try {
                client.connect("alice")
                assertEquals(1, gateway.sockets.size)
                awaitCondition { gateway.sockets.size >= 2 }
            } finally {
                client.close()
            }
        }
    }
}
