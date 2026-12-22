package io.github.kithwire.chat

import java.io.File
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class GatewayTest {
    @Test
    fun realGatewayLifecycle() = runBlocking {
        val file = File(System.getenv("KITHWIRE_TEST_SEED") ?: "missing-local-seed.json")
        assumeTrue("Run pnpm seed to enable gateway integration tests", file.exists())
        val seed = kithwireJson.parseToJsonElement(file.readText())
        val users = seed.array("users")
        val alice = KithwireChatClient(seed.str("gatewayUrl")) { users[0].str("token") }
        val bob = KithwireChatClient(seed.str("gatewayUrl")) { users[1].str("token") }
        // An un-jittered one-second reconnect wait keeps Bob offline while Alice sends.
        bob.transport.newBackoff = { unjitteredBackoff(1000) }
        try {
            val channel =
                alice.createChannel(
                    "native-test",
                    listOf(
                        obj("user_id" to "alice", "role" to "member"),
                        obj("user_id" to "bob", "role" to "member"),
                    ),
                )
            alice.connect("alice")
            bob.connect("bob")
            val events = CopyOnWriteArrayList<ChatEvent>()
            val observation = launch { bob.events.collect { events.add(it) } }
            try {
                val pending =
                    alice.sendMessage(channel.id, "Kotlin integration ${UUID.randomUUID()}")
                assertEquals(SendingStatus.pending, pending.localMessage.sendingStatus)
                val sent = pending.result.await()
                assertTrue(sent.id > 0)
                await { bob.messages(channel.id).value.any { it.id == sent.id } }
                val duplicate =
                    alice
                        .sendMessage(channel.id, sent.content, clientMsgId = sent.clientMsgId)
                        .result
                        .await()
                assertEquals(sent.id, duplicate.id)
                alice.updateMessage(channel.id, sent.id, "Edited from Kotlin")
                await {
                    bob.messages(channel.id).value.any {
                        it.id == sent.id && it.content == "Edited from Kotlin"
                    }
                }
                alice.startTyping(channel.id)
                await { events.any { it.type == "typing.update" && it.payload.flag("is_typing") } }
                alice.stopTyping(channel.id)
                alice.markAsRead(channel.id, sent.id)
                await {
                    events.any {
                        it.type == "read.updated" && it.payload.long("last_read_msg_id") == sent.id
                    }
                }
                val stream = UUID.randomUUID().toString()
                alice.streamMessage(channel.id, stream, StreamKind.text, "working")
                await {
                    bob.messages(channel.id).value.any { it.clientMsgId == stream && it.isStream }
                }
                alice.streamMessage(channel.id, stream, StreamKind.reasoning, "checking")
                val final =
                    alice.sendMessage(channel.id, "finished", clientMsgId = stream).result.await()
                await { bob.messages(channel.id).value.any { it.id == final.id && !it.isStream } }
                assertEquals(1, bob.messages(channel.id).value.count { it.clientMsgId == stream })
                val cancelled = UUID.randomUUID().toString()
                alice.streamMessage(channel.id, cancelled, StreamKind.text, "cancel me")
                await { bob.messages(channel.id).value.any { it.clientMsgId == cancelled } }
                alice.endStream(channel.id, cancelled, StreamEndStatus.cancelled)
                await { bob.messages(channel.id).value.none { it.clientMsgId == cancelled } }
                val card =
                    alice
                        .sendMessage(channel.id, "Approve?", type = "custom", customType = "action")
                        .result
                        .await()
                bob.sendCardAction(channel.id, card.id, "approve")
                await {
                    alice
                        .messages(channel.id)
                        .value
                        .firstOrNull { it.id == card.id }
                        ?.metadata
                        ?.array("_actions")
                        ?.size == 1
                }
                val upload =
                    alice.upload(
                        channel.id,
                        "native.pdf",
                        "application/pdf",
                        "%PDF-1.4\nnative integration".toByteArray(),
                    )
                assertEquals(1, upload.attachments.size)
                val downloaded =
                    withContext(Dispatchers.IO) {
                        java.net.URL(upload.attachments[0].url).readText()
                    }
                assertTrue(downloaded.contains("native integration"))
                bob.transport.reconnect()
                await { bob.connectionState.value == ConnectionState.reconnecting }
                val queued = bob.sendMessage(channel.id, "queued during reconnect")
                val missed = alice.sendMessage(channel.id, "offline catchup").result.await()
                assertTrue(queued.result.await().id > 0)
                await { bob.messages(channel.id).value.any { it.id == missed.id } }
                alice.deleteMessage(channel.id, sent.id)
                await { bob.messages(channel.id).value.none { it.id == sent.id } }
            } finally {
                observation.cancel()
            }
            val bad = KithwireChatClient(seed.str("gatewayUrl")) { "invalid" }
            try {
                bad.connect("invalid")
                fail("Bad token connected")
            } catch (e: KithwireException) {
                assertEquals(4001, e.code)
            } finally {
                bad.close()
            }
        } finally {
            alice.close()
            bob.close()
        }
    }

    private suspend fun await(condition: () -> Boolean) {
        val caller = Throwable()
        try {
            withTimeout(8000) { while (!condition()) delay(20) }
        } catch (e: TimeoutCancellationException) {
            throw AssertionError("Gateway event timed out", caller)
        }
    }
}
