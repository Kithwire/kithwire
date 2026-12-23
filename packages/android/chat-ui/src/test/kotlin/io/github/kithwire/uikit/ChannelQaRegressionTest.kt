package io.github.kithwire.uikit

import android.content.Context
import android.content.res.Configuration
import android.graphics.Rect
import android.os.Bundle
import android.os.Looper
import android.text.TextUtils
import android.view.ContextThemeWrapper
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.lifecycle.ViewModelProvider
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import io.github.kithwire.chat.*
import io.github.kithwire.uikit.modules.HeaderComponent
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Regression tests for Android P2/P3 visual QA and TalkBack 16.2 findings. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w360dp-h640dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ChannelQaRegressionTest {
    private val channel = "bbbbbbbb-0000-4000-8000-000000000001"
    private var controller: ActivityController<Host>? = null
    private var server: MockWebServer? = null
    private val sockets = CopyOnWriteArrayList<WebSocket>()
    @Volatile private var rejectWebSocket = false
    /** What the scripted gateway answers a history read with, and the sends it received. */
    private var history: List<Any> = emptyList()
    private val sent = CopyOnWriteArrayList<String>()
    private var bobMetadata = obj()

    class Host : AppCompatActivity() {
        override fun onCreate(state: Bundle?) {
            setTheme(R.style.Theme_Kithwire_Light)
            super.onCreate(state)
            setContentView(FrameLayout(this).apply { id = CONTAINER })
        }
    }

    @After
    fun tearDown() {
        controller?.pause()?.stop()?.destroy()
        controller = null
        runCatching { KithwireChat.client.close() }
        sockets.forEach { runCatching { it.close(1000, "Test complete") } }
        sockets.clear()
        server?.shutdown()
        server = null
        rejectWebSocket = false
    }

    private fun lightContext(fontScale: Float = 1.0f): Context {
        val base = RuntimeEnvironment.getApplication()
        val themed = ContextThemeWrapper(base, R.style.Theme_Kithwire_Light)
        if (fontScale == 1.0f) return themed
        val config =
            Configuration(themed.resources.configuration).apply { this.fontScale = fontScale }
        return themed.createConfigurationContext(config)
    }

    private fun views(view: View): List<View> =
        listOf(view) +
            ((view as? ViewGroup)?.let { group ->
                (0 until group.childCount).flatMap { views(group.getChildAt(it)) }
            } ?: emptyList())

    private fun texts(view: View): List<TextView> = views(view).filterIsInstance<TextView>()

    private fun bind(adapter: MessageListAdapter, position: Int, context: Context) =
        adapter.onCreateViewHolder(LinearLayout(context), adapter.getItemViewType(position)).also {
            adapter.onBindViewHolder(it, position)
        }

    private fun settle() = repeat(5) { shadowOf(Looper.getMainLooper()).idle() }

    private fun until(condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 5000
        while (!condition()) {
            check(System.currentTimeMillis() < deadline) { "Condition not met in time" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
    }

    private fun startScriptedGateway(uploadStatusCode: Int = 500): MockWebServer {
        val wsListener =
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    sockets.add(webSocket)
                    webSocket.send(
                        obj(
                                "type" to "connection.established",
                                "user_id" to "alice",
                                "connected_at" to "2026-12-17T10:00:00Z",
                            )
                            .toString()
                    )
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    val frame = kithwireJson.parseToJsonElement(text)
                    if (frame.str("type") == "message.send") sent.add(frame.str("content"))
                    if (frame.str("type") == "message.send" && frame.str("content").isNotBlank()) {
                        webSocket.send(
                            obj(
                                    "type" to "message.ack",
                                    "ref" to frame.str("ref"),
                                    "channel_id" to frame.str("channel_id"),
                                    "client_msg_id" to frame.str("client_msg_id"),
                                    "id" to 9001L,
                                    "created_at" to "2026-12-17T12:00:00Z",
                                )
                                .toString()
                        )
                    }
                }
            }
        return MockWebServer()
            .apply {
                dispatcher =
                    object : Dispatcher() {
                        override fun dispatch(request: RecordedRequest): MockResponse {
                            val path = request.requestUrl!!.encodedPath
                            return when {
                                path == "/ws" ->
                                    if (rejectWebSocket) MockResponse().setResponseCode(503)
                                    else MockResponse().withWebSocketUpgrade(wsListener)
                                path.endsWith("/read") ->
                                    MockResponse()
                                        .setBody(obj("receipts" to emptyList<Any>()).toString())
                                path.endsWith("/messages") ->
                                    MockResponse()
                                        .setBody(
                                            obj("messages" to history, "has_more" to false)
                                                .toString()
                                        )
                                path.endsWith("/uploads") ->
                                    MockResponse().setResponseCode(uploadStatusCode)
                                else ->
                                    MockResponse()
                                        .setBody(
                                            obj(
                                                    "id" to channel,
                                                    "type" to "group",
                                                    "status" to "active",
                                                    "metadata" to obj("name" to "Room"),
                                                    "participants" to
                                                        listOf(
                                                            obj(
                                                                "user_id" to "alice",
                                                                "role" to "member",
                                                                "nickname" to "Alice",
                                                            ),
                                                            obj(
                                                                "user_id" to "bob",
                                                                "role" to "member",
                                                                "nickname" to "Bob",
                                                                "metadata" to bobMetadata,
                                                            ),
                                                        ),
                                                )
                                                .toString()
                                        )
                            }
                        }
                    }
                start()
            }
            .also { server = it }
    }

    private fun mountWithGateway(uploadStatusCode: Int = 500): KithwireChannelFragment {
        val mockServer = startScriptedGateway(uploadStatusCode)
        KithwireChat.init(
            RuntimeEnvironment.getApplication(),
            object : KithwireChatAdapter {
                override val baseUrl = mockServer.url("/").toString()
                override val userId = "alice"

                override suspend fun tokenProvider() = "token"
            },
        )
        runBlocking { KithwireChat.client.connect("alice") }
        controller = Robolectric.buildActivity(Host::class.java).setup()
        val fragment = KithwireChannelFragment.Builder(channel).build()
        controller!!
            .get()
            .supportFragmentManager
            .beginTransaction()
            .replace(CONTAINER, fragment)
            .commitNow()
        val model = ViewModelProvider(fragment)[ChannelViewModel::class.java]
        until { !model.loading.value }
        settle()
        return fragment
    }

    private fun offerReplies() {
        bobMetadata = obj("agent" to true)
        history =
            listOf(
                obj(
                    "id" to 7,
                    "channel_id" to channel,
                    "sender_id" to "bob",
                    "type" to "text",
                    "content" to "Shall I book it?",
                    "metadata" to obj("suggested_replies" to listOf("Yes", "No")),
                    "client_msg_id" to "aaaaaaaa-0000-4000-8000-000000000007",
                    "created_at" to "2026-12-17T10:00:00Z",
                )
            )
    }

    private fun suggested(fragment: KithwireChannelFragment) =
        views(fragment.requireView()).filterIsInstance<SuggestedRepliesView>().flatMap { group ->
            views(group).filterIsInstance<Button>()
        }

    @Test
    fun choosingASuggestedReplySendsItAndKeepsTheDraft() {
        offerReplies()
        val fragment = mountWithGateway()
        val draft = views(fragment.requireView()).filterIsInstance<EditText>().single()
        draft.setText("A longer question")
        until { suggested(fragment).size == 2 }
        suggested(fragment).first().performClick()
        until { sent.isNotEmpty() && suggested(fragment).isEmpty() }
        assertEquals(listOf("Yes"), sent.toList())
        assertEquals("A longer question", draft.text.toString())
    }

    @Test
    fun aHostCanHoldSendsWithoutLosingTheDraft() {
        offerReplies()
        val fragment = mountWithGateway()
        val model = ViewModelProvider(fragment)[ChannelViewModel::class.java]
        val draft = views(fragment.requireView()).filterIsInstance<EditText>().single()
        val send = fragment.requireView().findViewWithTag<Button>("kithwire.send")
        draft.setText("Next question")
        until { suggested(fragment).size == 2 && send.isEnabled }
        model.sendsHeld.value = true
        until { !send.isEnabled }
        suggested(fragment).first().performClick()
        settle()
        assertEquals("Next question", draft.text.toString())
        model.sendsHeld.value = false
        until { send.isEnabled }
        send.performClick()
        until { sent.isNotEmpty() }
        assertEquals(listOf("Next question"), sent.toList())
    }

    // KW-AND-HIST-001: Earlier-page prepend across a same-day boundary rebinds boundary rows,
    // removes the stale mid-day date header, and renders timestamps/day header on older rows.
    @Test
    fun earlierPagePrependAcrossSameDayBoundaryRebindsHeadersAndTimestamps() {
        val context = lightContext()
        val sameDayHeader =
            requireNotNull(localDay("2026-12-17T10:00:00Z"))
                .format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
        val olderPage =
            listOf(
                Message(
                    id = 1,
                    channelId = channel,
                    senderId = "alice",
                    content = "Older morning 1",
                    createdAt = "2026-12-17T09:00:00Z",
                ),
                Message(
                    id = 2,
                    channelId = channel,
                    senderId = "bob",
                    content = "Older morning 2",
                    createdAt = "2026-12-17T09:10:00Z",
                ),
                Message(
                    id = 3,
                    channelId = channel,
                    senderId = "alice",
                    content = "Older boundary",
                    createdAt = "2026-12-17T10:00:00Z",
                ),
            )
        val newerPage =
            listOf(
                Message(
                    id = 4,
                    channelId = channel,
                    senderId = "alice",
                    content = "Newer boundary",
                    createdAt = "2026-12-17T10:01:00Z",
                ),
                Message(
                    id = 5,
                    channelId = channel,
                    senderId = "bob",
                    content = "Newer tail",
                    createdAt = "2026-12-17T10:20:00Z",
                ),
            )
        val adapter = MessageListAdapter("bob", CardRegistry())
        adapter.submit(newerPage)
        // Before prepend, id=4 is index 0 and carries the Dec 17 day header and sender label.
        val beforeBoundaryTexts = texts(bind(adapter, 0, context).stack).map { it.text.toString() }
        assertTrue(sameDayHeader in beforeBoundaryTexts)

        val changedIds = mutableListOf<Long>()
        val insertedRanges = mutableListOf<Pair<Int, Int>>()
        val trackedIds = newerPage.map { it.id }.toMutableList()
        adapter.registerAdapterDataObserver(
            object : RecyclerView.AdapterDataObserver() {
                override fun onItemRangeInserted(positionStart: Int, itemCount: Int) {
                    insertedRanges.add(positionStart to itemCount)
                    repeat(itemCount) { trackedIds.add(positionStart, -1L) }
                }

                override fun onItemRangeChanged(positionStart: Int, itemCount: Int) {
                    for (i in positionStart until positionStart + itemCount) {
                        trackedIds.getOrNull(i)?.let(changedIds::add)
                    }
                }

                override fun onItemRangeChanged(positionStart: Int, itemCount: Int, payload: Any?) {
                    for (i in positionStart until positionStart + itemCount) {
                        trackedIds.getOrNull(i)?.let(changedIds::add)
                    }
                }
            }
        )

        adapter.submit(olderPage + newerPage)

        // Old index 0 (id=4) MUST be marked changed because its date header and grouping with
        // predecessor (id=3) both changed, while unchanged tail row (id=5) is untouched.
        assertEquals(listOf(0 to 3), insertedRanges)
        assertTrue("Boundary row (id=4) must rebind, got $changedIds", 4L in changedIds)
        assertFalse("Unchanged tail row (id=5) need not rebind, got $changedIds", 5L in changedIds)

        // Verify inside a real RecyclerView as well that the live bound holders have only one
        // Dec 17 day header (at index 0) and no duplicate mid-day separator at the page boundary.
        val recycler =
            io.github.kithwire.uikit.modules.MessageListComponent(context).apply {
                this.adapter = adapter
                measure(
                    View.MeasureSpec.makeMeasureSpec(context.dp(360), View.MeasureSpec.EXACTLY),
                    View.MeasureSpec.makeMeasureSpec(context.dp(1200), View.MeasureSpec.EXACTLY),
                )
                layout(0, 0, context.dp(360), context.dp(1200))
            }
        val laidOutDateHeaders = texts(recycler).count { it.text.toString() == sameDayHeader }
        assertEquals(1, laidOutDateHeaders)

        // Only index 0 (id=1) shows the day header; no mid-day duplicate at the page boundary.
        val boundRows = (0 until adapter.itemCount).map { bind(adapter, it, context) }
        val dateHeaderIndices =
            boundRows.mapIndexedNotNull { idx, holder ->
                idx.takeIf { texts(holder.stack).any { it.text.toString() == sameDayHeader } }
            }
        assertEquals(listOf(0), dateHeaderIndices)

        // Older group-end rows (id=1, id=2) render their timestamps; id=3 groups into id=4 so id=4
        // renders the group timestamp.
        assertNotNull(texts(boundRows[0].stack).singleOrNull { it.tag == FOOTER_TAG })
        assertNotNull(texts(boundRows[1].stack).singleOrNull { it.tag == FOOTER_TAG })
        assertNull(texts(boundRows[2].stack).singleOrNull { it.tag == FOOTER_TAG })
        assertNotNull(texts(boundRows[3].stack).singleOrNull { it.tag == FOOTER_TAG })
    }

    // KW-AND-UPL-001: Unsupported file type shows clear non-retryable copy without Retry button
    // (keeping Dismiss), while transient failures keep Retry.
    @Test
    fun unsupportedUploadShowsNonRetryableCopyWithoutRetryWhileTransientKeepsRetry() {
        val fragment = mountWithGateway(uploadStatusCode = 500)
        val model = ViewModelProvider(fragment)[ChannelViewModel::class.java]
        fun labelTexts() = texts(fragment.requireView()).map { it.text.toString() }

        // 1. Client-side unsupported file type (.txt)
        model.upload("notes.txt", "text/plain", byteArrayOf(1, 2, 3))
        until { fragment.getString(R.string.kithwire_upload_unsupported_type) in labelTexts() }
        assertFalse(
            "Generic upload failed copy must not be shown for unsupported file type",
            fragment.getString(R.string.kithwire_upload_failed) in labelTexts(),
        )
        assertFalse(
            "Retry button must be omitted for non-retryable file type error",
            fragment.getString(R.string.kithwire_retry) in labelTexts(),
        )
        assertTrue(
            "Dismiss button must remain visible",
            fragment.getString(R.string.kithwire_dismiss) in labelTexts(),
        )

        // Dismiss clears it cleanly.
        views(fragment.requireView())
            .filterIsInstance<Button>()
            .first { it.text.toString() == fragment.getString(R.string.kithwire_dismiss) }
            .performClick()
        settle()
        assertNull(model.uploadError.value)

        // 2. Transient HTTP 500 failure keeps Retry + Dismiss and generic retryable message.
        model.upload("report.pdf", "application/pdf", byteArrayOf(1, 2, 3))
        until { fragment.getString(R.string.kithwire_upload_failed) in labelTexts() }
        assertTrue(
            "Retry button must be shown for transient upload errors",
            fragment.getString(R.string.kithwire_retry) in labelTexts(),
        )
        assertTrue(
            "Dismiss button must be shown for transient upload errors",
            fragment.getString(R.string.kithwire_dismiss) in labelTexts(),
        )
    }

    // KW-AND-A11Y-001: Message rows have complete direction-independent contentDescription and
    // silence redundant inner labels while keeping interactive buttons focusable & accessible.
    @Test
    fun messageRowHasCompleteContentDescriptionAndPreservesInteractiveControls() {
        val context = lightContext()
        val adapter = MessageListAdapter("bob", CardRegistry()).apply { agentIds = setOf("agent") }
        adapter.updateParticipants(
            listOf(
                Participant("alice", "member", nickname = "Alice"),
                Participant("bob", "member", nickname = "Bob"),
                Participant("agent", "member", metadata = obj("agent" to true), nickname = "Helper"),
            )
        )
        val incoming =
            Message(
                id = 1,
                channelId = channel,
                senderId = "alice",
                content = "Hello team",
                createdAt = "2026-12-17T10:30:00Z",
                updatedAt = "2026-12-17T10:31:00Z",
            )
        val ownFailed =
            Message(
                id = 0,
                channelId = channel,
                senderId = "bob",
                content = "Did this send?",
                createdAt = "2026-12-17T10:32:00Z",
                sendingStatus = SendingStatus.failed,
            )
        val cardWithReasoning =
            Message(
                id = 2,
                channelId = channel,
                senderId = "agent",
                type = "custom",
                customType = "action_card",
                createdAt = "2026-12-17T10:33:00Z",
                metadata =
                    obj(
                        "title" to "Approve plan",
                        "body" to "Ready to deploy?",
                        "actions" to listOf(obj("id" to "approve", "label" to "Approve")),
                        "reasoning" to "Checked staging logs.",
                    ),
            )
        adapter.submit(listOf(incoming, ownFailed, cardWithReasoning))

        // Incoming edited message: complete row description; all inner text labels hidden from
        // a11y.
        val incomingHolder = bind(adapter, 0, context)
        assertTrue(incomingHolder.stack.isFocusable)
        assertEquals(
            View.IMPORTANT_FOR_ACCESSIBILITY_YES,
            incomingHolder.stack.importantForAccessibility,
        )
        val incomingDesc = incomingHolder.stack.contentDescription?.toString().orEmpty()
        assertTrue("Expected sender in $incomingDesc", "Alice" in incomingDesc)
        assertTrue("Expected body in $incomingDesc", "Hello team" in incomingDesc)
        assertTrue("Expected Edited in $incomingDesc", "Edited" in incomingDesc)
        assertTrue(
            "Expected formatted time in $incomingDesc",
            messageTime(incoming.createdAt) in incomingDesc,
        )
        assertTrue(
            texts(incomingHolder.stack).all {
                it.importantForAccessibility == View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }
        )

        // Own failed message: includes delivery failure state.
        val failedHolder = bind(adapter, 1, context)
        val failedDesc = failedHolder.stack.contentDescription?.toString().orEmpty()
        assertTrue("Expected Bob in $failedDesc", "Bob" in failedDesc)
        assertTrue("Expected body in $failedDesc", "Did this send?" in failedDesc)
        assertTrue(
            "Expected failed status in $failedDesc",
            context.getString(R.string.kithwire_failed) in failedDesc,
        )

        // Action card + reasoning: row announces summary while Action button & Reasoning toggle
        // stay
        // distinct focusable controls.
        val cardHolder = bind(adapter, 2, context)
        val cardDesc = cardHolder.stack.contentDescription?.toString().orEmpty()
        assertTrue(
            "Helper" in cardDesc && "Approve plan" in cardDesc && "Ready to deploy?" in cardDesc
        )
        val approveButton =
            views(cardHolder.stack).filterIsInstance<Button>().single {
                it.tag == "kithwire.action.approve"
            }
        val reasoningToggle =
            views(cardHolder.stack).filterIsInstance<Button>().single {
                it.tag == "kithwire.reasoning"
            }
        assertNotEquals(
            View.IMPORTANT_FOR_ACCESSIBILITY_NO,
            approveButton.importantForAccessibility,
        )
        assertNotEquals(
            View.IMPORTANT_FOR_ACCESSIBILITY_NO,
            reasoningToggle.importantForAccessibility,
        )
        assertTrue(approveButton.isFocusable)
        assertTrue(reasoningToggle.isFocusable)
    }

    // KW-AND-A11Y-002: Sending emits a polite announcement and retains focus on the composer input
    // rather than leaving focus on the newly-disabled Send button.
    @Test
    fun sendEmitsPoliteAnnouncementAndRetainsFocusOnComposer() {
        val fragment = mountWithGateway()
        val input =
            views(fragment.requireView()).filterIsInstance<EditText>().single {
                it.tag == "kithwire.messageInput"
            }
        val send =
            views(fragment.requireView()).filterIsInstance<Button>().single {
                it.tag == "kithwire.send"
            }

        input.setText("Hello TalkBack")
        settle()
        assertTrue(send.isEnabled)

        fragment.announcements.clear()
        send.requestFocus()
        send.performClick()
        settle()

        assertFalse("Send button should disable after clearing text", send.isEnabled)
        assertTrue("Focus must remain on the message composer EditText", input.isFocused)
        assertFalse("Disabled Send button must not keep focus", send.isFocused)
        until { fragment.getString(R.string.kithwire_a11y_message_sent) in fragment.announcements }
        assertEquals(
            "Expected exactly one Message sent announcement after gateway confirmation",
            1,
            fragment.announcements.count {
                it == fragment.getString(R.string.kithwire_a11y_message_sent)
            },
        )
    }

    // KW-AND-A11Y-003: Status and notice banners have polite live regions and emit deduplicated
    // transition announcements for disconnect, send failure, and recovery.
    @Test
    fun connectionDropSendFailureAndRecoveryHaveLiveRegionsAndDeduplicatedAnnouncements() {
        val fragment = mountWithGateway()
        val model = ViewModelProvider(fragment)[ChannelViewModel::class.java]
        val header = views(fragment.requireView()).filterIsInstance<HeaderComponent>().single()
        assertEquals(
            ViewCompat.ACCESSIBILITY_LIVE_REGION_POLITE,
            ViewCompat.getAccessibilityLiveRegion(header.status),
        )
        val liveNotice =
            views(fragment.requireView()).filterIsInstance<LinearLayout>().firstOrNull {
                ViewCompat.getAccessibilityLiveRegion(it) ==
                    ViewCompat.ACCESSIBILITY_LIVE_REGION_POLITE
            }
        assertNotNull("Notice banner must set ACCESSIBILITY_LIVE_REGION_POLITE", liveNotice)

        fragment.announcements.clear()

        // 1. Send failure emits a single announcement (deduplicated for same clientMsgId).
        model.sendFailure.value = ChannelViewModel.SendFailure("msg-1", "Not connected")
        settle()
        model.sendFailure.value = ChannelViewModel.SendFailure("msg-1", "Not connected")
        settle()
        val failCopy = fragment.getString(R.string.kithwire_a11y_send_failed)
        assertEquals(1, fragment.announcements.count { it == failCopy })

        // 2. Connection drop announces reconnecting once; recovery announces reconnected.
        rejectWebSocket = true
        sockets.last().close(1001, "Drop")
        until { fragment.getString(R.string.kithwire_a11y_reconnecting) in fragment.announcements }
        assertEquals(
            1,
            fragment.announcements.count {
                it == fragment.getString(R.string.kithwire_a11y_reconnecting)
            },
        )
        rejectWebSocket = false
        runBlocking { KithwireChat.client.connect("alice") }
        until { fragment.getString(R.string.kithwire_a11y_reconnected) in fragment.announcements }
        assertEquals(
            1,
            fragment.announcements.count {
                it == fragment.getString(R.string.kithwire_a11y_reconnected)
            },
        )
    }

    // KW-AND-CMP-001: Cold open lands on the newest row even when the container starts with 0
    // height while history loads and settles (or shrinks for insets) afterward.
    @Test
    fun coldOpenLandsOnNewestRowWhenViewportHeightSettlesAfterDataLoad() {
        KithwireChat.init(
            RuntimeEnvironment.getApplication(),
            object : KithwireChatAdapter {
                override val baseUrl = "http://127.0.0.1:9"
                override val userId = "bob"

                override suspend fun tokenProvider(): String = awaitCancellation()
            },
        )
        val history =
            (1L..25).map { id ->
                Message(
                    id = id,
                    channelId = channel,
                    senderId = if (id % 2L == 0L) "bob" else "alice",
                    content = "Cold open row $id — checking bottom pin across layout passes.",
                    createdAt = "2026-12-17T10:${"%02d".format(id)}:00Z",
                )
            }
        KithwireChat.client.collection(channel).set(history)

        controller = Robolectric.buildActivity(Host::class.java).setup()
        val activity = controller!!.get()
        val container = activity.findViewById<FrameLayout>(CONTAINER)
        // Simulate Compose AndroidView initial 0-height layout pass before bounds are established.
        container.layoutParams = container.layoutParams.apply { height = 0 }
        container.requestLayout()
        settle()

        activity.supportFragmentManager
            .beginTransaction()
            .replace(CONTAINER, KithwireChannelFragment.Builder(channel).build())
            .commitNow()
        settle()

        // Now establish real viewport height (as Compose AndroidView does on its next pass).
        container.layoutParams = container.layoutParams.apply { height = 1000 }
        container.requestLayout()
        settle()

        // Simulate late WindowInsets shrinking the viewport height by ~150px.
        container.layoutParams = container.layoutParams.apply { height = 850 }
        container.requestLayout()
        settle()

        val list = views(activity.window.decorView).filterIsInstance<RecyclerView>().single()
        val manager = list.layoutManager as LinearLayoutManager
        val lastRow = manager.findViewByPosition(list.adapter!!.itemCount - 1)
        assertNotNull("Newest row must be laid out on cold open", lastRow)
        val visible = Rect()
        assertTrue("Newest row must be visible", lastRow!!.getGlobalVisibleRect(visible))
        assertEquals(
            "Newest row must be wholly on screen, not below the fold",
            lastRow.width to lastRow.height,
            visible.width() to visible.height(),
        )
        assertFalse("List should be pinned at bottom", list.canScrollVertically(1))
    }

    // KW-AND-FB-002: Raw OkHttp/Java transport exceptions are sanitized to clean user-facing copy
    // while intentional server/SDK errors remain intact.
    @Test
    fun rawTransportErrorsAreSanitizedInUserFacingBanners() {
        val context = lightContext()
        assertEquals(
            context.getString(R.string.kithwire_error_connection_interrupted),
            context.sanitizeErrorMessage(
                "unexpected end of stream on http://10.0.2.2:4000/channels/1/messages"
            ),
        )
        assertEquals(
            context.getString(R.string.kithwire_error_server_unreachable),
            context.sanitizeErrorMessage("Expected HTTP 101 response but was '502 Bad Gateway'"),
        )
        assertEquals(
            context.getString(R.string.kithwire_error_server_unreachable),
            context.sanitizeErrorMessage("Failed to connect to /10.0.2.2:4000"),
        )
        assertEquals("Not connected", context.sanitizeErrorMessage("Not connected"))
    }

    // KW-AND-UI-001 & KW-COMP-FILES-001: Interactive touch targets meet >= 48dp at 150% font scale,
    // and Devanagari filenames wrap up to 2 lines without single-line MIDDLE truncation clipping.
    @Test
    fun touchTargetsMeet48dpAndDevanagariFilenameDoesNotUseMiddleTruncation() {
        val scaledContext = lightContext(fontScale = 1.5f)
        val min48dpPx = scaledContext.minTouchTargetPx()
        val card =
            BuiltInCardView(
                scaledContext,
                Message(
                    id = 42,
                    channelId = channel,
                    senderId = "alice",
                    type = "custom",
                    customType = "action_card",
                    metadata =
                        obj(
                            "title" to "Review",
                            "actions" to listOf(obj("id" to "confirm", "label" to "Confirm")),
                        ),
                ),
                onAction = { _, _ -> },
                onOpen = {},
            )
        val actionButton = card.actionButtons.single()
        card.measure(
            View.MeasureSpec.makeMeasureSpec(scaledContext.dp(260), View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED),
        )
        assertTrue(
            "Action button height (${actionButton.measuredHeight}px) must be >= 48dp (${min48dpPx}px)",
            actionButton.measuredHeight >= min48dpPx,
        )

        val adapter = MessageListAdapter("bob", CardRegistry())
        adapter.submit(
            listOf(Message(id = 1, channelId = channel, senderId = "bob", content = "Hi"))
        )
        val rowHolder = bind(adapter, 0, scaledContext)
        rowHolder.stack.measure(
            View.MeasureSpec.makeMeasureSpec(scaledContext.dp(360), View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED),
        )
        assertTrue(
            "Message row height (${rowHolder.stack.measuredHeight}px) must be >= 48dp (${min48dpPx}px)",
            rowHolder.stack.measuredHeight >= min48dpPx,
        )

        val devanagariName = "त्रैमासिक-वित्तीय-रिपोर्ट-और-लेखा-परीक्षा-सारांश-2026-विस्तृत.pdf"
        val largeContext = lightContext(fontScale = 2.0f)
        val attachmentRow =
            AttachmentView(
                largeContext,
                Attachment(
                    storageKey = "k-hi",
                    fileName = devanagariName,
                    mimeType = "application/pdf",
                    fileSize = 14336,
                ),
                { "" },
            ) {}
        attachmentRow.measure(
            View.MeasureSpec.makeMeasureSpec(largeContext.dp(280), View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED),
        )
        attachmentRow.layout(0, 0, attachmentRow.measuredWidth, attachmentRow.measuredHeight)
        val nameLabel = texts(attachmentRow).single { it.text.toString() == devanagariName }
        assertTrue("Expected maxLines >= 6, got ${nameLabel.maxLines}", nameLabel.maxLines >= 6)
        assertEquals(TextUtils.TruncateAt.END, nameLabel.ellipsize)
        assertNotEquals(TextUtils.TruncateAt.MIDDLE, nameLabel.ellipsize)
        val layout = requireNotNull(nameLabel.layout)
        assertEquals(
            "Long Devanagari PDF filename must not ellipsize away .pdf at 200% font scale",
            0,
            layout.getEllipsisCount(layout.lineCount - 1),
        )
    }

    private companion object {
        const val CONTAINER = 0x5018
    }
}
