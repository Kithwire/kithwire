package io.github.kithwire.chat

import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TransportStateTest {
    @Test
    fun aFailedFirstConnectReconnectsAndAProviderRefusalStopsForGood() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val calls = AtomicInteger()
        val transport =
            WebSocketTransport(
                HttpClient("http://127.0.0.1", OkHttpClient()) {
                    if (calls.incrementAndGet() == 1) throw IOException("Provider offline")
                    throw KithwireException(4001, "Session denied")
                },
                scope,
            )
        transport.newBackoff = { Backoff(0) }
        val states = CopyOnWriteArrayList<ConnectionState>()
        transport.onState = states::add
        try {
            transport.connect()
            // The state changes before its callback runs, so wait for the callback.
            awaitCondition { states.lastOrNull() == ConnectionState.unauthorized }
            assertEquals(
                listOf(
                    ConnectionState.connecting,
                    ConnectionState.reconnecting,
                    ConnectionState.unauthorized,
                ),
                states.toList(),
            )
            assertFalse(transport.isRunning)
            assertEquals(2, calls.get())
            // Every change is a row of the table.
            val pairs = (listOf(ConnectionState.disconnected) + states).zipWithNext()
            assertTrue(
                pairs.all { (from, to) ->
                    ConnectionEvent.entries.any { nextConnectionState(from, it) == to }
                }
            )
        } finally {
            transport.disconnect()
            scope.cancel()
        }
    }
}
