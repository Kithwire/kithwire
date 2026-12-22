package io.github.kithwire.chat

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class EventsTest {
    private fun stream(type: String, field: String, value: String) =
        ChatEvent(
            type,
            obj("channel_id" to "c", "stream_id" to "s", "sender_id" to "agent", field to value),
        )

    @Test
    fun streamEventsOfAnUnknownKindOrStatusAreSkippedAndTheFlowContinues() = runBlocking {
        val updates =
            flowOf(
                    stream("stream.updated", "kind", "video"),
                    stream("stream.updated", "kind", "text"),
                )
                .streamUpdates()
                .toList()
        assertEquals(listOf(StreamKind.text), updates.map { it.kind })
        val endings =
            flowOf(
                    stream("stream.ended", "status", "paused"),
                    stream("stream.ended", "status", "failed"),
                )
                .streamEndings()
                .toList()
        assertEquals(listOf(StreamEndStatus.failed), endings.map { it.status })
    }

    @Test
    fun channelCapabilitiesOutsideClientActionsFailTheRead() {
        val channel =
            Channel.fromWire(
                obj("id" to "c", "my_capabilities" to listOf("message.send", "member.leave"))
            )
        assertEquals(listOf("message.send", "member.leave"), channel.myCapabilities)
        for (bad in listOf<Any>("message.pin", 1, obj())) assertEquals(
            5000,
            assertThrows(KithwireException::class.java) {
                    Channel.fromWire(
                        obj("id" to "c", "my_capabilities" to listOf("message.send", bad))
                    )
                }
                .code,
        )
    }

    @Test
    fun aNullCustomTypeIsAbsent() {
        val message =
            Message.fromWire(JsonObject(wireMessage("c", 1) + ("custom_type" to JsonNull)))
        assertEquals(null, message.customType)
    }

    @Test
    fun participantChangesCarryTheStoredRowAndStartOffline() = runBlocking {
        val client = KithwireChatClient("http://127.0.0.1") { "token" }
        try {
            val sockets = ScriptedSocket.install(client)
            client.connect("alice")
            val joined =
                async(start = CoroutineStart.UNDISPATCHED) { client.participantJoins.first() }
            val updated =
                async(start = CoroutineStart.UNDISPATCHED) { client.participantUpdates.first() }
            fun row(type: String, role: String) =
                obj(
                    "type" to type,
                    "channel_id" to "c",
                    "user_id" to "bob",
                    "role" to role,
                    "joined_at" to "2026-10-06T09:00:00Z",
                    "metadata" to obj("agent" to true),
                )
            sockets.single().receive(row("participant.joined", "member"))
            sockets.single().receive(row("participant.updated", "moderator"))
            assertEquals(
                ParticipantChange(
                    "c",
                    Participant(
                        "bob",
                        "member",
                        obj("agent" to true),
                        "2026-10-06T09:00:00Z",
                        false,
                    ),
                ),
                withTimeout(5000) { joined.await() },
            )
            val change = withTimeout(5000) { updated.await() }
            assertEquals("moderator", change.participant.role)
            assertEquals("2026-10-06T09:00:00Z", change.participant.joinedAt)
            assertEquals(true, change.participant.isAgent)
        } finally {
            client.close()
        }
    }
}
