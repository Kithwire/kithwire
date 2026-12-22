package io.github.kithwire.chat

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import org.junit.Assert.assertEquals
import org.junit.Test

class RestRequestTest {
    @Test
    fun removeParticipantEncodesTheUserIdAsOnePathSegment() = runBlocking {
        TestGateway { MockResponse().setResponseCode(204) }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.removeParticipant("channel", "a+b@x.com/ c")
                    assertEquals(
                        "/channels/channel/participants/a+b@x.com%2F%20c",
                        gateway.requests.single().requestUrl!!.encodedPath,
                    )
                } finally {
                    client.close()
                }
            }
    }

    private val channel = "aaaaaaaa-0000-4000-8000-000000000001"

    /** History [userId]'s recent session at [baseUrl] cached, when one is named. */
    private fun cachedStorage(baseUrl: String? = null, userId: String = "fixture-user") =
        MemoryStorage().also {
            if (baseUrl != null)
                SessionRecord.write(
                    it,
                    storageScope(baseUrl, null, userId),
                    System.currentTimeMillis(),
                )
            MessageCache(it).save(channel, listOf(Message.fromWire(wireMessage(channel, 1))))
        }

    @Test
    fun successfulResponsesThatAreNotMessagePagesFailAndKeepCachedHistory() = runBlocking {
        for (body in listOf("<html>Captive portal</html>", """{"has_more":false}""")) {
            TestGateway { MockResponse().setBody(body) }
                .use { gateway ->
                    val storage = cachedStorage()
                    val client = KithwireChatClient(gateway.url, storage = storage) { "token" }
                    try {
                        val failure = runCatching { client.getMessages(channel) }.exceptionOrNull()
                        assertEquals(body, 5000, (failure as KithwireException).code)
                        assertEquals(listOf(1L), client.messages(channel).value.map { it.id })
                        assertEquals(listOf(1L), MessageCache(storage).load(channel).map { it.id })
                    } finally {
                        client.close()
                    }
                }
        }
    }

    @Test
    fun recoveryRefreshAnsweredByACaptivePortalKeepsHistory() = runBlocking {
        TestGateway { MockResponse().setBody("<html>Captive portal</html>") }
            .use { gateway ->
                val storage = cachedStorage(gateway.url)
                val client = KithwireChatClient(gateway.url, storage = storage) { "token" }
                client.recoveryRetryDelayMs = 10
                try {
                    client.messages(channel)
                    client.connect("fixture-user")
                    gateway.nextSocket().close(1011, "sync:$channel")
                    awaitCondition {
                        gateway.requests.size >= 2 || client.messages(channel).value.isEmpty()
                    }
                    assertEquals(listOf(1L), client.messages(channel).value.map { it.id })
                    assertEquals(listOf(1L), MessageCache(storage).load(channel).map { it.id })
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun invalidCallerInputFailsWithProtocolCode4000() = runBlocking {
        val client = KithwireChatClient("http://127.0.0.1") { "token" }
        try {
            val failures =
                listOf(
                    runCatching { client.sendCardAction(channel, 1, "a".repeat(65)) },
                    runCatching {
                        client.streamMessage(channel, "not-a-uuid", StreamKind.text, "")
                    },
                    runCatching {
                        client.upload(channel, "notes.exe", "text/plain", byteArrayOf(1))
                    },
                    runCatching { client.updateMessage(channel, 1, "x".repeat(5001)) },
                    runCatching {
                        client.sendMessage(channel, "hi", clientMsgId = "not-a-uuid").result.await()
                    },
                )
            assertEquals(
                List(failures.size) { 4000 },
                failures.map { (it.exceptionOrNull() as? KithwireException)?.code },
            )
        } finally {
            client.close()
        }
    }
}
