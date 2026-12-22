package io.github.kithwire.uikit

import android.os.Looper
import io.github.kithwire.chat.*
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The channel screen's model against a scripted gateway, as the identity changes under it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ChannelViewModelTest {
    private val channel = "11111111-1111-4111-8111-111111111111"
    private val sockets = CopyOnWriteArrayList<WebSocket>()
    /** Set, the channel GET waits for it to open; [channelAsked] opens once the GET arrived. */
    @Volatile private var channelHeld: CountDownLatch? = null
    private val channelAsked = CountDownLatch(1)
    /** Opens once a second channel GET arrived. */
    private val secondAsked = CountDownLatch(1)
    private val uploads = java.util.concurrent.atomic.AtomicInteger()
    @Volatile private var channelParticipants = listOf("alice" to false, "bob" to false)
    /** Set, the channel GET fails. */
    @Volatile private var channelFails = false
    @Volatile private var interruptChannel = false
    private val server =
        MockWebServer().apply {
            dispatcher =
                object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse {
                        val path = request.requestUrl!!.encodedPath
                        return when {
                            path == "/ws" -> MockResponse().withWebSocketUpgrade(listener)
                            path.endsWith("/read") -> json(obj("receipts" to emptyList<Any>()))
                            path.endsWith("/messages") ->
                                json(obj("messages" to emptyList<Any>(), "has_more" to false))
                            path.endsWith("/uploads") -> {
                                uploads.incrementAndGet()
                                MockResponse().setResponseCode(500)
                            }
                            interruptChannel ->
                                MockResponse()
                                    .setBody("truncated")
                                    .setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY)
                            channelFails -> MockResponse().setResponseCode(500)
                            else -> {
                                // Each GET answers what the channel was when it arrived, once the
                                // latch set then opens.
                                val held = channelHeld
                                val snapshot = channelParticipants
                                if (channelAsked.count == 0L) secondAsked.countDown()
                                channelAsked.countDown()
                                held?.await(5, TimeUnit.SECONDS)
                                json(
                                    obj(
                                        "id" to channel,
                                        "type" to "group",
                                        "status" to "active",
                                        "metadata" to obj("name" to "Room"),
                                        "participants" to
                                            snapshot.map { (user, agent) ->
                                                channelMember(user, agent)
                                            },
                                    )
                                )
                            }
                        }
                    }
                }
            start()
        }
    private val listener =
        object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                sockets.add(webSocket)
                webSocket.send(
                    obj(
                            "type" to "connection.established",
                            "user_id" to "fixture",
                            "connected_at" to "2026-10-05T00:00:00Z",
                        )
                        .toString()
                )
            }
        }
    private val client = KithwireChatClient(server.url("/").toString()) { "token" }

    @After
    fun stop() {
        client.close()
        sockets.forEach { it.close(1000, "Test complete") }
        server.shutdown()
    }

    private fun json(body: JsonObject) = MockResponse().setBody(body.toString())

    private fun channelMember(user: String, agent: Boolean) =
        JsonObject(
            participant(user, agent) + obj("nickname" to user.replaceFirstChar { it.uppercase() })
        )

    private fun participant(user: String, agent: Boolean = false) =
        obj(
            "user_id" to user,
            "role" to "member",
            "metadata" to obj("agent" to agent),
            "joined_at" to "2026-10-05T00:00:00Z",
        )

    /** Runs the main looper until [condition] holds; fails after five seconds. */
    private fun until(condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 5000
        while (!condition()) {
            check(System.currentTimeMillis() < deadline) { "Condition not met in time" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
    }

    private fun push(frame: JsonObject) = check(sockets.last().send(frame.toString()))

    private fun message(id: Long, sender: String) =
        obj(
            "type" to "message.new",
            "channel_id" to channel,
            "id" to id,
            "sender_id" to sender,
            "msg_type" to "text",
            "content" to "from $sender",
            "metadata" to obj(),
            "client_msg_id" to java.util.UUID.randomUUID().toString(),
            "created_at" to "2026-10-05T00:00:00Z",
        )

    @Test
    fun theScreenLeavesThePreviousIdentitysTimelineAndStateWhenAnotherSignsIn() {
        runBlocking { client.connect("alice") }
        val model = ChannelViewModel(client, channel)
        until { !model.loading.value }
        push(message(1, "bob"))
        push(
            obj(
                "type" to "typing.update",
                "channel_id" to channel,
                "user_id" to "bob",
                "is_typing" to true,
            )
        )
        until { model.messages.value.any { it.id == 1L } && model.typing.value.isNotEmpty() }
        runBlocking { client.connect("bob") }
        until { model.messages.value.isEmpty() && model.typing.value.isEmpty() }
        // And it follows the new identity's timeline from then on.
        push(message(2, "alice"))
        until { model.messages.value.map { it.id } == listOf(2L) }
    }

    @Test
    fun theAgentSetFollowsParticipantsJoiningChangingAndLeaving() {
        runBlocking { client.connect("alice") }
        val model = ChannelViewModel(client, channel)
        until { !model.loading.value }
        assertEquals(emptySet<String>(), model.agentIds.value)
        push(
            obj("type" to "participant.joined", "channel_id" to channel) +
                participantFields("eve", true)
        )
        until { model.agentIds.value == setOf("eve") }
        push(
            obj("type" to "participant.updated", "channel_id" to channel) +
                participantFields("bob", true)
        )
        until { model.agentIds.value == setOf("eve", "bob") }
        push(obj("type" to "participant.left", "channel_id" to channel, "user_id" to "eve"))
        until { model.agentIds.value == setOf("bob") }
        assertTrue(model.participants.value.none { it.userId == "eve" })
    }

    @Test
    fun anAgentUpdateWhileTheChannelLoadsSurvivesTheOlderSnapshot() {
        runBlocking { client.connect("alice") }
        val release = CountDownLatch(1).also { channelHeld = it }
        val model = ChannelViewModel(client, channel)
        channelAsked.await(5, TimeUnit.SECONDS)
        push(
            obj("type" to "participant.updated", "channel_id" to channel) +
                participantFields("bob", true)
        )
        until { model.agentIds.value == setOf("bob") }
        release.countDown()
        until { !model.loading.value }
        assertEquals(setOf("bob"), model.agentIds.value)
        assertEquals("Bob", model.participants.value.single { it.userId == "bob" }.nickname)
    }

    @Test
    fun anAgentWhoLeftWhileTheChannelLoadsIsNotRestoredByTheOlderSnapshot() {
        channelParticipants = listOf("alice" to false, "eve" to true)
        runBlocking { client.connect("alice") }
        val release = CountDownLatch(1).also { channelHeld = it }
        val model = ChannelViewModel(client, channel)
        channelAsked.await(5, TimeUnit.SECONDS)
        push(obj("type" to "participant.left", "channel_id" to channel, "user_id" to "eve"))
        push(
            obj("type" to "participant.joined", "channel_id" to channel) +
                participantFields("carol", false)
        )
        // Frames are handled in order: once carol shows, eve's leaving was handled.
        until { model.participants.value.any { it.userId == "carol" } }
        release.countDown()
        until { !model.loading.value }
        assertEquals(emptySet<String>(), model.agentIds.value)
        assertEquals(setOf("alice", "carol"), model.participants.value.map { it.userId }.toSet())
    }

    @Test
    fun anAgentUpdateSurvivesTwoOverlappingChannelReads() {
        runBlocking { client.connect("alice") }
        val releaseFirst = CountDownLatch(1).also { channelHeld = it }
        val model = ChannelViewModel(client, channel)
        until { channelAsked.count == 0L }
        channelHeld = null
        model.reload()
        until { secondAsked.count == 0L && !model.loading.value }
        push(
            obj("type" to "participant.updated", "channel_id" to channel) +
                participantFields("bob", true)
        )
        until { model.agentIds.value == setOf("bob") }
        // The first read answers last, with its older snapshot.
        val before = server.requestCount
        releaseFirst.countDown()
        until { server.requestCount >= before + 2 && !model.loading.value }
        assertEquals(setOf("bob"), model.agentIds.value)
    }

    @Test
    fun anOlderChannelReadNeverReplacesANewerOneThatAnsweredFirst() {
        runBlocking { client.connect("alice") }
        val releaseFirst = CountDownLatch(1).also { channelHeld = it }
        val model = ChannelViewModel(client, channel)
        until { channelAsked.count == 0L }
        channelHeld = null
        // bob became an Agent; no event says so, only the newer read.
        channelParticipants = listOf("alice" to false, "bob" to true)
        model.reload()
        until { secondAsked.count == 0L && model.agentIds.value == setOf("bob") }
        val before = server.requestCount
        releaseFirst.countDown()
        until { server.requestCount >= before + 2 && !model.loading.value }
        assertEquals(setOf("bob"), model.agentIds.value)
    }

    @Test
    fun reconnectRetriesTheInterruptedChannelReadAndKeepsUnrelatedErrors() {
        interruptChannel = true
        val model = ChannelViewModel(client, channel)
        until { !model.loading.value }
        assertEquals(ChannelViewModel.Read.CHANNEL, model.interruptedRead.value)
        assertNull(model.error.value)
        model.error.value = "Could not open attachment"
        interruptChannel = false
        runBlocking { client.connect("alice") }
        until { model.title.value == "Room" && !model.loading.value }
        assertNull(model.interruptedRead.value)
        assertEquals("Could not open attachment", model.error.value)
    }

    @Test
    fun aSecondInterruptionRemainsRetryableUntilTheReadSucceeds() {
        interruptChannel = true
        val model = ChannelViewModel(client, channel)
        until { !model.loading.value }
        val before = server.requestCount
        runBlocking { client.connect("alice") }
        until { server.requestCount >= before + 2 && !model.loading.value }
        assertEquals(ChannelViewModel.Read.CHANNEL, model.interruptedRead.value)
        interruptChannel = false
        model.retryInterruptedRead()
        until { model.title.value == "Room" && !model.loading.value }
        assertNull(model.interruptedRead.value)
    }

    @Test
    fun aRetryOnlyClearsTheFailureOfTheMessageBeingRetried() {
        runBlocking { client.connect("alice") }
        val model = ChannelViewModel(client, channel)
        until { !model.loading.value }
        val failed = model.send("")
        until {
            failed.isCompleted &&
                model.messages.value.any { it.sendingStatus == SendingStatus.failed }
        }
        val row = model.messages.value.single()
        assertEquals(row.clientMsgId, model.sendFailure.value?.clientMsgId)
        model.error.value = "Could not open attachment"
        val retry = model.retry(row.copy(content = "Try again"))
        until { model.messages.value.any { it.sendingStatus == SendingStatus.pending } }
        assertNull(model.sendFailure.value)
        assertEquals("Could not open attachment", model.error.value)
        retry.cancel()
    }

    @Test
    fun reconnectDoesNotRetryHttpFailures() {
        channelFails = true
        val model = ChannelViewModel(client, channel)
        until { !model.loading.value }
        assertTrue(model.error.value != null)
        assertNull(model.interruptedRead.value)
        channelFails = false
        runBlocking { client.connect("alice") }
        until { model.viewer.value == "alice" }
        assertEquals("Channel", model.title.value)
        assertTrue(model.error.value != null)
    }

    @Test
    fun anIdentityResetClearsTheTitleWhenTheNextIdentitysReadFails() {
        runBlocking { client.connect("alice") }
        val model = ChannelViewModel(client, channel)
        until { model.title.value == "Room" && !model.loading.value }
        channelFails = true
        runBlocking { client.connect("bob") }
        until { model.identityEpoch.value == client.identityEpoch && !model.loading.value }
        assertEquals("Channel", model.title.value)
    }

    @Test
    fun aScreenMadeBeforeTheFirstSignInReadsAsTheUserWhoSignsIn() {
        val model = ChannelViewModel(client, channel)
        assertEquals("", model.viewer.value)
        runBlocking { client.connect("alice") }
        push(message(1, "bob"))
        until { model.messages.value.any { it.id == 1L } }
        assertEquals("alice", model.viewer.value)
    }

    @Test
    fun aFailedUploadRetriedAfterAnotherIdentitySignedInIsNotUploadedAsThem() {
        runBlocking { client.connect("alice") }
        val model = ChannelViewModel(client, channel)
        until { !model.loading.value }
        model.upload("a.pdf", "application/pdf", byteArrayOf(1))
        until { model.uploadError.value != null }
        assertEquals(1, uploads.get())
        // Bob signs in; the screen has not heard of it yet when the retry is asked for.
        runBlocking { client.connect("bob") }
        model.retryUpload()
        assertNull(model.uploadName.value)
        until { model.identityEpoch.value == client.identityEpoch && !model.loading.value }
        assertEquals(1, uploads.get())
    }

    private fun participantFields(user: String, agent: Boolean) = participant(user, agent)

    private operator fun JsonObject.plus(other: JsonObject) = JsonObject(this.toMap() + other)
}
