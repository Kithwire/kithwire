package io.github.kithwire.chat

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import okhttp3.mockwebserver.MockResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class KithwirePushTest {
    @Test
    fun readsEveryPushAsTheOtherSdksDo() {
        val vectors =
            kithwireJson
                .parseToJsonElement(
                    requireNotNull(javaClass.getResource("/fixtures.json")).readText()
                )
                .array("pushes")
        assertEquals(12, vectors.size)
        for (vector in vectors) {
            val name = vector.str("name")
            val push = KithwirePush.from(mapOf("kithwire" to vector.str("kithwire")))
            val expected = vector.jsonObject.getValue("expected")
            if (expected is JsonNull) assertNull(name, push)
            else assertEquals(name, expectedPush(expected.jsonObject), push)
        }
    }

    private fun expectedPush(wire: JsonObject) =
        KithwirePush(
            type = wire.str("type"),
            applicationId = wire.str("applicationId"),
            userId = wire.str("userId"),
            title = wire.str("title"),
            body = wire.str("body"),
            channelId = wire.str("channelId").ifEmpty { null },
            messageId = wire["messageId"]?.toString()?.toLong(),
            senderId = wire.str("senderId").ifEmpty { null },
        )

    @Test
    fun aPushFromElsewhereIsNotKithwires() {
        assertNull(KithwirePush.from(emptyMap()))
        assertNull(KithwirePush.from(mapOf("campaign" to "{}")))
    }

    @Test
    fun registersAndUnregistersTheDeviceWithTheTokenInTheBody() = runBlocking {
        TestGateway { MockResponse().setBody("""{"ok":true}""") }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.registerPushDevice("device-1")
                    client.unregisterPushDevice("device-1")
                } finally {
                    client.close()
                }
                assertEquals(
                    listOf(
                        "POST /push/devices" to obj("token" to "device-1", "platform" to "android"),
                        "POST /push/devices/unregister" to obj("token" to "device-1"),
                    ),
                    gateway.requests.map {
                        "${it.method} ${it.path}" to
                            kithwireJson.parseToJsonElement(it.body.readUtf8())
                    },
                )
            }
    }
}
