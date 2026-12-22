package io.github.kithwire.chat

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import okhttp3.mockwebserver.MockResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChannelListTest {
    private val channelA = "aaaaaaaa-0000-4000-8000-000000000001"
    private val channelB = "bbbbbbbb-0000-4000-8000-000000000002"
    private val channelC = "cccccccc-0000-4000-8000-000000000003"

    private fun wireChannelSummary(
        id: String,
        lastActivityAt: String = "2026-09-19T00:01:00.000Z",
        unreadCount: Int = 0,
        unreadCapped: Boolean = false,
        lastMessage: JsonObject? = null,
        lastReadMsgId: Long? = null,
        participantCount: Int = 2,
        name: String? = null,
    ): JsonObject =
        obj(
            "id" to id,
            "type" to "direct",
            "status" to "active",
            "metadata" to if (name != null) obj("name" to name) else obj(),
            "created_at" to "2026-09-19T00:00:00.000Z",
            "updated_at" to "2026-09-19T00:00:00.000Z",
            "participants" to
                listOf(
                    obj(
                        "user_id" to "bob",
                        "role" to "member",
                        "metadata" to obj(),
                        "joined_at" to "2026-09-19T00:00:00.000Z",
                        "is_online" to true,
                        "nickname" to "Bob",
                        "profile_url" to "https://cdn.example/bob.png",
                    ),
                    obj(
                        "user_id" to "alice",
                        "role" to "member",
                        "metadata" to obj(),
                        "joined_at" to "2026-09-19T00:00:00.000Z",
                        "is_online" to false,
                        "nickname" to "Alice",
                    ),
                ),
            "participant_count" to participantCount,
            "my_capabilities" to listOf("channel.read", "channel.list", "message.send"),
            "last_activity_at" to lastActivityAt,
            "last_message" to lastMessage,
            "last_read_msg_id" to lastReadMsgId,
            "unread_count" to unreadCount,
            "unread_count_capped" to unreadCapped,
        )

    @Test
    fun parsesChannelSummaryPageAndUnreadSummaryFromWire() {
        val rawPage =
            obj(
                "channels" to
                    listOf(
                        wireChannelSummary(
                            id = channelA,
                            lastActivityAt = "2026-09-19T00:05:00.000Z",
                            unreadCount = 99,
                            unreadCapped = true,
                            participantCount = 12,
                            lastReadMsgId = 40,
                            name = "Support",
                            lastMessage =
                                obj(
                                    "id" to 42,
                                    "channel_id" to channelA,
                                    "sender_id" to "bob",
                                    "type" to "file",
                                    "content" to null,
                                    "metadata" to obj(),
                                    "custom_type" to null,
                                    "client_msg_id" to "11111111-1111-4111-8111-111111111111",
                                    "parent_id" to null,
                                    "is_deleted" to false,
                                    "created_at" to "2026-09-19T00:05:00.000Z",
                                    "updated_at" to "2026-09-19T00:05:00.000Z",
                                    "sender" to obj("userId" to "bob", "nickname" to "Bob"),
                                    "attachments" to
                                        listOf(
                                            obj(
                                                "id" to 7,
                                                "storage_key" to "k",
                                                "file_name" to "invoice.pdf",
                                                "mime_type" to "application/pdf",
                                                "file_size" to 1024,
                                            )
                                        ),
                                ),
                        )
                    ),
                "next_cursor" to "abc123",
            )

        val page = ChannelListPage.fromWire(rawPage)
        assertEquals("abc123", page.nextCursor)
        assertEquals(1, page.channels.size)
        val ch = page.channels.single()
        assertEquals(channelA, ch.id)
        assertEquals(12, ch.participantCount)
        assertEquals("2026-09-19T00:05:00.000Z", ch.lastActivityAt)
        assertEquals(40L, ch.lastReadMsgId)
        assertEquals(99, ch.unreadCount)
        assertTrue(ch.unreadCountCapped)
        assertEquals("", ch.lastMessage?.content)
        assertEquals("invoice.pdf", ch.lastMessage?.attachments?.single()?.fileName)
        assertNull(ch.lastMessage?.attachments?.single()?.url)
        assertEquals("https://cdn.example/bob.png", ch.participants.first().profileUrl)
        assertEquals(listOf("channel.read", "channel.list", "message.send"), ch.myCapabilities)

        val unread =
            UnreadSummary.fromWire(
                obj("unread_channels" to 3, "unread_messages" to 17, "capped" to false)
            )
        assertEquals(UnreadSummary(3, 17, false), unread)
    }

    @Test
    fun rejectsMalformedChannelListAndUnreadPayloadsAndAppliesDefaults() {
        val badPage = runCatching { ChannelListPage.fromWire(obj("channels" to "bad")) }
        assertEquals(5000, (badPage.exceptionOrNull() as? KithwireException)?.code)

        val badCursor = runCatching {
            ChannelListPage.fromWire(obj("channels" to JsonArray(emptyList()), "next_cursor" to 42))
        }
        assertEquals(5000, (badCursor.exceptionOrNull() as? KithwireException)?.code)

        val badUnread = runCatching {
            UnreadSummary.fromWire(obj("unread_channels" to -1, "unread_messages" to 0))
        }
        assertEquals(5000, (badUnread.exceptionOrNull() as? KithwireException)?.code)

        val badCaps = runCatching {
            ChannelSummary.fromWire(
                obj(
                    "id" to channelA,
                    "type" to "direct",
                    "status" to "active",
                    "created_at" to "2026-09-19T00:00:00.000Z",
                    "updated_at" to "2026-09-19T00:00:00.000Z",
                    "my_capabilities" to listOf("bogus.action"),
                )
            )
        }
        assertEquals(5000, (badCaps.exceptionOrNull() as? KithwireException)?.code)

        val minimal =
            ChannelSummary.fromWire(
                obj(
                    "id" to channelB,
                    "type" to "direct",
                    "status" to "active",
                    "metadata" to obj(),
                    "created_at" to "2026-09-19T00:00:00.000Z",
                    "updated_at" to "2026-09-19T00:00:00.000Z",
                    "participants" to JsonArray(emptyList()),
                )
            )
        assertEquals("2026-09-19T00:00:00.000Z", minimal.lastActivityAt)
        assertEquals(0, minimal.participantCount)
        assertEquals(0, minimal.unreadCount)
        assertFalse(minimal.unreadCountCapped)
        assertNull(minimal.lastReadMsgId)

        // Strict validation of required/typed fields on ChannelSummary and UnreadSummary.
        val validBase =
            mapOf<String, Any?>(
                "id" to channelA,
                "type" to "direct",
                "status" to "active",
                "created_at" to "2026-09-19T00:00:00.000Z",
                "updated_at" to "2026-09-19T00:00:00.000Z",
            )
        fun withPatch(vararg patches: Pair<String, Any?>): JsonObject =
            obj(*(validBase + patches.toMap()).entries.map { it.key to it.value }.toTypedArray())

        val invalidSummaries =
            listOf(
                withPatch("id" to ""),
                withPatch("id" to 123),
                withPatch("type" to ""),
                withPatch("created_at" to ""),
                withPatch("updated_at" to ""),
                withPatch("status" to "bogus"),
                withPatch("status" to ""),
                withPatch("unread_count" to -1),
                withPatch("unread_count" to "5"),
                withPatch("participant_count" to -2),
                withPatch("unread_count_capped" to "true"),
                withPatch("unread_count_capped" to 1),
                withPatch("last_activity_at" to ""),
            )
        for (bad in invalidSummaries) {
            val res = runCatching { ChannelSummary.fromWire(bad) }
            assertEquals(
                "Expected 5000 for $bad",
                5000,
                (res.exceptionOrNull() as? KithwireException)?.code,
            )
        }

        val badUnreadCapped = runCatching {
            UnreadSummary.fromWire(
                obj("unread_channels" to 1, "unread_messages" to 2, "capped" to "true")
            )
        }
        assertEquals(5000, (badUnreadCapped.exceptionOrNull() as? KithwireException)?.code)
    }

    @Test
    fun badgeFormattersAreHonestForCappedTotalsAndPerChannelCounts() {
        assertNull(formatUnreadTotalBadge(0, false))
        assertNull(formatUnreadTotalBadge(0, true))
        assertEquals("5", formatUnreadTotalBadge(5, false))
        assertEquals("5+", formatUnreadTotalBadge(5, true))
        assertEquals("99+", formatUnreadTotalBadge(99, true))
        assertEquals("99+", formatUnreadTotalBadge(120, false))

        assertNull(formatChannelUnreadBadge(0, false))
        assertEquals("99+", formatChannelUnreadBadge(0, true))
        assertEquals("99", formatChannelUnreadBadge(99, false))
        assertEquals("99+", formatChannelUnreadBadge(99, true))
        assertEquals("99+", formatChannelUnreadBadge(120, false))
    }

    @Test
    fun restEndpointsPassQueryParametersAndRemoveSelfEmitsParticipantLeft() = runBlocking {
        TestGateway { req ->
                val url = req.requestUrl!!
                when {
                    req.method == "GET" && url.encodedPath == "/channels" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "channels" to listOf(wireChannelSummary(channelA)),
                                        "next_cursor" to "c2",
                                    )
                                    .toString()
                            )
                    req.method == "GET" && url.encodedPath == "/channels/unread" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to 1,
                                        "unread_messages" to 4,
                                        "capped" to false,
                                    )
                                    .toString()
                            )
                    req.method == "DELETE" -> MockResponse().setResponseCode(204)
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val page =
                        client.listChannels(
                            ListChannelsParams(
                                cursor = "c1",
                                limit = 20,
                                status = "active",
                                type = "direct",
                            )
                        )
                    assertEquals(1, page.channels.size)
                    assertEquals("c2", page.nextCursor)
                    val listUrl = gateway.requests[0].requestUrl!!
                    assertEquals("c1", listUrl.queryParameter("cursor"))
                    assertEquals("20", listUrl.queryParameter("limit"))
                    assertEquals("active", listUrl.queryParameter("status"))
                    assertEquals("direct", listUrl.queryParameter("type"))

                    val unread =
                        client.getUnreadSummary(
                            UnreadSummaryParams(status = "active", type = "direct")
                        )
                    assertEquals(UnreadSummary(1, 4, false), unread)
                    val unreadUrl = gateway.requests[1].requestUrl!!
                    assertEquals("active", unreadUrl.queryParameter("status"))
                    assertEquals("direct", unreadUrl.queryParameter("type"))

                    val leftEvent = async { client.participantLeaves.first() }
                    client.removeParticipant(channelA, "alice")
                    assertEquals(ParticipantLeft(channelA, "alice"), leftEvent.await())
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun channelListStorePaginatesAppliesLiveEventsAndReconcilesOnReconnect() = runBlocking {
        val unreadMessages = AtomicInteger(2)
        val firstPageCalls = AtomicInteger(0)
        TestGateway { req ->
                val url = req.requestUrl!!
                when (url.encodedPath) {
                    "/channels" -> {
                        if (url.queryParameter("cursor") == "p2") {
                            MockResponse()
                                .setBody(
                                    obj(
                                            "channels" to
                                                listOf(
                                                    wireChannelSummary(
                                                        channelC,
                                                        lastActivityAt = "2026-09-19T00:00:30.000Z",
                                                    )
                                                ),
                                            "next_cursor" to null,
                                        )
                                        .toString()
                                )
                        } else {
                            firstPageCalls.incrementAndGet()
                            MockResponse()
                                .setBody(
                                    obj(
                                            "channels" to
                                                listOf(
                                                    wireChannelSummary(
                                                        channelA,
                                                        lastActivityAt = "2026-09-19T00:02:00.000Z",
                                                        unreadCount = 2,
                                                    ),
                                                    wireChannelSummary(
                                                        channelB,
                                                        lastActivityAt = "2026-09-19T00:01:00.000Z",
                                                        unreadCount = 0,
                                                    ),
                                                ),
                                            "next_cursor" to "p2",
                                        )
                                        .toString()
                                )
                        }
                    }
                    "/channels/unread" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to if (unreadMessages.get() > 0) 1 else 0,
                                        "unread_messages" to unreadMessages.get(),
                                        "capped" to false,
                                    )
                                    .toString()
                            )
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(limit = 2, refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition {
                            !store.state.value.loading && !store.unreadState.value.loading
                        }
                        assertEquals(
                            listOf(channelA, channelB),
                            store.state.value.channels.map { it.id },
                        )
                        assertTrue(store.state.value.hasMore)
                        assertEquals(2, store.unreadState.value.unreadMessages)

                        // Load page 2.
                        store.loadMore()
                        assertEquals(
                            listOf(channelA, channelB, channelC),
                            store.state.value.channels.map { it.id },
                        )
                        assertFalse(store.state.value.hasMore)

                        // Incoming message on channelB bumps channelB to top and increments unread.
                        unreadMessages.set(3)
                        gateway.send(
                            obj(
                                "type" to "message.new",
                                "channel_id" to channelB,
                                "id" to 50,
                                "sender_id" to "bob",
                                "msg_type" to "text",
                                "content" to "ping",
                                "metadata" to obj(),
                                "client_msg_id" to "11111111-1111-4111-8111-111111111111",
                                "created_at" to "2026-09-19T00:05:00.000Z",
                            )
                        )
                        awaitCondition {
                            store.state.value.channels.firstOrNull()?.id == channelB &&
                                store.state.value.channels.firstOrNull()?.unreadCount == 1 &&
                                store.unreadState.value.unreadMessages == 3
                        }

                        // Read update clears channelB unread.
                        unreadMessages.set(2)
                        gateway.send(
                            obj(
                                "type" to "read.updated",
                                "channel_id" to channelB,
                                "user_id" to "alice",
                                "last_read_msg_id" to 50,
                            )
                        )
                        awaitCondition {
                            store.state.value.channels.first().unreadCount == 0 &&
                                store.unreadState.value.unreadMessages == 2
                        }

                        // Capabilities revocation removes channelC.
                        gateway.send(
                            obj(
                                "type" to "channel.capabilities",
                                "channel_id" to channelC,
                                "capabilities" to JsonArray(emptyList()),
                            )
                        )
                        awaitCondition {
                            store.state.value.channels.map { it.id } == listOf(channelB, channelA)
                        }

                        // Reconnect triggers silent reconciliation.
                        val callsBeforeReconnect = firstPageCalls.get()
                        client.disconnect()
                        client.connect("alice")
                        awaitCondition { firstPageCalls.get() > callsBeforeReconnect }
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun channelListStoreResetsOnIdentitySwitchAndUnauthorized() = runBlocking {
        val gate = CountDownLatch(1)
        val listCalls = AtomicInteger(0)
        val currentToken = AtomicReference("alice-token")
        TestGateway { req ->
                val url = req.requestUrl!!
                when (url.encodedPath) {
                    "/channels" -> {
                        val call = listCalls.incrementAndGet()
                        if (call == 1) {
                            gate.await(5, TimeUnit.SECONDS)
                            MockResponse()
                                .setBody(
                                    obj(
                                            "channels" to listOf(wireChannelSummary(channelA)),
                                            "next_cursor" to null,
                                        )
                                        .toString()
                                )
                        } else if (req.getHeader("Authorization") == "Bearer expired") {
                            MockResponse().setResponseCode(401)
                        } else {
                            MockResponse()
                                .setBody(
                                    obj(
                                            "channels" to listOf(wireChannelSummary(channelB)),
                                            "next_cursor" to null,
                                        )
                                        .toString()
                                )
                        }
                    }
                    "/channels/unread" ->
                        if (req.getHeader("Authorization") == "Bearer expired") {
                            MockResponse().setResponseCode(401)
                        } else {
                            MockResponse()
                                .setBody(
                                    obj(
                                            "unread_channels" to 1,
                                            "unread_messages" to 1,
                                            "capped" to false,
                                        )
                                        .toString()
                                )
                        }
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { currentToken.get() }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition { listCalls.get() >= 1 }
                        // Switch identity while alice's first listChannels call is blocked.
                        currentToken.set("bob-token")
                        client.connect("bob")
                        gate.countDown()
                        awaitCondition {
                            !store.state.value.loading &&
                                store.state.value.channels.map { it.id } == listOf(channelB)
                        }
                        assertEquals(listOf(channelB), store.state.value.channels.map { it.id })

                        // Trigger terminal 401 -> unauthorized identity reset.
                        currentToken.set("expired")
                        val err = runCatching { client.listChannels() }.exceptionOrNull()
                        assertEquals(4001, (err as? KithwireException)?.code)
                        awaitCondition {
                            store.state.value.channels.isEmpty() &&
                                (store.state.value.error as? KithwireException)?.code == 4001 &&
                                (store.unreadState.value.error as? KithwireException)?.code == 4001
                        }
                        assertEquals(0, store.unreadState.value.unreadChannels)
                        assertEquals(0, store.unreadState.value.unreadMessages)
                        assertNotNull(store.state.value.error)
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun revocationFencesDelayedRestPageSoRevokedChannelIsNotResurrected() = runBlocking {
        val pageGate = CountDownLatch(1)
        val requestStarted = CountDownLatch(1)
        val pageCalls = AtomicInteger(0)
        TestGateway { req ->
                when (req.requestUrl!!.encodedPath) {
                    "/channels" -> {
                        val call = pageCalls.incrementAndGet()
                        if (call == 2) {
                            requestStarted.countDown()
                            pageGate.await(5, TimeUnit.SECONDS)
                        }
                        MockResponse()
                            .setBody(
                                obj(
                                        "channels" to
                                            listOf(
                                                wireChannelSummary(
                                                    channelA,
                                                    lastActivityAt = "2026-09-19T00:02:00.000Z",
                                                ),
                                                wireChannelSummary(
                                                    channelB,
                                                    lastActivityAt = "2026-09-19T00:01:00.000Z",
                                                ),
                                            ),
                                        "next_cursor" to null,
                                    )
                                    .toString()
                            )
                    }
                    "/channels/unread" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to 0,
                                        "unread_messages" to 0,
                                        "capped" to false,
                                    )
                                    .toString()
                            )
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition { !store.state.value.loading }
                        assertEquals(
                            listOf(channelA, channelB),
                            store.state.value.channels.map { it.id },
                        )

                        // Start a refresh that will return stale [channelA, channelB] after a
                        // delay.
                        val refreshJob = launch(Dispatchers.Default) { store.refresh() }
                        assertTrue(requestStarted.await(5, TimeUnit.SECONDS))

                        // Revoke channelB while the REST page is in flight.
                        gateway.send(
                            obj(
                                "type" to "channel.capabilities",
                                "channel_id" to channelB,
                                "capabilities" to JsonArray(emptyList()),
                            )
                        )
                        awaitCondition {
                            store.state.value.channels.map { it.id } == listOf(channelA)
                        }

                        // Release the delayed REST page; channelB must stay absent!
                        pageGate.countDown()
                        refreshJob.join()
                        assertEquals(listOf(channelA), store.state.value.channels.map { it.id })
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun http403ClearsCachedChannelsCursorAndUnreadWhileTransient500PreservesRows() = runBlocking {
        val statusCode = AtomicInteger(200)
        TestGateway { req ->
                val code = statusCode.get()
                if (code != 200) {
                    MockResponse()
                        .setResponseCode(code)
                        .setBody(obj("error" to "denied").toString())
                } else {
                    when (req.requestUrl!!.encodedPath) {
                        "/channels" ->
                            MockResponse()
                                .setBody(
                                    obj(
                                            "channels" to listOf(wireChannelSummary(channelA)),
                                            "next_cursor" to "page2",
                                        )
                                        .toString()
                                )
                        "/channels/unread" ->
                            MockResponse()
                                .setBody(
                                    obj(
                                            "unread_channels" to 1,
                                            "unread_messages" to 5,
                                            "capped" to false,
                                        )
                                        .toString()
                                )
                        else -> MockResponse().setResponseCode(404)
                    }
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition {
                            !store.state.value.loading && !store.unreadState.value.loading
                        }
                        assertEquals(listOf(channelA), store.state.value.channels.map { it.id })
                        assertTrue(store.state.value.hasMore)
                        assertEquals(5, store.unreadState.value.unreadMessages)

                        // Transient HTTP 500 preserves cached rows & cursor.
                        statusCode.set(500)
                        store.refresh()
                        assertEquals(listOf(channelA), store.state.value.channels.map { it.id })
                        assertTrue(store.state.value.hasMore)
                        assertNotNull(store.state.value.error)

                        // HTTP 403 clears cached channels, cursor, and unread summary!
                        statusCode.set(403)
                        store.refresh()
                        assertTrue(store.state.value.channels.isEmpty())
                        assertFalse(store.state.value.hasMore)
                        assertEquals(4003, (store.state.value.error as? KithwireException)?.code)
                        assertEquals(0, store.unreadState.value.unreadChannels)
                        assertEquals(0, store.unreadState.value.unreadMessages)
                        assertFalse(store.unreadState.value.capped)
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun cancelledRefreshAndLoadMoreClearLoadingFlags() = runBlocking {
        val blockPage2 = CountDownLatch(1)
        val page2Started = CountDownLatch(1)
        val blockRefresh = AtomicBoolean(false)
        val refreshStarted = CountDownLatch(1)
        val releaseRefresh = CountDownLatch(1)
        TestGateway { req ->
                val url = req.requestUrl!!
                when (url.encodedPath) {
                    "/channels" -> {
                        if (url.queryParameter("cursor") == "p2") {
                            page2Started.countDown()
                            blockPage2.await(5, TimeUnit.SECONDS)
                            MockResponse()
                                .setBody(
                                    obj(
                                            "channels" to listOf(wireChannelSummary(channelB)),
                                            "next_cursor" to null,
                                        )
                                        .toString()
                                )
                        } else {
                            if (blockRefresh.get()) {
                                refreshStarted.countDown()
                                releaseRefresh.await(5, TimeUnit.SECONDS)
                            }
                            MockResponse()
                                .setBody(
                                    obj(
                                            "channels" to listOf(wireChannelSummary(channelA)),
                                            "next_cursor" to "p2",
                                        )
                                        .toString()
                                )
                        }
                    }
                    "/channels/unread" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to 0,
                                        "unread_messages" to 0,
                                        "capped" to false,
                                    )
                                    .toString()
                            )
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition { !store.state.value.loading }
                        assertTrue(store.state.value.hasMore)

                        // Cancel loadMore mid-flight -> loadingMore must return to false!
                        val loadMoreJob = launch(Dispatchers.Default) { store.loadMore() }
                        assertTrue(page2Started.await(5, TimeUnit.SECONDS))
                        awaitCondition { store.state.value.loadingMore }
                        loadMoreJob.cancel(CancellationException("cancelled"))
                        loadMoreJob.join()
                        assertFalse(store.state.value.loadingMore)
                        blockPage2.countDown()

                        // Cancel refresh mid-flight -> loading must return to false!
                        blockRefresh.set(true)
                        val refreshJob = launch(Dispatchers.Default) { store.refresh() }
                        assertTrue(refreshStarted.await(5, TimeUnit.SECONDS))
                        awaitCondition { store.state.value.loading }
                        refreshJob.cancel(CancellationException("cancelled"))
                        refreshJob.join()
                        assertFalse(store.state.value.loading)
                        releaseRefresh.countDown()
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun replaysLiveEventsArrivingDuringInFlightRefresh() = runBlocking {
        val releaseRefresh = CountDownLatch(1)
        val refreshStarted = CountDownLatch(1)
        val listCalls = AtomicInteger(0)
        TestGateway { req ->
                when (req.requestUrl!!.encodedPath) {
                    "/channels" -> {
                        val call = listCalls.incrementAndGet()
                        if (call == 2) {
                            refreshStarted.countDown()
                            releaseRefresh.await(5, TimeUnit.SECONDS)
                        }
                        MockResponse()
                            .setBody(
                                obj(
                                        "channels" to
                                            listOf(
                                                wireChannelSummary(
                                                    channelA,
                                                    lastActivityAt = "2026-09-19T00:01:00.000Z",
                                                    unreadCount = 0,
                                                )
                                            ),
                                        "next_cursor" to null,
                                    )
                                    .toString()
                            )
                    }
                    "/channels/unread" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to 0,
                                        "unread_messages" to 0,
                                        "capped" to false,
                                    )
                                    .toString()
                            )
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition { !store.state.value.loading }

                        val refreshJob = launch(Dispatchers.Default) { store.refresh() }
                        assertTrue(refreshStarted.await(5, TimeUnit.SECONDS))

                        // Send live message while refresh REST call is still in flight.
                        gateway.send(
                            obj(
                                "type" to "message.new",
                                "channel_id" to channelA,
                                "id" to 77,
                                "sender_id" to "bob",
                                "msg_type" to "text",
                                "content" to "live during refresh",
                                "metadata" to obj(),
                                "client_msg_id" to "11111111-1111-4111-8111-111111111177",
                                "created_at" to "2026-09-19T00:05:00.000Z",
                            )
                        )
                        awaitCondition {
                            store.state.value.channels.singleOrNull()?.lastMessage?.id == 77L
                        }

                        // Complete the stale REST refresh; live message 77 must survive via replay!
                        releaseRefresh.countDown()
                        refreshJob.join()
                        val ch = store.state.value.channels.single()
                        assertEquals(77L, ch.lastMessage?.id)
                        assertEquals("live during refresh", ch.lastMessage?.content)
                        assertEquals(1, ch.unreadCount)
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun singleFlightDirtyUnreadRefreshHandlesSustainedBurstWithoutStarvation() = runBlocking {
        val unreadValue = AtomicInteger(1)
        val firstBurstGate = CountDownLatch(1)
        val firstBurstStarted = CountDownLatch(1)
        val unreadCalls = AtomicInteger(0)
        TestGateway { req ->
                when (req.requestUrl!!.encodedPath) {
                    "/channels" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "channels" to listOf(wireChannelSummary(channelA)),
                                        "next_cursor" to null,
                                    )
                                    .toString()
                            )
                    "/channels/unread" -> {
                        val call = unreadCalls.incrementAndGet()
                        val snapshot = unreadValue.get()
                        if (call == 2) {
                            firstBurstStarted.countDown()
                            firstBurstGate.await(5, TimeUnit.SECONDS)
                        }
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to 1,
                                        "unread_messages" to snapshot,
                                        "capped" to false,
                                    )
                                    .toString()
                            )
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition {
                            !store.state.value.loading && !store.unreadState.value.loading
                        }
                        assertEquals(1, store.unreadState.value.unreadMessages)

                        // Trigger first unread refresh (blocks at call == 2) with stale value 2.
                        unreadValue.set(2)
                        gateway.send(
                            obj(
                                "type" to "message.new",
                                "channel_id" to channelA,
                                "id" to 101,
                                "sender_id" to "bob",
                                "msg_type" to "text",
                                "content" to "m1",
                                "metadata" to obj(),
                                "client_msg_id" to "11111111-1111-4111-8111-111111111101",
                                "created_at" to "2026-09-19T00:05:00.000Z",
                            )
                        )
                        assertTrue(firstBurstStarted.await(5, TimeUnit.SECONDS))

                        // Fire burst of live messages while call #2 is in flight -> marks dirty.
                        unreadValue.set(5)
                        for (i in 102..104) {
                            gateway.send(
                                obj(
                                    "type" to "message.new",
                                    "channel_id" to channelA,
                                    "id" to i,
                                    "sender_id" to "bob",
                                    "msg_type" to "text",
                                    "content" to "m$i",
                                    "metadata" to obj(),
                                    "client_msg_id" to "11111111-1111-4111-8111-111111111$i",
                                    "created_at" to "2026-09-19T00:05:0${i - 100}.000Z",
                                )
                            )
                        }
                        awaitCondition {
                            store.state.value.channels.singleOrNull()?.lastMessage?.id == 104L
                        }

                        // Release call #2 -> trailing dirty refresh runs automatically and observes
                        // 5!
                        firstBurstGate.countDown()
                        awaitCondition { store.unreadState.value.unreadMessages == 5 }
                        assertEquals(5, store.unreadState.value.unreadMessages)
                        assertTrue("Expected coalesced trailing call", unreadCalls.get() >= 3)
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun storeIgnoresHiddenVisibleToMessagesAndAppliesParticipantUpdated() = runBlocking {
        val unreadCalls = AtomicInteger(0)
        TestGateway { req ->
                when (req.requestUrl!!.encodedPath) {
                    "/channels" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "channels" to listOf(wireChannelSummary(channelA)),
                                        "next_cursor" to null,
                                    )
                                    .toString()
                            )
                    "/channels/unread" -> {
                        unreadCalls.incrementAndGet()
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to 0,
                                        "unread_messages" to 0,
                                        "capped" to false,
                                    )
                                    .toString()
                            )
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition {
                            !store.state.value.loading && !store.unreadState.value.loading
                        }
                        val callsBefore = unreadCalls.get()

                        // Message visible only to carol must be ignored for alice.
                        gateway.send(
                            obj(
                                "type" to "message.new",
                                "channel_id" to channelA,
                                "id" to 88,
                                "sender_id" to "bob",
                                "msg_type" to "text",
                                "content" to "secret for carol",
                                "metadata" to obj("visible_to" to listOf("carol")),
                                "client_msg_id" to "11111111-1111-4111-8111-111111111188",
                                "created_at" to "2026-09-19T00:05:00.000Z",
                            )
                        )
                        // Follow with a participant.updated event so we can synchronize on it.
                        gateway.send(
                            obj(
                                "type" to "participant.updated",
                                "channel_id" to channelA,
                                "user_id" to "bob",
                                "role" to "admin",
                                "metadata" to obj("agent" to true),
                                "joined_at" to "2026-09-19T00:00:00.000Z",
                            )
                        )
                        awaitCondition {
                            store.state.value.channels
                                .singleOrNull()
                                ?.participants
                                ?.firstOrNull { it.userId == "bob" }
                                ?.role == "admin"
                        }
                        val ch = store.state.value.channels.single()
                        assertNull(ch.lastMessage)
                        assertEquals(0, ch.unreadCount)
                        assertEquals(callsBefore, unreadCalls.get())
                        assertTrue(ch.participants.first { it.userId == "bob" }.isAgent)
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun olderLoadMoreInvalidatedByNewerRefreshNeverResurrectsRevokedChannel() = runBlocking {
        val page2Started = CountDownLatch(1)
        val page2Gate = CountDownLatch(1)
        val refreshCount = AtomicInteger(0)
        TestGateway { req ->
                val url = req.requestUrl!!
                when (url.encodedPath) {
                    "/channels" -> {
                        if (url.queryParameter("cursor") == "p2") {
                            page2Started.countDown()
                            page2Gate.await(5, TimeUnit.SECONDS)
                            MockResponse()
                                .setBody(
                                    obj(
                                            "channels" to
                                                listOf(
                                                    wireChannelSummary(
                                                        channelB,
                                                        lastActivityAt = "2026-09-19T00:01:00.000Z",
                                                    )
                                                ),
                                            "next_cursor" to null,
                                        )
                                        .toString()
                                )
                        } else {
                            val call = refreshCount.incrementAndGet()
                            MockResponse()
                                .setBody(
                                    obj(
                                            "channels" to
                                                listOf(
                                                    wireChannelSummary(
                                                        channelA,
                                                        lastActivityAt = "2026-09-19T00:02:00.000Z",
                                                    )
                                                ),
                                            "next_cursor" to if (call == 1) "p2" else null,
                                        )
                                        .toString()
                                )
                        }
                    }
                    "/channels/unread" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to 0,
                                        "unread_messages" to 0,
                                        "capped" to false,
                                    )
                                    .toString()
                            )
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition { !store.state.value.loading }
                        assertEquals(listOf(channelA), store.state.value.channels.map { it.id })
                        assertTrue(store.state.value.hasMore)

                        // Start page 2 loadMore which will eventually return revoked channelB.
                        val loadMoreJob = launch(Dispatchers.Default) { store.loadMore() }
                        assertTrue(page2Started.await(5, TimeUnit.SECONDS))

                        // Revoke channelB while loadMore is in flight, then complete a newer
                        // refresh (which invalidates the older loadMore and prunes tombstones).
                        gateway.send(
                            obj(
                                "type" to "channel.capabilities",
                                "channel_id" to channelB,
                                "capabilities" to JsonArray(emptyList()),
                            )
                        )
                        store.refresh()
                        assertEquals(listOf(channelA), store.state.value.channels.map { it.id })
                        assertFalse(store.state.value.hasMore)

                        // Release the older loadMore; it must NOT commit or resurrect channelB!
                        page2Gate.countDown()
                        loadMoreJob.join()
                        assertEquals(listOf(channelA), store.state.value.channels.map { it.id })
                        assertFalse(store.state.value.hasMore)
                        assertFalse(store.state.value.loadingMore)
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun delayedLoadMoreNeverRepopulatesAfter403AndUnread403ClearsChannels() = runBlocking {
        val page2Started = CountDownLatch(1)
        val page2Gate = CountDownLatch(1)
        val unread403 = AtomicBoolean(false)
        TestGateway { req ->
                val url = req.requestUrl!!
                when (url.encodedPath) {
                    "/channels" -> {
                        if (url.queryParameter("cursor") == "p2") {
                            page2Started.countDown()
                            page2Gate.await(5, TimeUnit.SECONDS)
                            MockResponse()
                                .setBody(
                                    obj(
                                            "channels" to listOf(wireChannelSummary(channelB)),
                                            "next_cursor" to null,
                                        )
                                        .toString()
                                )
                        } else {
                            MockResponse()
                                .setBody(
                                    obj(
                                            "channels" to listOf(wireChannelSummary(channelA)),
                                            "next_cursor" to "p2",
                                        )
                                        .toString()
                                )
                        }
                    }
                    "/channels/unread" ->
                        if (unread403.get()) {
                            MockResponse()
                                .setResponseCode(403)
                                .setBody(obj("error" to "forbidden").toString())
                        } else {
                            MockResponse()
                                .setBody(
                                    obj(
                                            "unread_channels" to 1,
                                            "unread_messages" to 3,
                                            "capped" to false,
                                        )
                                        .toString()
                                )
                        }
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition {
                            !store.state.value.loading && !store.unreadState.value.loading
                        }
                        assertEquals(listOf(channelA), store.state.value.channels.map { it.id })
                        assertTrue(store.state.value.hasMore)

                        // Start a slow loadMore.
                        val loadMoreJob = launch(Dispatchers.Default) { store.loadMore() }
                        assertTrue(page2Started.await(5, TimeUnit.SECONDS))

                        // Unread endpoint returns 403 -> clears channels, cursor, unread &
                        // invalidates in-flight loadMore.
                        unread403.set(true)
                        store.refreshUnread()
                        assertTrue(store.state.value.channels.isEmpty())
                        assertFalse(store.state.value.hasMore)
                        assertFalse(store.state.value.loadingMore)
                        assertEquals(4003, (store.state.value.error as? KithwireException)?.code)
                        assertEquals(
                            4003,
                            (store.unreadState.value.error as? KithwireException)?.code,
                        )
                        assertEquals(0, store.unreadState.value.unreadMessages)

                        // Delayed loadMore resolves 200 -> must NOT repopulate channels!
                        page2Gate.countDown()
                        loadMoreJob.join()
                        assertTrue(store.state.value.channels.isEmpty())
                        assertFalse(store.state.value.hasMore)
                        assertFalse(store.state.value.loadingMore)
                        assertEquals(4003, (store.state.value.error as? KithwireException)?.code)
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun replayDoesNotDoubleCountMessageAlreadyIncludedInServerSnapshot() = runBlocking {
        val refreshStarted = CountDownLatch(1)
        val releaseRefresh = CountDownLatch(1)
        val listCalls = AtomicInteger(0)
        TestGateway { req ->
                when (req.requestUrl!!.encodedPath) {
                    "/channels" -> {
                        val call = listCalls.incrementAndGet()
                        if (call == 2) {
                            refreshStarted.countDown()
                            releaseRefresh.await(5, TimeUnit.SECONDS)
                            // Server snapshot ALREADY includes message 77 and unread_count = 1.
                            MockResponse()
                                .setBody(
                                    obj(
                                            "channels" to
                                                listOf(
                                                    wireChannelSummary(
                                                        channelA,
                                                        lastActivityAt = "2026-09-19T00:05:00.000Z",
                                                        unreadCount = 1,
                                                        lastMessage =
                                                            obj(
                                                                "id" to 77,
                                                                "channel_id" to channelA,
                                                                "sender_id" to "bob",
                                                                "type" to "text",
                                                                "content" to "already on server",
                                                                "metadata" to obj(),
                                                                "created_at" to
                                                                    "2026-09-19T00:05:00.000Z",
                                                                "updated_at" to
                                                                    "2026-09-19T00:05:00.000Z",
                                                            ),
                                                    )
                                                ),
                                            "next_cursor" to null,
                                        )
                                        .toString()
                                )
                        } else {
                            MockResponse()
                                .setBody(
                                    obj(
                                            "channels" to
                                                listOf(
                                                    wireChannelSummary(
                                                        channelA,
                                                        lastActivityAt = "2026-09-19T00:01:00.000Z",
                                                        unreadCount = 0,
                                                    )
                                                ),
                                            "next_cursor" to null,
                                        )
                                        .toString()
                                )
                        }
                    }
                    "/channels/unread" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to 1,
                                        "unread_messages" to 1,
                                        "capped" to false,
                                    )
                                    .toString()
                            )
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition { !store.state.value.loading }

                        val refreshJob = launch(Dispatchers.Default) { store.refresh() }
                        assertTrue(refreshStarted.await(5, TimeUnit.SECONDS))

                        // Message 77 arrives live while refresh is in flight.
                        gateway.send(
                            obj(
                                "type" to "message.new",
                                "channel_id" to channelA,
                                "id" to 77,
                                "sender_id" to "bob",
                                "msg_type" to "text",
                                "content" to "already on server",
                                "metadata" to obj(),
                                "client_msg_id" to "11111111-1111-4111-8111-111111111177",
                                "created_at" to "2026-09-19T00:05:00.000Z",
                            )
                        )
                        awaitCondition {
                            store.state.value.channels.singleOrNull()?.lastMessage?.id == 77L
                        }

                        // Complete refresh with server snapshot already containing msg 77.
                        releaseRefresh.countDown()
                        refreshJob.join()
                        val ch = store.state.value.channels.single()
                        assertEquals(77L, ch.lastMessage?.id)
                        assertEquals(1, ch.unreadCount)
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun multiPageReconciliationRefreshesPage2OnPage2MessageDeleted() = runBlocking {
        val deletedOnServer = AtomicBoolean(false)
        val page2Calls = AtomicInteger(0)
        TestGateway { req ->
                val url = req.requestUrl!!
                when (url.encodedPath) {
                    "/channels" -> {
                        if (url.queryParameter("cursor") == "p2") {
                            page2Calls.incrementAndGet()
                            val msg =
                                if (deletedOnServer.get()) {
                                    obj(
                                        "id" to 19,
                                        "channel_id" to channelB,
                                        "sender_id" to "bob",
                                        "type" to "text",
                                        "content" to "previous msg",
                                        "metadata" to obj(),
                                        "created_at" to "2026-09-19T00:00:30.000Z",
                                        "updated_at" to "2026-09-19T00:00:30.000Z",
                                    )
                                } else {
                                    obj(
                                        "id" to 20,
                                        "channel_id" to channelB,
                                        "sender_id" to "bob",
                                        "type" to "text",
                                        "content" to "to delete",
                                        "metadata" to obj(),
                                        "created_at" to "2026-09-19T00:01:00.000Z",
                                        "updated_at" to "2026-09-19T00:01:00.000Z",
                                    )
                                }
                            MockResponse()
                                .setBody(
                                    obj(
                                            "channels" to
                                                listOf(
                                                    wireChannelSummary(
                                                        channelB,
                                                        lastActivityAt =
                                                            if (deletedOnServer.get()) {
                                                                "2026-09-19T00:00:30.000Z"
                                                            } else {
                                                                "2026-09-19T00:01:00.000Z"
                                                            },
                                                        unreadCount =
                                                            if (deletedOnServer.get()) 0 else 1,
                                                        lastMessage = msg,
                                                    )
                                                ),
                                            "next_cursor" to null,
                                        )
                                        .toString()
                                )
                        } else {
                            MockResponse()
                                .setBody(
                                    obj(
                                            "channels" to
                                                listOf(
                                                    wireChannelSummary(
                                                        channelA,
                                                        lastActivityAt = "2026-09-19T00:02:00.000Z",
                                                    )
                                                ),
                                            "next_cursor" to "p2",
                                        )
                                        .toString()
                                )
                        }
                    }
                    "/channels/unread" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to 0,
                                        "unread_messages" to 0,
                                        "capped" to false,
                                    )
                                    .toString()
                            )
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(limit = 1, refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition { !store.state.value.loading }
                        store.loadMore()
                        assertEquals(
                            listOf(channelA, channelB),
                            store.state.value.channels.map { it.id },
                        )
                        assertEquals(20L, store.state.value.channels[1].lastMessage?.id)

                        // Server deletes msg 20 on page-2 channelB and emits message.deleted.
                        deletedOnServer.set(true)
                        gateway.send(
                            obj("type" to "message.deleted", "channel_id" to channelB, "id" to 20)
                        )
                        awaitCondition {
                            store.state.value.channels
                                .find { it.id == channelB }
                                ?.lastMessage
                                ?.id == 19L
                        }
                        val chB = store.state.value.channels.first { it.id == channelB }
                        assertEquals("previous msg", chB.lastMessage?.content)
                        assertEquals(0, chB.unreadCount)
                        assertEquals(
                            listOf(channelA, channelB),
                            store.state.value.channels.map { it.id },
                        )
                        assertTrue(page2Calls.get() >= 2)
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun restDeletionTombstoneScrubsStaleLastMessageAndTriggersSingleFollowUp() = runBlocking {
        val listCalls = AtomicInteger(0)
        val followUpStarted = CountDownLatch(1)
        val followUpGate = CountDownLatch(1)
        TestGateway { req ->
                when (req.requestUrl!!.encodedPath) {
                    "/channels" -> {
                        val call = listCalls.incrementAndGet()
                        val msg =
                            if (call <= 2) {
                                // Call #1 (initial) and Call #2 (stale REST after delete) both
                                // return msg 30 as non-deleted.
                                obj(
                                    "id" to 30,
                                    "channel_id" to channelA,
                                    "sender_id" to "bob",
                                    "type" to "text",
                                    "content" to "secret",
                                    "metadata" to obj(),
                                    "is_deleted" to false,
                                    "created_at" to "2026-09-19T00:05:00.000Z",
                                    "updated_at" to "2026-09-19T00:05:00.000Z",
                                )
                            } else {
                                followUpStarted.countDown()
                                followUpGate.await(5, TimeUnit.SECONDS)
                                obj(
                                    "id" to 29,
                                    "channel_id" to channelA,
                                    "sender_id" to "bob",
                                    "type" to "text",
                                    "content" to "older",
                                    "metadata" to obj(),
                                    "is_deleted" to false,
                                    "created_at" to "2026-09-19T00:04:00.000Z",
                                    "updated_at" to "2026-09-19T00:04:00.000Z",
                                )
                            }
                        MockResponse()
                            .setBody(
                                obj(
                                        "channels" to
                                            listOf(
                                                wireChannelSummary(
                                                    channelA,
                                                    lastActivityAt = "2026-09-19T00:05:00.000Z",
                                                    lastMessage = msg,
                                                )
                                            ),
                                        "next_cursor" to null,
                                    )
                                    .toString()
                            )
                    }
                    "/channels/unread" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to 0,
                                        "unread_messages" to 0,
                                        "capped" to false,
                                    )
                                    .toString()
                            )
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition { !store.state.value.loading }
                        assertEquals(
                            "secret",
                            store.state.value.channels.single().lastMessage?.content,
                        )

                        // Delete msg 30; call #2 returns stale msg 30 -> scrubbed & schedules
                        // single follow-up call #3.
                        gateway.send(
                            obj("type" to "message.deleted", "channel_id" to channelA, "id" to 30)
                        )
                        assertTrue(followUpStarted.await(5, TimeUnit.SECONDS))
                        val scrubbed = store.state.value.channels.single().lastMessage
                        assertEquals(30L, scrubbed?.id)
                        assertEquals(true, scrubbed?.isDeleted)
                        assertEquals("", scrubbed?.content)

                        // Release follow-up call #3 -> transitions cleanly to msg 29.
                        followUpGate.countDown()
                        awaitCondition {
                            store.state.value.channels.singleOrNull()?.lastMessage?.id == 29L
                        }
                        assertEquals(
                            "older",
                            store.state.value.channels.single().lastMessage?.content,
                        )
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun capabilityUpdateAndTruncatedParticipantEventsTriggerSilentRefresh() = runBlocking {
        val listCalls = AtomicInteger(0)
        TestGateway { req ->
                when (req.requestUrl!!.encodedPath) {
                    "/channels" -> {
                        listCalls.incrementAndGet()
                        MockResponse()
                            .setBody(
                                obj(
                                        "channels" to
                                            listOf(
                                                wireChannelSummary(channelA, participantCount = 12)
                                            ),
                                        "next_cursor" to null,
                                    )
                                    .toString()
                            )
                    }
                    "/channels/unread" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to 0,
                                        "unread_messages" to 0,
                                        "capped" to false,
                                    )
                                    .toString()
                            )
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition { !store.state.value.loading }
                        val callsAfterInit = listCalls.get()

                        // channel.capabilities with channel.read on an unfiltered known channel
                        // must still trigger a silent refresh so channel status stays current.
                        gateway.send(
                            obj(
                                "type" to "channel.capabilities",
                                "channel_id" to channelA,
                                "capabilities" to listOf("channel.read"),
                            )
                        )
                        awaitCondition { listCalls.get() > callsAfterInit }
                        val callsAfterCaps = listCalls.get()

                        // participant.joined on a truncated preview (2 < 12) triggers refresh.
                        gateway.send(
                            obj(
                                "type" to "participant.joined",
                                "channel_id" to channelA,
                                "user_id" to "carol",
                                "role" to "member",
                                "metadata" to obj(),
                                "joined_at" to "2026-09-19T00:05:00.000Z",
                            )
                        )
                        awaitCondition { listCalls.get() > callsAfterCaps }
                        val callsAfterJoin = listCalls.get()

                        // participant.left on a truncated preview triggers refresh.
                        gateway.send(
                            obj(
                                "type" to "participant.left",
                                "channel_id" to channelA,
                                "user_id" to "hidden-user",
                            )
                        )
                        awaitCondition { listCalls.get() > callsAfterJoin }
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun rejectsMalformedNestedParticipantsMetadataCapabilitiesAndLastMessage() {
        val validBase =
            mapOf<String, Any?>(
                "id" to channelA,
                "type" to "direct",
                "status" to "active",
                "created_at" to "2026-09-19T00:00:00.000Z",
                "updated_at" to "2026-09-19T00:00:00.000Z",
            )
        fun withPatch(vararg patches: Pair<String, Any?>): JsonObject =
            obj(*(validBase + patches.toMap()).entries.map { it.key to it.value }.toTypedArray())

        val validMsgBase =
            mapOf<String, Any?>(
                "id" to 42,
                "channel_id" to channelA,
                "sender_id" to "bob",
                "type" to "text",
                "content" to "hello",
                "metadata" to obj(),
                "is_deleted" to false,
                "created_at" to "2026-09-19T00:05:00.000Z",
                "updated_at" to "2026-09-19T00:05:00.000Z",
            )
        fun withMsgPatch(vararg patches: Pair<String, Any?>): JsonObject =
            withPatch(
                "last_message" to
                    obj(
                        *(validMsgBase + patches.toMap())
                            .entries
                            .map { it.key to it.value }
                            .toTypedArray()
                    )
            )

        val validJoined = "2026-09-19T00:00:00.000Z"
        val invalidNested =
            listOf(
                // Malformed participants
                withPatch("participants" to "not-an-array"),
                withPatch("participants" to listOf("not-an-object")),
                withPatch(
                    "participants" to listOf(obj("user_id" to "", "joined_at" to validJoined))
                ),
                withPatch(
                    "participants" to listOf(obj("user_id" to 123, "joined_at" to validJoined))
                ),
                withPatch("participants" to listOf(obj("user_id" to "bob"))),
                withPatch(
                    "participants" to
                        listOf(obj("user_id" to "bob", "joined_at" to validJoined, "role" to 42))
                ),
                withPatch(
                    "participants" to
                        listOf(obj("user_id" to "bob", "joined_at" to validJoined, "role" to null))
                ),
                withPatch("participants" to listOf(obj("user_id" to "bob", "joined_at" to ""))),
                withPatch("participants" to listOf(obj("user_id" to "bob", "joined_at" to 123))),
                withPatch(
                    "participants" to
                        listOf(
                            obj("user_id" to "bob", "joined_at" to validJoined, "metadata" to "bad")
                        )
                ),
                withPatch(
                    "participants" to
                        listOf(
                            obj(
                                "user_id" to "bob",
                                "joined_at" to validJoined,
                                "metadata" to listOf(1),
                            )
                        )
                ),
                // Malformed my_capabilities & metadata
                withPatch("my_capabilities" to "channel.read"),
                withPatch("my_capabilities" to obj()),
                withPatch("metadata" to "bad"),
                withPatch("metadata" to listOf(1)),
                // Malformed last_message
                withPatch("last_message" to "bad"),
                withMsgPatch("id" to 0),
                withMsgPatch("id" to "not-a-num"),
                withMsgPatch("channel_id" to ""),
                withMsgPatch("channel_id" to 42),
                withMsgPatch("sender_id" to ""),
                withMsgPatch("type" to "bogus"),
                withMsgPatch("created_at" to ""),
                withMsgPatch("updated_at" to ""),
                withMsgPatch("is_deleted" to "false"),
                withMsgPatch("is_deleted" to 0),
                withMsgPatch("metadata" to "bad"),
                withMsgPatch("metadata" to listOf(1)),
                withMsgPatch("content" to 123),
                withMsgPatch("parent_id" to 0),
                withMsgPatch("sender" to "bad"),
                withMsgPatch("sender" to obj("nickname" to "Bob")),
                withMsgPatch("attachments" to "bad"),
                withMsgPatch("attachments" to listOf(obj("storage_key" to "k"))),
            )

        for (bad in invalidNested) {
            val res = runCatching { ChannelSummary.fromWire(bad) }
            assertEquals(
                "Expected KithwireException(5000) for $bad",
                5000,
                (res.exceptionOrNull() as? KithwireException)?.code,
            )
        }
    }

    @Test
    fun supersededLoadMore403InvalidatesInFlightRefreshAndSiblingStore() = runBlocking {
        val page2Started = CountDownLatch(1)
        val page2Gate = CountDownLatch(1)
        val refreshStarted = CountDownLatch(1)
        val refreshGate = CountDownLatch(1)
        val firstPageCalls = AtomicInteger(0)
        TestGateway { req ->
                val url = req.requestUrl!!
                when (url.encodedPath) {
                    "/channels" -> {
                        if (url.queryParameter("cursor") == "p2") {
                            page2Started.countDown()
                            page2Gate.await(5, TimeUnit.SECONDS)
                            MockResponse()
                                .setResponseCode(403)
                                .setBody(obj("error" to "forbidden").toString())
                        } else {
                            val call = firstPageCalls.incrementAndGet()
                            // Call 1 = store1 init, Call 2 = store2 init, Call 3 = superseding
                            // refresh on store1.
                            if (call == 3) {
                                refreshStarted.countDown()
                                refreshGate.await(5, TimeUnit.SECONDS)
                            }
                            MockResponse()
                                .setBody(
                                    obj(
                                            "channels" to listOf(wireChannelSummary(channelA)),
                                            "next_cursor" to "p2",
                                        )
                                        .toString()
                                )
                        }
                    }
                    "/channels/unread" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to 1,
                                        "unread_messages" to 2,
                                        "capped" to false,
                                    )
                                    .toString()
                            )
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store1 =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    val store2 =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition {
                            !store1.state.value.loading &&
                                !store1.unreadState.value.loading &&
                                !store2.state.value.loading &&
                                !store2.unreadState.value.loading
                        }
                        assertEquals(listOf(channelA), store1.state.value.channels.map { it.id })
                        assertEquals(listOf(channelA), store2.state.value.channels.map { it.id })

                        // Start loadMore on store1, then supersede it with a same-identity refresh.
                        val loadMoreJob = launch(Dispatchers.Default) { store1.loadMore() }
                        assertTrue(page2Started.await(5, TimeUnit.SECONDS))
                        val refreshJob = launch(Dispatchers.Default) { store1.refresh() }
                        assertTrue(refreshStarted.await(5, TimeUnit.SECONDS))

                        // Superseded loadMore fails with 403 -> clears store1 & sibling store2 and
                        // invalidates the in-flight 200 refresh.
                        page2Gate.countDown()
                        loadMoreJob.join()
                        awaitCondition {
                            store1.state.value.channels.isEmpty() &&
                                (store1.state.value.error as? KithwireException)?.code == 4003 &&
                                store2.state.value.channels.isEmpty() &&
                                (store2.state.value.error as? KithwireException)?.code == 4003
                        }

                        // Release the in-flight 200 refresh -> must NOT repopulate store1.
                        refreshGate.countDown()
                        refreshJob.join()
                        assertTrue(store1.state.value.channels.isEmpty())
                        assertFalse(store1.state.value.hasMore)
                        assertEquals(4003, (store1.state.value.error as? KithwireException)?.code)
                        assertEquals(0, store1.unreadState.value.unreadMessages)
                        assertTrue(store2.state.value.channels.isEmpty())
                        assertEquals(0, store2.unreadState.value.unreadMessages)
                    } finally {
                        store2.close()
                        store1.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun outOfOrderReplayAndDelayedOlderLiveMessagePreserveAccurateUnread() = runBlocking {
        // Part 1: Out-of-order replay (22 then 21 over base 20 -> unread 2).
        val refreshStarted = CountDownLatch(1)
        val refreshGate = CountDownLatch(1)
        val listCalls = AtomicInteger(0)
        fun msgJson(id: Long, ts: String, content: String = "m$id") =
            obj(
                "id" to id,
                "channel_id" to channelA,
                "sender_id" to "bob",
                "type" to "text",
                "content" to content,
                "metadata" to obj(),
                "is_deleted" to false,
                "created_at" to ts,
                "updated_at" to ts,
            )
        TestGateway { req ->
                when (req.requestUrl!!.encodedPath) {
                    "/channels" -> {
                        val call = listCalls.incrementAndGet()
                        if (call == 2) {
                            refreshStarted.countDown()
                            refreshGate.await(5, TimeUnit.SECONDS)
                        }
                        MockResponse()
                            .setBody(
                                obj(
                                        "channels" to
                                            listOf(
                                                wireChannelSummary(
                                                    channelA,
                                                    lastActivityAt = "2026-09-19T00:01:00.000Z",
                                                    unreadCount = 0,
                                                    lastReadMsgId = 20,
                                                    lastMessage =
                                                        msgJson(20, "2026-09-19T00:01:00.000Z"),
                                                )
                                            ),
                                        "next_cursor" to null,
                                    )
                                    .toString()
                            )
                    }
                    "/channels/unread" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to 1,
                                        "unread_messages" to 2,
                                        "capped" to false,
                                    )
                                    .toString()
                            )
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition { !store.state.value.loading }
                        val refreshJob = launch(Dispatchers.Default) { store.refresh() }
                        assertTrue(refreshStarted.await(5, TimeUnit.SECONDS))

                        // Arrive out-of-order while refresh is in flight: 22 first, then 21.
                        gateway.send(
                            obj(
                                "type" to "message.new",
                                "channel_id" to channelA,
                                "id" to 22,
                                "sender_id" to "bob",
                                "msg_type" to "text",
                                "content" to "m22",
                                "metadata" to obj(),
                                "client_msg_id" to "11111111-1111-4111-8111-111111111022",
                                "created_at" to "2026-09-19T00:03:00.000Z",
                            )
                        )
                        gateway.send(
                            obj(
                                "type" to "message.new",
                                "channel_id" to channelA,
                                "id" to 21,
                                "sender_id" to "bob",
                                "msg_type" to "text",
                                "content" to "m21",
                                "metadata" to obj(),
                                "client_msg_id" to "11111111-1111-4111-8111-111111111021",
                                "created_at" to "2026-09-19T00:02:00.000Z",
                            )
                        )
                        awaitCondition {
                            store.state.value.channels.singleOrNull()?.unreadCount == 2
                        }

                        // Complete refresh with base snapshot at msg 20 -> both 22 and 21 replay!
                        refreshGate.countDown()
                        refreshJob.join()
                        val ch = store.state.value.channels.single()
                        assertEquals(22L, ch.lastMessage?.id)
                        assertEquals(2, ch.unreadCount)
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }

        // Part 2: Delayed older live message 21 after REST 22 / unread 2 stays 2 (never 3).
        val reconcileStarted = CountDownLatch(1)
        val reconcileGate = CountDownLatch(1)
        val part2Calls = AtomicInteger(0)
        TestGateway { req ->
                when (req.requestUrl!!.encodedPath) {
                    "/channels" -> {
                        val call = part2Calls.incrementAndGet()
                        if (call == 2) {
                            reconcileStarted.countDown()
                            reconcileGate.await(5, TimeUnit.SECONDS)
                        }
                        MockResponse()
                            .setBody(
                                obj(
                                        "channels" to
                                            listOf(
                                                wireChannelSummary(
                                                    channelA,
                                                    lastActivityAt = "2026-09-19T00:03:00.000Z",
                                                    unreadCount = 2,
                                                    lastReadMsgId = 20,
                                                    lastMessage =
                                                        msgJson(22, "2026-09-19T00:03:00.000Z"),
                                                )
                                            ),
                                        "next_cursor" to null,
                                    )
                                    .toString()
                            )
                    }
                    "/channels/unread" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to 1,
                                        "unread_messages" to 2,
                                        "capped" to false,
                                    )
                                    .toString()
                            )
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition { !store.state.value.loading }
                        assertEquals(2, store.state.value.channels.single().unreadCount)

                        // Delayed older msg 21 arrives after REST already committed msg 22 / unread
                        // 2.
                        gateway.send(
                            obj(
                                "type" to "message.new",
                                "channel_id" to channelA,
                                "id" to 21,
                                "sender_id" to "bob",
                                "msg_type" to "text",
                                "content" to "m21",
                                "metadata" to obj(),
                                "client_msg_id" to "11111111-1111-4111-8111-111111111221",
                                "created_at" to "2026-09-19T00:02:00.000Z",
                            )
                        )
                        // Silent reconciliation is scheduled, and unreadCount stays 2 (never 3).
                        assertTrue(reconcileStarted.await(5, TimeUnit.SECONDS))
                        assertEquals(2, store.state.value.channels.single().unreadCount)

                        reconcileGate.countDown()
                        awaitCondition { !store.state.value.loading && part2Calls.get() >= 2 }
                        assertEquals(2, store.state.value.channels.single().unreadCount)
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun channelMovingAcrossPageBoundariesDuringRefreshIsRescuedAndReconciled() = runBlocking {
        val round1Page2Started = CountDownLatch(1)
        val round1Page2Gate = CountDownLatch(1)
        val round2Page1Started = CountDownLatch(1)
        val round2Page1Gate = CountDownLatch(1)
        val page1Calls = AtomicInteger(0)
        val page2Calls = AtomicInteger(0)
        TestGateway { req ->
                val url = req.requestUrl!!
                when (url.encodedPath) {
                    "/channels" -> {
                        if (url.queryParameter("cursor") == "p2") {
                            val p2 = page2Calls.incrementAndGet()
                            when (p2) {
                                1 ->
                                    MockResponse()
                                        .setBody(
                                            obj(
                                                    "channels" to
                                                        listOf(
                                                            wireChannelSummary(
                                                                channelB,
                                                                lastActivityAt =
                                                                    "2026-09-19T00:01:00.000Z",
                                                                lastMessage =
                                                                    obj(
                                                                        "id" to 10,
                                                                        "channel_id" to channelB,
                                                                        "sender_id" to "bob",
                                                                        "type" to "text",
                                                                        "content" to "old",
                                                                        "metadata" to obj(),
                                                                        "is_deleted" to false,
                                                                        "created_at" to
                                                                            "2026-09-19T00:01:00.000Z",
                                                                        "updated_at" to
                                                                            "2026-09-19T00:01:00.000Z",
                                                                    ),
                                                            )
                                                        ),
                                                    "next_cursor" to "p3",
                                                )
                                                .toString()
                                        )
                                2 -> {
                                    // During multi-page refresh round 1, channelB moved up to
                                    // page 1 so page 2 now returns channelC instead of channelB!
                                    round1Page2Started.countDown()
                                    round1Page2Gate.await(5, TimeUnit.SECONDS)
                                    MockResponse()
                                        .setBody(
                                            obj(
                                                    "channels" to
                                                        listOf(
                                                            wireChannelSummary(
                                                                channelC,
                                                                lastActivityAt =
                                                                    "2026-09-19T00:00:30.000Z",
                                                            )
                                                        ),
                                                    "next_cursor" to null,
                                                )
                                                .toString()
                                        )
                                }
                                else ->
                                    MockResponse()
                                        .setBody(
                                            obj(
                                                    "channels" to
                                                        listOf(
                                                            wireChannelSummary(
                                                                channelA,
                                                                lastActivityAt =
                                                                    "2026-09-19T00:02:00.000Z",
                                                            )
                                                        ),
                                                    "next_cursor" to null,
                                                )
                                                .toString()
                                        )
                            }
                        } else {
                            val p1 = page1Calls.incrementAndGet()
                            if (p1 >= 3) {
                                // Trailing reconciliation refresh (round 2) now sees channelB on
                                // page 1.
                                round2Page1Started.countDown()
                                round2Page1Gate.await(5, TimeUnit.SECONDS)
                                MockResponse()
                                    .setBody(
                                        obj(
                                                "channels" to
                                                    listOf(
                                                        wireChannelSummary(
                                                            channelB,
                                                            lastActivityAt =
                                                                "2026-09-19T00:05:00.000Z",
                                                            unreadCount = 1,
                                                            lastMessage =
                                                                obj(
                                                                    "id" to 11,
                                                                    "channel_id" to channelB,
                                                                    "sender_id" to "bob",
                                                                    "type" to "text",
                                                                    "content" to "bumped",
                                                                    "metadata" to obj(),
                                                                    "is_deleted" to false,
                                                                    "created_at" to
                                                                        "2026-09-19T00:05:00.000Z",
                                                                    "updated_at" to
                                                                        "2026-09-19T00:05:00.000Z",
                                                                ),
                                                        )
                                                    ),
                                                "next_cursor" to "p2",
                                            )
                                            .toString()
                                    )
                            } else {
                                MockResponse()
                                    .setBody(
                                        obj(
                                                "channels" to
                                                    listOf(
                                                        wireChannelSummary(
                                                            channelA,
                                                            lastActivityAt =
                                                                "2026-09-19T00:02:00.000Z",
                                                        )
                                                    ),
                                                "next_cursor" to "p2",
                                            )
                                            .toString()
                                    )
                            }
                        }
                    }
                    "/channels/unread" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to 1,
                                        "unread_messages" to 1,
                                        "capped" to false,
                                    )
                                    .toString()
                            )
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(limit = 1, refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition { !store.state.value.loading }
                        store.loadMore()
                        assertEquals(
                            listOf(channelA, channelB),
                            store.state.value.channels.map { it.id },
                        )

                        // Trigger silent multi-page refresh (resetWindow = false -> 2 pages).
                        gateway.send(
                            obj(
                                "type" to "channel.capabilities",
                                "channel_id" to channelA,
                                "capabilities" to listOf("channel.read", "message.send"),
                            )
                        )
                        assertTrue(round1Page2Started.await(5, TimeUnit.SECONDS))

                        // Live message 11 arrives on channelB while page 2 is in flight.
                        gateway.send(
                            obj(
                                "type" to "message.new",
                                "channel_id" to channelB,
                                "id" to 11,
                                "sender_id" to "bob",
                                "msg_type" to "text",
                                "content" to "bumped",
                                "metadata" to obj(),
                                "client_msg_id" to "11111111-1111-4111-8111-111111111011",
                                "created_at" to "2026-09-19T00:05:00.000Z",
                            )
                        )
                        awaitCondition {
                            store.state.value.channels.firstOrNull()?.id == channelB &&
                                store.state.value.channels.firstOrNull()?.lastMessage?.id == 11L
                        }

                        // Complete round 1 page 2 (which omitted channelB because it moved to page
                        // 1) -> channelB must be rescued immediately and trigger trailing round 2!
                        round1Page2Gate.countDown()
                        assertTrue(round2Page1Started.await(5, TimeUnit.SECONDS))
                        val rescuedB = store.state.value.channels.firstOrNull()
                        assertEquals(channelB, rescuedB?.id)
                        assertEquals(11L, rescuedB?.lastMessage?.id)
                        assertEquals(1, rescuedB?.unreadCount)

                        // Release trailing round 2 -> settles cleanly to [channelB, channelA].
                        round2Page1Gate.countDown()
                        awaitCondition {
                            store.state.value.channels.map { it.id } == listOf(channelB, channelA)
                        }
                        assertEquals(11L, store.state.value.channels.first().lastMessage?.id)
                        assertEquals(1, store.state.value.channels.first().unreadCount)
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun visibilityChangingMessageUpdatedReconcilesPreviewAndUnread() = runBlocking {
        val restricted = AtomicBoolean(false)
        TestGateway { req ->
                when (req.requestUrl!!.encodedPath) {
                    "/channels" -> {
                        val msg =
                            if (restricted.get()) {
                                obj(
                                    "id" to 39,
                                    "channel_id" to channelA,
                                    "sender_id" to "bob",
                                    "type" to "text",
                                    "content" to "previous visible",
                                    "metadata" to obj(),
                                    "is_deleted" to false,
                                    "created_at" to "2026-09-19T00:04:00.000Z",
                                    "updated_at" to "2026-09-19T00:04:00.000Z",
                                )
                            } else {
                                obj(
                                    "id" to 40,
                                    "channel_id" to channelA,
                                    "sender_id" to "bob",
                                    "type" to "text",
                                    "content" to "initially visible",
                                    "metadata" to obj(),
                                    "is_deleted" to false,
                                    "created_at" to "2026-09-19T00:05:00.000Z",
                                    "updated_at" to "2026-09-19T00:05:00.000Z",
                                )
                            }
                        MockResponse()
                            .setBody(
                                obj(
                                        "channels" to
                                            listOf(
                                                wireChannelSummary(
                                                    channelA,
                                                    lastActivityAt =
                                                        if (restricted.get()) {
                                                            "2026-09-19T00:04:00.000Z"
                                                        } else {
                                                            "2026-09-19T00:05:00.000Z"
                                                        },
                                                    unreadCount = if (restricted.get()) 0 else 1,
                                                    lastMessage = msg,
                                                )
                                            ),
                                        "next_cursor" to null,
                                    )
                                    .toString()
                            )
                    }
                    "/channels/unread" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to if (restricted.get()) 0 else 1,
                                        "unread_messages" to if (restricted.get()) 0 else 1,
                                        "capped" to false,
                                    )
                                    .toString()
                            )
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition {
                            !store.state.value.loading && !store.unreadState.value.loading
                        }
                        assertEquals(40L, store.state.value.channels.single().lastMessage?.id)
                        assertEquals(1, store.unreadState.value.unreadMessages)

                        // Edit adds metadata.visible_to excluding alice -> silent refresh recovers
                        // preview 39 and updates unread summary to 0.
                        restricted.set(true)
                        gateway.send(
                            obj(
                                "type" to "message.updated",
                                "id" to 40,
                                "channel_id" to channelA,
                                "content" to "restricted",
                                "metadata" to obj("visible_to" to listOf("carol")),
                                "updated_at" to "2026-09-19T00:06:00.000Z",
                            )
                        )
                        awaitCondition {
                            store.state.value.channels.singleOrNull()?.lastMessage?.id == 39L &&
                                store.unreadState.value.unreadMessages == 0
                        }
                        val ch = store.state.value.channels.single()
                        assertEquals("previous visible", ch.lastMessage?.content)
                        assertEquals(0, ch.unreadCount)
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun deletionTombstonesArePinnedDuringInFlightRestBeyond200Deletes() = runBlocking {
        val refreshStarted = CountDownLatch(1)
        val refreshGate = CountDownLatch(1)
        val followUpStarted = CountDownLatch(1)
        val followUpGate = CountDownLatch(1)
        val listCalls = AtomicInteger(0)
        TestGateway { req ->
                when (req.requestUrl!!.encodedPath) {
                    "/channels" -> {
                        val call = listCalls.incrementAndGet()
                        val msg =
                            when (call) {
                                1 ->
                                    obj(
                                        "id" to 30,
                                        "channel_id" to channelA,
                                        "sender_id" to "bob",
                                        "type" to "text",
                                        "content" to "secret",
                                        "metadata" to obj(),
                                        "is_deleted" to false,
                                        "created_at" to "2026-09-19T00:05:00.000Z",
                                        "updated_at" to "2026-09-19T00:05:00.000Z",
                                    )
                                2 -> {
                                    refreshStarted.countDown()
                                    refreshGate.await(5, TimeUnit.SECONDS)
                                    // Stale snapshot still containing deleted msg 30!
                                    obj(
                                        "id" to 30,
                                        "channel_id" to channelA,
                                        "sender_id" to "bob",
                                        "type" to "text",
                                        "content" to "secret",
                                        "metadata" to obj(),
                                        "is_deleted" to false,
                                        "created_at" to "2026-09-19T00:05:00.000Z",
                                        "updated_at" to "2026-09-19T00:05:00.000Z",
                                    )
                                }
                                else -> {
                                    followUpStarted.countDown()
                                    followUpGate.await(5, TimeUnit.SECONDS)
                                    obj(
                                        "id" to 29,
                                        "channel_id" to channelA,
                                        "sender_id" to "bob",
                                        "type" to "text",
                                        "content" to "older",
                                        "metadata" to obj(),
                                        "is_deleted" to false,
                                        "created_at" to "2026-09-19T00:04:00.000Z",
                                        "updated_at" to "2026-09-19T00:04:00.000Z",
                                    )
                                }
                            }
                        MockResponse()
                            .setBody(
                                obj(
                                        "channels" to
                                            listOf(
                                                wireChannelSummary(
                                                    channelA,
                                                    lastActivityAt = "2026-09-19T00:05:00.000Z",
                                                    lastMessage = msg,
                                                )
                                            ),
                                        "next_cursor" to null,
                                    )
                                    .toString()
                            )
                    }
                    "/channels/unread" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to 0,
                                        "unread_messages" to 0,
                                        "capped" to false,
                                    )
                                    .toString()
                            )
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition { !store.state.value.loading }
                        assertEquals(
                            "secret",
                            store.state.value.channels.single().lastMessage?.content,
                        )

                        // Start refresh (call #2) which will return stale msg 30.
                        val refreshJob = launch(Dispatchers.Default) { store.refresh() }
                        assertTrue(refreshStarted.await(5, TimeUnit.SECONDS))

                        // Delete msg 30 plus 204 more messages (205 tombstones total) while REST
                        // is in flight -> msg 30 tombstone must remain pinned!
                        gateway.send(
                            obj("type" to "message.deleted", "channel_id" to channelA, "id" to 30)
                        )
                        for (id in 1001L..1204L) {
                            gateway.send(
                                obj(
                                    "type" to "message.deleted",
                                    "channel_id" to channelA,
                                    "id" to id,
                                )
                            )
                        }
                        // Sentinel event ensures all 205 deletions have been processed in order.
                        gateway.send(
                            obj(
                                "type" to "participant.updated",
                                "channel_id" to channelA,
                                "user_id" to "bob",
                                "role" to "admin",
                                "metadata" to obj(),
                                "joined_at" to "2026-09-19T00:00:00.000Z",
                            )
                        )
                        awaitCondition {
                            store.state.value.channels
                                .singleOrNull()
                                ?.participants
                                ?.firstOrNull { it.userId == "bob" }
                                ?.role == "admin"
                        }

                        // Release stale call #2 -> msg 30 MUST still be scrubbed (not resurrected!)
                        // and trigger follow-up call #3.
                        refreshGate.countDown()
                        refreshJob.join()
                        assertTrue(followUpStarted.await(5, TimeUnit.SECONDS))
                        val scrubbed = store.state.value.channels.single().lastMessage
                        assertEquals(30L, scrubbed?.id)
                        assertEquals(true, scrubbed?.isDeleted)
                        assertEquals("", scrubbed?.content)

                        // Release follow-up call #3 -> settles on msg 29.
                        followUpGate.countDown()
                        awaitCondition {
                            store.state.value.channels.singleOrNull()?.lastMessage?.id == 29L
                        }
                        assertEquals(
                            "older",
                            store.state.value.channels.single().lastMessage?.content,
                        )
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun preservesReadAndNonLastDeletionDuringInitialLoadAndPagination() = runBlocking {
        fun msg21(channelId: String) =
            obj(
                "id" to 21,
                "channel_id" to channelId,
                "sender_id" to "bob",
                "type" to "text",
                "content" to "latest",
                "metadata" to obj(),
                "is_deleted" to false,
                "created_at" to "2026-09-19T00:05:00.000Z",
                "updated_at" to "2026-09-19T00:05:00.000Z",
            )

        val scenarios =
            listOf(
                "p2_read_full",
                "p2_read_partial",
                "p2_delete_unread",
                "p1_read_full",
                "p1_read_partial",
                "p1_delete_unread",
            )
        for (scenario in scenarios) {
            val isPage1 = scenario.startsWith("p1_")
            val targetChannel = if (isPage1) channelA else channelB
            val staleSummary =
                wireChannelSummary(
                    targetChannel,
                    lastActivityAt = "2026-09-19T00:05:00.000Z",
                    unreadCount = 2,
                    lastReadMsgId = 19,
                    lastMessage = msg21(targetChannel),
                )
            val reconciledSummary =
                wireChannelSummary(
                    targetChannel,
                    lastActivityAt = "2026-09-19T00:05:00.000Z",
                    unreadCount = if (scenario.endsWith("read_full")) 0 else 1,
                    lastReadMsgId =
                        when {
                            scenario.endsWith("read_full") -> 21
                            scenario.endsWith("read_partial") -> 20
                            else -> 19
                        },
                    lastMessage = msg21(targetChannel),
                )

            val deferredStarted = CountDownLatch(1)
            val deferredGate = CountDownLatch(1)
            val rootCalls = AtomicInteger(0)
            val p2Calls = AtomicInteger(0)
            val unreadCalls = AtomicInteger(0)

            TestGateway { req ->
                    val url = req.requestUrl!!
                    when (url.encodedPath) {
                        "/channels" -> {
                            if (isPage1) {
                                val call = rootCalls.incrementAndGet()
                                if (call == 1) {
                                    deferredStarted.countDown()
                                    deferredGate.await(5, TimeUnit.SECONDS)
                                    MockResponse()
                                        .setBody(
                                            obj(
                                                    "channels" to listOf(staleSummary),
                                                    "next_cursor" to null,
                                                )
                                                .toString()
                                        )
                                } else {
                                    MockResponse()
                                        .setBody(
                                            obj(
                                                    "channels" to listOf(reconciledSummary),
                                                    "next_cursor" to null,
                                                )
                                                .toString()
                                        )
                                }
                            } else if (url.queryParameter("cursor") == "p2") {
                                val call = p2Calls.incrementAndGet()
                                if (call == 1) {
                                    deferredStarted.countDown()
                                    deferredGate.await(5, TimeUnit.SECONDS)
                                    MockResponse()
                                        .setBody(
                                            obj(
                                                    "channels" to listOf(staleSummary),
                                                    "next_cursor" to null,
                                                )
                                                .toString()
                                        )
                                } else {
                                    MockResponse()
                                        .setBody(
                                            obj(
                                                    "channels" to listOf(reconciledSummary),
                                                    "next_cursor" to null,
                                                )
                                                .toString()
                                        )
                                }
                            } else {
                                MockResponse()
                                    .setBody(
                                        obj(
                                                "channels" to
                                                    listOf(
                                                        wireChannelSummary(
                                                            channelA,
                                                            lastActivityAt =
                                                                "2026-09-19T00:06:00.000Z",
                                                        )
                                                    ),
                                                "next_cursor" to "p2",
                                            )
                                            .toString()
                                    )
                            }
                        }
                        "/channels/unread" -> {
                            unreadCalls.incrementAndGet()
                            MockResponse()
                                .setBody(
                                    obj(
                                            "unread_channels" to 1,
                                            "unread_messages" to 1,
                                            "capped" to false,
                                        )
                                        .toString()
                                )
                        }
                        else -> MockResponse().setResponseCode(404)
                    }
                }
                .use { gateway ->
                    val client = KithwireChatClient(gateway.url) { "token" }
                    try {
                        client.connect("alice")
                        val store =
                            KithwireChannelListStore(
                                client,
                                ChannelListStoreOptions(refreshDebounceMs = 0),
                            )
                        try {
                            if (isPage1) {
                                assertTrue(deferredStarted.await(5, TimeUnit.SECONDS))
                                awaitCondition { !store.unreadState.value.loading }
                                val unreadBeforeEvent = unreadCalls.get()
                                when (scenario) {
                                    "p1_read_full" ->
                                        gateway.send(
                                            obj(
                                                "type" to "read.updated",
                                                "channel_id" to channelA,
                                                "user_id" to "alice",
                                                "last_read_msg_id" to 21,
                                            )
                                        )
                                    "p1_read_partial" ->
                                        gateway.send(
                                            obj(
                                                "type" to "read.updated",
                                                "channel_id" to channelA,
                                                "user_id" to "alice",
                                                "last_read_msg_id" to 20,
                                            )
                                        )
                                    "p1_delete_unread" ->
                                        gateway.send(
                                            obj(
                                                "type" to "message.deleted",
                                                "channel_id" to channelA,
                                                "id" to 20,
                                            )
                                        )
                                }
                                // Both read.updated and message.deleted trigger an unread refresh,
                                // guaranteeing the store processed the event before page 1 lands.
                                awaitCondition { unreadCalls.get() > unreadBeforeEvent }
                                deferredGate.countDown()
                                val expectedUnread = if (scenario == "p1_read_full") 0 else 1
                                awaitCondition {
                                    !store.state.value.loading &&
                                        store.state.value.channels.singleOrNull()?.unreadCount ==
                                            expectedUnread
                                }
                                assertEquals(
                                    "Failed scenario $scenario",
                                    expectedUnread,
                                    store.state.value.channels.single().unreadCount,
                                )
                            } else {
                                awaitCondition {
                                    !store.state.value.loading && !store.unreadState.value.loading
                                }
                                val loadMoreJob = launch(Dispatchers.Default) { store.loadMore() }
                                assertTrue(deferredStarted.await(5, TimeUnit.SECONDS))
                                val unreadBeforeEvent = unreadCalls.get()
                                when (scenario) {
                                    "p2_read_full" ->
                                        gateway.send(
                                            obj(
                                                "type" to "read.updated",
                                                "channel_id" to channelB,
                                                "user_id" to "alice",
                                                "last_read_msg_id" to 21,
                                            )
                                        )
                                    "p2_read_partial" ->
                                        gateway.send(
                                            obj(
                                                "type" to "read.updated",
                                                "channel_id" to channelB,
                                                "user_id" to "alice",
                                                "last_read_msg_id" to 20,
                                            )
                                        )
                                    "p2_delete_unread" ->
                                        gateway.send(
                                            obj(
                                                "type" to "message.deleted",
                                                "channel_id" to channelB,
                                                "id" to 20,
                                            )
                                        )
                                }
                                awaitCondition { unreadCalls.get() > unreadBeforeEvent }
                                deferredGate.countDown()
                                loadMoreJob.join()
                                val expectedUnread = if (scenario == "p2_read_full") 0 else 1
                                awaitCondition {
                                    store.state.value.channels
                                        .find { it.id == channelB }
                                        ?.unreadCount == expectedUnread
                                }
                                val chB =
                                    requireNotNull(
                                        store.state.value.channels.find { it.id == channelB }
                                    )
                                assertEquals(
                                    "Failed scenario $scenario",
                                    expectedUnread,
                                    chB.unreadCount,
                                )
                            }
                        } finally {
                            store.close()
                        }
                    } finally {
                        client.close()
                    }
                }
        }
    }

    @Test
    fun cappedUnreadSummaryRefreshesOnOutgoingAndSystemMessages() = runBlocking {
        val unreadCalls = AtomicInteger(0)
        TestGateway { req ->
                when (req.requestUrl!!.encodedPath) {
                    "/channels" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "channels" to listOf(wireChannelSummary(channelA)),
                                        "next_cursor" to null,
                                    )
                                    .toString()
                            )
                    "/channels/unread" -> {
                        val call = unreadCalls.incrementAndGet()
                        val (channels, messages) =
                            when (call) {
                                1 -> 1 to 1
                                2 -> 0 to 0
                                else -> 1 to 2
                            }
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to channels,
                                        "unread_messages" to messages,
                                        "capped" to true,
                                    )
                                    .toString()
                            )
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition {
                            !store.state.value.loading && !store.unreadState.value.loading
                        }
                        assertEquals(1, store.unreadState.value.unreadMessages)
                        assertTrue(store.unreadState.value.capped)

                        // Outgoing message when capped -> triggers unread summary refresh.
                        gateway.send(
                            obj(
                                "type" to "message.new",
                                "channel_id" to channelB,
                                "id" to 50,
                                "sender_id" to "alice",
                                "msg_type" to "text",
                                "content" to "outgoing",
                                "metadata" to obj(),
                                "client_msg_id" to "11111111-1111-4111-8111-111111111050",
                                "created_at" to "2026-09-19T00:05:00.000Z",
                            )
                        )
                        awaitCondition {
                            unreadCalls.get() >= 2 && store.unreadState.value.unreadMessages == 0
                        }
                        assertEquals(2, unreadCalls.get())

                        // System message when capped -> triggers unread summary refresh.
                        gateway.send(
                            obj(
                                "type" to "message.new",
                                "channel_id" to channelB,
                                "id" to 51,
                                "sender_id" to "bob",
                                "msg_type" to "system",
                                "content" to "system notice",
                                "metadata" to obj(),
                                "client_msg_id" to "11111111-1111-4111-8111-111111111051",
                                "created_at" to "2026-09-19T00:06:00.000Z",
                            )
                        )
                        awaitCondition {
                            unreadCalls.get() >= 3 && store.unreadState.value.unreadMessages == 2
                        }
                        assertEquals(3, unreadCalls.get())
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun duplicateLiveMessageAfter200InterveningOutgoingMessagesStaysUnreadOne() = runBlocking {
        val listCalls = AtomicInteger(0)
        val reconcileStarted = CountDownLatch(1)
        val reconcileGate = CountDownLatch(1)
        TestGateway { req ->
                when (req.requestUrl!!.encodedPath) {
                    "/channels" -> {
                        val call = listCalls.incrementAndGet()
                        if (call == 2) {
                            reconcileStarted.countDown()
                            reconcileGate.await(5, TimeUnit.SECONDS)
                        }
                        val lastId = if (call == 1) 19 else 220
                        val unread = if (call == 1) 0 else 1
                        MockResponse()
                            .setBody(
                                obj(
                                        "channels" to
                                            listOf(
                                                wireChannelSummary(
                                                    channelA,
                                                    lastActivityAt = "2026-09-19T00:01:00.000Z",
                                                    unreadCount = unread,
                                                    lastReadMsgId = 19,
                                                    lastMessage =
                                                        obj(
                                                            "id" to lastId,
                                                            "channel_id" to channelA,
                                                            "sender_id" to "alice",
                                                            "type" to "text",
                                                            "content" to "m$lastId",
                                                            "metadata" to obj(),
                                                            "is_deleted" to false,
                                                            "created_at" to
                                                                "2026-09-19T00:01:00.000Z",
                                                            "updated_at" to
                                                                "2026-09-19T00:01:00.000Z",
                                                        ),
                                                )
                                            ),
                                        "next_cursor" to null,
                                    )
                                    .toString()
                            )
                    }
                    "/channels/unread" ->
                        MockResponse()
                            .setBody(
                                obj(
                                        "unread_channels" to 1,
                                        "unread_messages" to 1,
                                        "capped" to false,
                                    )
                                    .toString()
                            )
                    else -> MockResponse().setResponseCode(404)
                }
            }
            .use { gateway ->
                val client = KithwireChatClient(gateway.url) { "token" }
                try {
                    client.connect("alice")
                    val store =
                        KithwireChannelListStore(
                            client,
                            ChannelListStoreOptions(refreshDebounceMs = 0),
                        )
                    try {
                        awaitCondition {
                            !store.state.value.loading && !store.unreadState.value.loading
                        }
                        assertEquals(0, store.state.value.channels.single().unreadCount)

                        // Incoming msg 20 -> unread becomes 1.
                        gateway.send(
                            obj(
                                "type" to "message.new",
                                "channel_id" to channelA,
                                "id" to 20,
                                "sender_id" to "bob",
                                "msg_type" to "text",
                                "content" to "m20",
                                "metadata" to obj(),
                                "client_msg_id" to "11111111-1111-4111-8111-111111111020",
                                "created_at" to "2026-09-19T00:02:00.000Z",
                            )
                        )
                        awaitCondition {
                            store.state.value.channels.singleOrNull()?.unreadCount == 1
                        }

                        // 200 outgoing messages evict 20 from seenMsgIds.
                        for (id in 21..220) {
                            gateway.send(
                                obj(
                                    "type" to "message.new",
                                    "channel_id" to channelA,
                                    "id" to id,
                                    "sender_id" to "alice",
                                    "msg_type" to "text",
                                    "content" to "out$id",
                                    "metadata" to obj(),
                                    "client_msg_id" to
                                        "11111111-1111-4111-8111-${id.toString().padStart(12, '0')}",
                                    "created_at" to "2026-09-19T00:03:00.000Z",
                                )
                            )
                        }
                        awaitCondition {
                            store.state.value.channels.singleOrNull()?.lastMessage?.id == 220L
                        }
                        assertEquals(1, store.state.value.channels.single().unreadCount)

                        // Duplicate incoming msg 20 must NOT bump unread to 2, and schedules
                        // silent reconciliation instead.
                        gateway.send(
                            obj(
                                "type" to "message.new",
                                "channel_id" to channelA,
                                "id" to 20,
                                "sender_id" to "bob",
                                "msg_type" to "text",
                                "content" to "m20",
                                "metadata" to obj(),
                                "client_msg_id" to "11111111-1111-4111-8111-111111111020",
                                "created_at" to "2026-09-19T00:02:00.000Z",
                            )
                        )
                        assertTrue(reconcileStarted.await(5, TimeUnit.SECONDS))
                        assertEquals(1, store.state.value.channels.single().unreadCount)

                        reconcileGate.countDown()
                        awaitCondition { listCalls.get() >= 2 && !store.state.value.loading }
                        assertEquals(1, store.state.value.channels.single().unreadCount)
                    } finally {
                        store.close()
                    }
                } finally {
                    client.close()
                }
            }
    }

    @Test
    fun outgoingMessageDuringInFlightSilentUnreadRefreshSchedulesTrailingReconciliation() =
        runBlocking {
            val unreadCalls = AtomicInteger(0)
            val silentStarted = CountDownLatch(1)
            val silentGate = CountDownLatch(1)

            TestGateway { req ->
                    when (req.requestUrl!!.encodedPath) {
                        "/channels/unread" -> {
                            when (unreadCalls.incrementAndGet()) {
                                1 ->
                                    MockResponse()
                                        .setBody(
                                            obj(
                                                    "unread_channels" to 1,
                                                    "unread_messages" to 1,
                                                    "capped" to false,
                                                )
                                                .toString()
                                        )
                                2 -> {
                                    silentStarted.countDown()
                                    silentGate.await(5, TimeUnit.SECONDS)
                                    MockResponse()
                                        .setBody(
                                            obj(
                                                    "unread_channels" to 1,
                                                    "unread_messages" to 1,
                                                    "capped" to true,
                                                )
                                                .toString()
                                        )
                                }
                                else ->
                                    MockResponse()
                                        .setBody(
                                            obj(
                                                    "unread_channels" to 0,
                                                    "unread_messages" to 0,
                                                    "capped" to true,
                                                )
                                                .toString()
                                        )
                            }
                        }
                        else ->
                            MockResponse()
                                .setBody(
                                    obj(
                                            "channels" to listOf(wireChannelSummary(channelA)),
                                            "next_cursor" to null,
                                        )
                                        .toString()
                                )
                    }
                }
                .use { gateway ->
                    val client = KithwireChatClient(gateway.url) { "token" }
                    try {
                        client.connect("alice")
                        val store =
                            KithwireChannelListStore(
                                client = client,
                                options =
                                    ChannelListStoreOptions(
                                        refreshDebounceMs = 0L,
                                        autoLoad = false,
                                    ),
                            )
                        try {
                            store.refresh()
                            assertEquals(1, store.unreadState.value.unreadMessages)
                            assertFalse(store.unreadState.value.capped)
                            assertFalse(store.unreadState.value.loading)

                            // Trigger a silent unread refresh (loading stays false,
                            // activeUnreadToken != null).
                            gateway.send(
                                obj(
                                    "type" to "message.deleted",
                                    "channel_id" to channelA,
                                    "id" to 1,
                                )
                            )
                            assertTrue(silentStarted.await(5, TimeUnit.SECONDS))
                            assertFalse(store.unreadState.value.loading)

                            // Outgoing message arrives while silent refresh is still in flight.
                            gateway.send(
                                obj(
                                    "type" to "message.new",
                                    "channel_id" to channelA,
                                    "id" to 60,
                                    "sender_id" to "alice",
                                    "msg_type" to "text",
                                    "content" to "outgoing during silent refresh",
                                    "metadata" to obj(),
                                    "client_msg_id" to "11111111-1111-4111-8111-111111111060",
                                    "created_at" to "2026-09-19T00:05:00.000Z",
                                )
                            )
                            awaitCondition {
                                store.state.value.channels.singleOrNull()?.lastMessage?.id == 60L
                            }

                            silentGate.countDown()
                            awaitCondition {
                                unreadCalls.get() >= 3 &&
                                    store.unreadState.value.unreadMessages == 0
                            }
                            assertEquals(0, store.unreadState.value.unreadMessages)
                        } finally {
                            store.close()
                        }
                    } finally {
                        client.close()
                    }
                }
        }
}
