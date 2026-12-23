package io.github.kithwire.uikit

import android.content.Context
import android.content.res.Configuration
import android.os.Bundle
import android.os.Looper
import android.view.ContextThemeWrapper
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.ViewModelProvider
import androidx.recyclerview.widget.RecyclerView
import io.github.kithwire.chat.ChannelSummary
import io.github.kithwire.chat.Message
import io.github.kithwire.chat.Participant
import io.github.kithwire.chat.obj
import java.time.Instant
import java.time.ZoneOffset
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.runBlocking
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ChannelListUiTest {
    private val channelA = "aaaaaaaa-0000-4000-8000-000000000001"
    private val channelB = "bbbbbbbb-0000-4000-8000-000000000002"
    private var controller: ActivityController<Host>? = null
    private var server: MockWebServer? = null
    private val sockets = CopyOnWriteArrayList<WebSocket>()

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
        runCatching { server?.shutdown() }
        server = null
        shadowOf(Looper.getMainLooper()).idle()
    }

    private fun lightContext(fontScale: Float = 1.0f): Context {
        val base = RuntimeEnvironment.getApplication()
        val themed = ContextThemeWrapper(base, R.style.Theme_Kithwire_Light)
        if (fontScale == 1.0f) return themed
        val config =
            Configuration(themed.resources.configuration).apply { this.fontScale = fontScale }
        return themed.createConfigurationContext(config)
    }

    private fun until(condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 5000
        while (!condition()) {
            check(System.currentTimeMillis() < deadline) { "Condition not met in time" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
    }

    @Test
    fun visibleToPrivacyHidesRestrictedLastMessageFromPreviewAndTalkBack() {
        val context = lightContext()
        val restricted =
            Message(
                id = 42,
                channelId = channelA,
                senderId = "bob",
                content = "Top secret for Carol",
                metadata = obj("visible_to" to listOf("carol")),
            )
        val summary =
            ChannelSummary(
                id = channelA,
                type = "direct",
                status = "active",
                participants =
                    listOf(
                        Participant("alice", "member", nickname = "Alice"),
                        Participant("bob", "member", nickname = "Bob"),
                    ),
                participantCount = 2,
                lastActivityAt = "2026-09-19T00:05:00.000Z",
                lastMessage = restricted,
            )

        assertEquals("", channelLastMessagePreview(summary, context, "alice"))
        assertEquals("Top secret for Carol", channelLastMessagePreview(summary, context, "carol"))
        assertEquals("", channelLastMessagePreview(summary, context))

        val adapter = ChannelListAdapter("alice")
        adapter.submitList(listOf(summary))
        val holder = adapter.onCreateViewHolder(LinearLayout(context), 0)
        adapter.onBindViewHolder(holder, 0)
        assertEquals("", holder.preview.text.toString())
        assertFalse(holder.root.contentDescription.toString().contains("Top secret"))
    }

    @Test
    fun builderPreservesSelectedChannelIdFragmentResultEmitsAndOnDestroyViewDetachesAdapter() {
        val statusCode = AtomicInteger(200)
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
            }
        server =
            MockWebServer().apply {
                dispatcher =
                    object : Dispatcher() {
                        override fun dispatch(request: RecordedRequest): MockResponse {
                            val path = request.requestUrl!!.encodedPath
                            if (path == "/ws")
                                return MockResponse().withWebSocketUpgrade(wsListener)
                            if (statusCode.get() != 200) {
                                return MockResponse().setResponseCode(statusCode.get())
                            }
                            return when (path) {
                                "/channels" ->
                                    MockResponse()
                                        .setBody(
                                            obj(
                                                    "channels" to
                                                        listOf(
                                                            obj(
                                                                "id" to channelA,
                                                                "type" to "direct",
                                                                "status" to "active",
                                                                "metadata" to
                                                                    obj("name" to "Alpha"),
                                                                "created_at" to
                                                                    "2026-09-19T00:00:00.000Z",
                                                                "updated_at" to
                                                                    "2026-09-19T00:00:00.000Z",
                                                                "participants" to emptyList<Any>(),
                                                                "participant_count" to 2,
                                                                "last_activity_at" to
                                                                    "2026-09-19T00:02:00.000Z",
                                                                "unread_count" to 3,
                                                                "unread_count_capped" to false,
                                                            )
                                                        ),
                                                    "next_cursor" to null,
                                                )
                                                .toString()
                                        )
                                "/channels/unread" ->
                                    MockResponse()
                                        .setBody(
                                            obj(
                                                    "unread_channels" to 1,
                                                    "unread_messages" to 5,
                                                    "capped" to true,
                                                )
                                                .toString()
                                        )
                                else -> MockResponse().setResponseCode(404)
                            }
                        }
                    }
                start()
            }

        KithwireChat.init(
            RuntimeEnvironment.getApplication(),
            object : KithwireChatAdapter {
                override val baseUrl = server!!.url("/").toString()
                override val userId = "alice"

                override suspend fun tokenProvider() = "token"
            },
        )
        runBlocking { KithwireChat.client.connect("alice") }

        controller = Robolectric.buildActivity(Host::class.java).setup()
        val activity = controller!!.get()
        var fragmentResultId: String? = null
        var callbackId: String? = null
        activity.supportFragmentManager.setFragmentResultListener(
            KithwireChannelListFragment.REQUEST_KEY_CHANNEL_SELECTED,
            activity,
        ) { _, bundle ->
            fragmentResultId = bundle.getString(KithwireChannelListFragment.RESULT_CHANNEL_ID)
        }

        val fragment =
            KithwireChannelListFragment.Builder().selectedChannelId(channelB).build().apply {
                onSelectChannel = { callbackId = it.id }
            }
        activity.supportFragmentManager.beginTransaction().replace(CONTAINER, fragment).commitNow()

        assertEquals(channelB, fragment.selectedChannelId)

        val model = ViewModelProvider(fragment)[ChannelListViewModel::class.java]
        until { !model.state.value.loading && model.state.value.channels.isNotEmpty() }
        until { !model.unreadState.value.loading }
        shadowOf(Looper.getMainLooper()).idle()

        val root = fragment.requireView()
        assertEquals(5, model.unreadState.value.unreadMessages)
        assertTrue(model.unreadState.value.capped)
        assertEquals(
            "At least 5 unread messages",
            channelUnreadTotalContentDescription(
                activity,
                model.unreadState.value.unreadMessages,
                model.unreadState.value.capped,
            ),
        )
        assertNotNull(root.findViewById(R.id.kithwire_channel_list_swipe_refresh))

        val recycler = root.findViewById<RecyclerView>(R.id.kithwire_channel_list_recycler)
        val adapter = recycler.adapter as ChannelListAdapter
        val holder = adapter.onCreateViewHolder(recycler, 0)
        adapter.onBindViewHolder(holder, 0)
        holder.root.performClick()
        shadowOf(Looper.getMainLooper()).idle()

        assertEquals(channelA, callbackId)
        assertEquals(channelA, fragmentResultId)

        // Trigger a transient 500 error while cached channels exist -> inline error banner appears!
        statusCode.set(500)
        fragment.refresh()
        until { model.state.value.error != null }
        shadowOf(Looper.getMainLooper()).idle()

        val inlineError =
            root.findViewById<LinearLayout>(R.id.kithwire_channel_list_inline_error_container)
        val inlineRetry = root.findViewById<Button>(R.id.kithwire_channel_list_inline_retry)
        assertEquals(View.VISIBLE, recycler.visibility)
        assertEquals(View.VISIBLE, inlineError.visibility)
        assertNotNull(inlineRetry)

        // Detaching view must clear recycler.adapter to prevent memory leak.
        activity.supportFragmentManager.beginTransaction().remove(fragment).commitNow()
        shadowOf(Looper.getMainLooper()).idle()
        assertNull(recycler.adapter)
    }

    @Test
    @Config(sdk = [24])
    fun localeAwareTimestampAndUnreadA11yCopyWorkOnApi24() {
        val context = lightContext(fontScale = 2.0f)
        val now = Instant.parse("2026-09-19T12:00:00Z")
        val sameYear =
            formatChannelTimestamp(
                "2026-05-03T12:00:00Z",
                context,
                now = now,
                zone = ZoneOffset.UTC,
            )
        assertTrue(
            "Expected non-empty locale-formatted date, got '$sameYear'",
            sameYear.isNotBlank(),
        )
        assertEquals(
            "More than 99 unread messages",
            context.getString(R.string.kithwire_unread_capped_a11y),
        )
    }

    private companion object {
        const val CONTAINER = 0x5022
    }
}
