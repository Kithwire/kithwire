package io.github.kithwire.chat

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class WireIdTest {
    private fun decodes(id: JsonPrimitive) =
        ServerFrameDecoder.decode(
            obj("type" to "message.deleted", "channel_id" to "c", "id" to id),
            channelScoped = true,
        ) is FrameDecoding.Frame

    @Test
    fun idsAreExactlyWhatTheGatewayEmits() {
        val accepted =
            listOf(
                JsonPrimitive(1),
                JsonPrimitive(9007199254740991L),
                JsonPrimitive("1"),
                JsonPrimitive("999999999999999"),
            )
        val refused =
            listOf(
                JsonPrimitive(0),
                JsonPrimitive(-3),
                JsonPrimitive(9007199254740992L),
                JsonPrimitive(1.5),
                JsonPrimitive("0"),
                JsonPrimitive("007"),
                JsonPrimitive("+7"),
                JsonPrimitive("1e3"),
                JsonPrimitive("9007199254740991"),
                JsonPrimitive(true),
            )
        assertEquals(accepted.map { true }, accepted.map(::decodes))
        assertEquals(refused.map { false }, refused.map(::decodes))
    }

    @Test
    fun aRestPageWithAnIdTheGatewayNeverSendsIsRefused() {
        val page =
            obj(
                "messages" to
                    listOf(JsonObject(wireMessage("c", 1) + ("id" to JsonPrimitive("007"))))
            )
        val failure = assertThrows(KithwireException::class.java) { MessagePage.fromWire(page) }
        assertEquals(5000, failure.code)
    }
}
