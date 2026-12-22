package io.github.kithwire.chat

import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Test

/** core conformance/fuzz-corpus.json: every entry reaches the TypeScript decoder's verdict. */
class FuzzCorpusTest {
    private val entries =
        kithwireJson
            .parseToJsonElement(
                requireNotNull(javaClass.getResource("/fuzz-corpus.json")).readText()
            )
            .array("entries")
            .map { it as JsonObject }

    private fun verdict(raw: String): String =
        when (val decoded = ServerFrameDecoder.decode(raw)) {
            is FrameDecoding.Frame -> "accept ${decoded.frame.type.wire}"
            is FrameDecoding.Unknown -> "reject unknown_type"
            is FrameDecoding.Invalid -> "reject ${decoded.reason.wire}"
        }

    @Test
    fun everyEntryReachesTheTypeScriptVerdict() {
        val expected =
            entries.map {
                it.str("name") to
                    if (it.str("expect") == "accept") "accept ${it.str("frameType")}"
                    else "reject ${it.str("reason")}"
            }
        val actual = entries.map { it.str("name") to verdict(it.str("raw")) }
        assertEquals(404, entries.size)
        assertEquals(
            emptyList<String>(),
            expected
                .zip(actual)
                .filter { (e, a) -> e != a }
                .map { (e, a) -> "${e.first}: expected ${e.second}, got ${a.second}" },
        )
    }

    @Test
    fun everyRefusedEntryIsReportedOnAnOpenSocket() = runBlocking {
        val refused = entries.filter { it.str("expect") == "reject" }.map { it.str("raw") }
        val client = KithwireChatClient("http://127.0.0.1") { "token" }
        val errors = CopyOnWriteArrayList<ChatEvent>()
        val observing =
            launch(start = CoroutineStart.UNDISPATCHED) {
                client.events.collect { if (it.type == "error") errors.add(it) }
            }
        try {
            val sockets = ScriptedSocket.install(client)
            client.connect("alice")
            refused.forEach { sockets.single().receive(it) }
            awaitCondition { errors.size == refused.size }
            assertEquals(1, sockets.size)
            assertEquals(ConnectionState.connected, client.connectionState.value)
        } finally {
            observing.cancelAndJoin()
            client.close()
        }
    }
}
