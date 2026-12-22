package io.github.kithwire.chat

import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestCoroutineScheduler
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Test

class SyncContinuationTest {
    private val channel = "11111111-1111-4111-8111-111111111111"
    private val time = TestCoroutineScheduler()
    private val scope = CoroutineScope(SupervisorJob() + StandardTestDispatcher(time))
    private val http = HttpClient("http://127.0.0.1", OkHttpClient()) { "token" }
    private val transport =
        WebSocketTransport(http, scope).also { transport ->
            transport.openSocket = { _, listener ->
                ScriptedSocket(listener).also { it.receive(established()) }
            }
        }
    private val asked = CopyOnWriteArrayList<Long>()
    private val errors = CopyOnWriteArrayList<String?>()

    /** Answers every catch-up request with [page]; a fourth request ends the test's loop. */
    private fun coordinator(page: MessagePage) =
        RecoveryCoordinator(
            scope,
            http,
            transport,
            mutableMapOf(),
            { MessageCollection() },
            { _, after ->
                asked.add(after)
                check(asked.size < 4) { "Still asking" }
                page
            },
            { _, _ -> },
            { _, _ -> },
            errors::add,
        )

    private fun message(id: Long) = Message.fromWire(wireMessage(channel, id))

    @Test
    fun aPageThatDoesNotAdvanceEndsTheCatchUp() {
        transport.connect()
        time.advanceUntilIdle()
        val recovery = coordinator(MessagePage(listOf(message(5)), hasMore = true))
        recovery.onSyncPage(channel, listOf(message(5)), hasMore = true)
        time.advanceUntilIdle()
        assertEquals(listOf(5L), asked.toList())
        assertEquals(emptyList<String?>(), errors.toList())
        transport.disconnect()
    }

    @Test
    fun aSyncPageNotPastTheRequestedCursorAsksForNothingMore() {
        transport.connect()
        time.advanceUntilIdle()
        val lastSeen = mutableMapOf(channel to 10L)
        val recovery =
            RecoveryCoordinator(
                scope,
                http,
                transport,
                lastSeen,
                { MessageCollection() },
                { _, after ->
                    asked.add(after)
                    MessagePage(emptyList(), hasMore = false)
                },
                { _, _ -> },
                { _, _ -> },
                errors::add,
            )
        assertEquals(mapOf(channel to 10L), recovery.onConnected(emptyList()))
        recovery.onSyncPage(channel, listOf(message(3)), hasMore = true)
        time.advanceUntilIdle()
        assertEquals(emptyList<Long>(), asked.toList())
        transport.disconnect()
    }
}
