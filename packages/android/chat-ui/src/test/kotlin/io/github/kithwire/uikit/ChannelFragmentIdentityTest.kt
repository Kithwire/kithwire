package io.github.kithwire.uikit

import android.net.Uri
import android.os.Bundle
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.ViewModelProvider
import androidx.recyclerview.widget.RecyclerView
import io.github.kithwire.chat.*
import io.github.kithwire.uikit.modules.HeaderComponent
import io.github.kithwire.uikit.modules.StatusComponent
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config

/** The mounted channel screen against a scripted gateway, as the identity changes under it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ChannelFragmentIdentityTest {
    private val channel = "11111111-1111-4111-8111-111111111111"
    private val sockets = CopyOnWriteArrayList<WebSocket>()
    private val paths = CopyOnWriteArrayList<String>()
    @Volatile private var participants = emptyList<JsonObject>()
    @Volatile private var denied = false
    @Volatile private var expired = false
    private val server =
        MockWebServer().apply {
            dispatcher =
                object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse {
                        val path = request.requestUrl!!.encodedPath
                        paths += "${request.method} $path"
                        return when {
                            path == "/ws" -> MockResponse().withWebSocketUpgrade(listener)
                            denied -> MockResponse().setResponseCode(403)
                            path.endsWith("/read") -> json(obj("receipts" to emptyList<Any>()))
                            path.endsWith("/messages") ->
                                json(obj("messages" to emptyList<Any>(), "has_more" to false))
                            path.endsWith("/uploads") -> MockResponse().setResponseCode(500)
                            else ->
                                json(
                                    obj(
                                        "id" to channel,
                                        "type" to "group",
                                        "status" to "active",
                                        "metadata" to obj("name" to "Room"),
                                        "participants" to participants,
                                    )
                                )
                        }
                    }
                }
            start()
        }
    private val listener =
        object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                sockets.add(webSocket)
                if (expired) {
                    webSocket.close(4001, "Expired")
                    return
                }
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
    private var controller: ActivityController<Host>? = null

    class Host : AppCompatActivity() {
        override fun onCreate(state: Bundle?) {
            setTheme(R.style.Theme_Kithwire_Light)
            super.onCreate(state)
            setContentView(FrameLayout(this).apply { id = CONTAINER })
        }
    }

    @After
    fun stop() {
        controller?.pause()?.stop()?.destroy()
        KithwireChat.client.close()
        sockets.forEach { it.close(1000, "Test complete") }
        server.shutdown()
    }

    private fun json(body: JsonObject) = MockResponse().setBody(body.toString())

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

    private fun message(id: Long, sender: String, visibleTo: String? = null) =
        obj(
            "type" to "message.new",
            "channel_id" to channel,
            "id" to id,
            "sender_id" to sender,
            "msg_type" to "text",
            "content" to "message $id",
            "metadata" to (visibleTo?.let { obj("visible_to" to listOf(it)) } ?: obj()),
            "client_msg_id" to java.util.UUID.randomUUID().toString(),
            "created_at" to "2026-10-05T00:00:00Z",
        )

    /** The channel screen, mounted for alice. */
    private fun mount(): KithwireChannelFragment {
        KithwireChat.init(
            org.robolectric.RuntimeEnvironment.getApplication(),
            object : KithwireChatAdapter {
                override val baseUrl = server.url("/").toString()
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
        until { !model(fragment).loading.value }
        return fragment
    }

    private fun model(fragment: KithwireChannelFragment) =
        ViewModelProvider(fragment)[ChannelViewModel::class.java]

    private fun views(view: View): List<View> =
        listOf(view) +
            ((view as? ViewGroup)?.let { group ->
                (0 until group.childCount).flatMap { views(group.getChildAt(it)) }
            } ?: emptyList())

    private fun adapter(fragment: KithwireChannelFragment) =
        views(fragment.requireView()).filterIsInstance<RecyclerView>().single().adapter
            as MessageListAdapter

    private fun composer(fragment: KithwireChannelFragment) =
        views(fragment.requireView()).filterIsInstance<EditText>().single()

    private fun shownIds(fragment: KithwireChannelFragment) =
        adapter(fragment).messages.map { it.id }

    @Test
    fun expiryClearsTheOldComposerAndStopsShowingReconnecting() {
        val fragment = mount()
        val status = views(fragment.requireView()).filterIsInstance<StatusComponent>().single()
        val header = views(fragment.requireView()).filterIsInstance<HeaderComponent>().single()
        composer(fragment).setText("Previous draft")
        // Refuse the refresh as well. A single refusal can recover with a fresh token.
        expired = true
        sockets.last().close(4001, "Expired")
        until {
            status.label.text.toString() == fragment.getString(R.string.kithwire_session_ended)
        }
        until { composer(fragment).text.isEmpty() }
        assertEquals(View.VISIBLE, status.visibility)
        assertEquals(
            fragment.getString(R.string.kithwire_conversation),
            header.status.text.toString(),
        )
        assertTrue(!composer(fragment).isShown)
    }

    @Test
    fun aDeniedConversationIsNotEmptyUntilRetryConfirmsIt() {
        denied = true
        val fragment = mount()
        val status = views(fragment.requireView()).filterIsInstance<StatusComponent>().single()
        val retry = fragment.getString(R.string.kithwire_retry)
        fun buttons() = views(fragment.requireView()).filterIsInstance<TextView>()
        until { buttons().any { it.text.toString() == retry } }
        assertEquals(View.GONE, status.visibility)
        composer(fragment).setText("Keep this draft")
        denied = false
        buttons().first { it.text.toString() == retry }.performClick()
        until { model(fragment).title.value == "Room" && !model(fragment).loading.value }
        until { status.visibility == View.VISIBLE && status.label.visibility == View.VISIBLE }
        assertEquals(fragment.getString(R.string.kithwire_empty), status.label.text.toString())
        assertEquals("Keep this draft", composer(fragment).text.toString())
    }

    @Test
    fun channelProfilesResolveTheHeaderTypingAndHistoryUntilIdentityChanges() {
        participants =
            listOf(
                obj("user_id" to "alice", "nickname" to "Alice"),
                obj("user_id" to "agent-eve", "nickname" to "Eve"),
                obj("user_id" to "bob", "nickname" to "Bob"),
            )
        val fragment = mount()
        val header = views(fragment.requireView()).filterIsInstance<HeaderComponent>().single()
        assertEquals("Eve, Bob", header.status.text.toString())
        push(message(1, "bob"))
        until { shownIds(fragment) == listOf(1L) }
        assertEquals("Bob", adapter(fragment).resolveUser("bob"))

        // Role changes have no user profile. They must not erase a loaded nickname.
        push(
            obj(
                "type" to "participant.updated",
                "channel_id" to channel,
                "user_id" to "bob",
                "role" to "admin",
            )
        )
        push(
            obj(
                "type" to "typing.update",
                "channel_id" to channel,
                "user_id" to "bob",
                "is_typing" to true,
            )
        )
        until { model(fragment).typing.value.contains("bob") }
        assertEquals(
            "Bob " + fragment.getString(R.string.kithwire_typing),
            header.status.text.toString(),
        )

        participants = emptyList()
        runBlocking { KithwireChat.client.connect("carol") }
        until { adapter(fragment).userId == "carol" && shownIds(fragment).isEmpty() }
        assertEquals("bob", adapter(fragment).resolveUser("bob"))
    }

    @Test
    fun theMountedScreenShowsTheNextIdentitysTimelineAsThatIdentity() {
        val fragment = mount()
        push(message(1, "carol", visibleTo = "alice"))
        until { shownIds(fragment) == listOf(1L) }
        composer(fragment).setText("alice's draft")
        runBlocking { KithwireChat.client.connect("bob") }
        until { shownIds(fragment).isEmpty() }
        assertEquals("", composer(fragment).text.toString())
        // What only bob may read shows; what only alice may read does not.
        push(message(2, "carol", visibleTo = "bob"))
        push(message(3, "carol", visibleTo = "alice"))
        push(message(4, "bob"))
        until { shownIds(fragment).contains(4L) }
        assertEquals(listOf(2L, 4L), shownIds(fragment))
        // Bob's own message is styled as his.
        assertEquals("bob", adapter(fragment).userId)
    }

    @Test
    fun uploadFailureKeepsTheRecoveryControlsAndHidesTransportDetails() {
        val fragment = mount()
        val diagnostic = "Failed to connect to /127.0.0.1:1234"
        model(fragment).uploadError.value = diagnostic
        fun labels() = views(fragment.requireView()).filterIsInstance<TextView>()
        until { labels().any { it.text == fragment.getString(R.string.kithwire_upload_failed) } }
        assertTrue(labels().none { it.text.contains(diagnostic) })
        assertTrue(labels().any { it.text == fragment.getString(R.string.kithwire_retry) })
        labels().first { it.text == fragment.getString(R.string.kithwire_dismiss) }.performClick()
        assertNull(model(fragment).uploadError.value)
    }

    @Test
    fun aFileChosenAsAliceIsNotUploadedAfterBobSignsIn() {
        val fragment = mount()
        var read = 0
        fragment.readSelection = {
            read++
            Triple("a.pdf", "application/pdf", byteArrayOf(1))
        }
        fragment.beginSelection()
        runBlocking { KithwireChat.client.connect("bob") }
        until { KithwireChat.client.currentUserId == "bob" && model(fragment).loading.value.not() }
        fragment.onSelected(Uri.parse("content://files/a.pdf"))
        repeat(3) { shadowOf(Looper.getMainLooper()).idle() }
        assertEquals(0, read)
        assertNull(model(fragment).uploadName.value)
        assertTrue(paths.none { it.endsWith("/uploads") })
    }

    @Test
    fun aFileStillBeingReadWhenBobSignsInIsNotUploaded() {
        val fragment = mount()
        val bytes = CompletableDeferred<Triple<String, String, ByteArray>>()
        val reading = CompletableDeferred<Unit>()
        fragment.readSelection = {
            reading.complete(Unit)
            bytes.await()
        }
        fragment.beginSelection()
        fragment.onSelected(Uri.parse("content://files/a.pdf"))
        until { reading.isCompleted }
        runBlocking { KithwireChat.client.connect("bob") }
        until { KithwireChat.client.currentUserId == "bob" }
        bytes.complete(Triple("a.pdf", "application/pdf", byteArrayOf(1)))
        repeat(3) { shadowOf(Looper.getMainLooper()).idle() }
        assertNull(model(fragment).uploadName.value)
        assertNull(model(fragment).uploadError.value)
        assertTrue(paths.none { it.endsWith("/uploads") })
    }

    @Test
    fun aFileBeingChosenWhenTheActivityIsRecreatedIsStillUploaded() {
        mount()
        val original =
            controller!!.get().supportFragmentManager.findFragmentById(CONTAINER)
                as KithwireChannelFragment
        original.beginSelection()
        controller!!.recreate()
        val restored =
            controller!!.get().supportFragmentManager.findFragmentById(CONTAINER)
                as KithwireChannelFragment
        var read = false
        restored.readSelection = {
            read = true
            Triple("a.pdf", "application/pdf", byteArrayOf(1))
        }
        restored.onSelected(Uri.parse("content://files/a.pdf"))
        until { read }
    }

    @Test
    fun aScreenMountedBeforeTheFirstSignInShowsWhatOnlyTheSignedInUserMayRead() {
        KithwireChat.init(
            org.robolectric.RuntimeEnvironment.getApplication(),
            object : KithwireChatAdapter {
                override val baseUrl = server.url("/").toString()
                override val userId = "alice"

                override suspend fun tokenProvider() = "token"
            },
        )
        controller = Robolectric.buildActivity(Host::class.java).setup()
        val fragment = KithwireChannelFragment.Builder(channel).build()
        controller!!
            .get()
            .supportFragmentManager
            .beginTransaction()
            .replace(CONTAINER, fragment)
            .commitNow()
        runBlocking { KithwireChat.client.connect("alice") }
        push(message(1, "carol", visibleTo = "alice"))
        until { shownIds(fragment) == listOf(1L) }
        assertEquals("alice", adapter(fragment).userId)
    }

    @Test
    fun aUserIdOf240CharactersHasACacheOfItsOwn() {
        val app = org.robolectric.RuntimeEnvironment.getApplication()
        for (userId in listOf("u".repeat(240), "v".repeat(240))) {
            KithwireChat.init(
                app,
                object : KithwireChatAdapter {
                    override val baseUrl = server.url("/").toString()
                    override val userId = userId

                    override suspend fun tokenProvider() = "token"
                },
            )
            KithwireChat.client.close()
        }
        val directories = java.io.File(app.cacheDir, "kithwire").listFiles()!!.map { it.name }
        assertEquals(2, directories.toSet().size)
        assertTrue(directories.all { it.length <= 64 })
    }

    private companion object {
        const val CONTAINER = 0x5016
    }
}
