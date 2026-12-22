package io.github.kithwire.uikit

import android.graphics.Rect
import android.os.Bundle
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import io.github.kithwire.chat.*
import kotlinx.coroutines.awaitCancellation
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Where the message list rests as messages arrive and its height changes. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w360dp-h640dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ChannelScrollTest {
    private val channel = "aaaaaaaa-0000-4000-8000-000000000001"
    private var controller: ActivityController<Host>? = null

    class Host : AppCompatActivity() {
        override fun onCreate(state: Bundle?) {
            setTheme(R.style.Theme_Kithwire_Light)
            super.onCreate(state)
            setContentView(FrameLayout(this).apply { id = CONTAINER })
        }
    }

    @After
    fun close() {
        controller?.pause()?.stop()?.destroy()
        KithwireChat.client.close()
    }

    /** The channel screen showing [history], which the test extends as a gateway would. */
    private inner class Screen(history: List<Message>) {
        val messages: MessageCollection
        val activity: Host

        init {
            KithwireChat.init(
                org.robolectric.RuntimeEnvironment.getApplication(),
                object : KithwireChatAdapter {
                    override val baseUrl = "http://127.0.0.1:9"
                    override val userId = "bob"

                    // No gateway: the screen's own requests wait here.
                    override suspend fun tokenProvider(): String = awaitCancellation()
                },
            )
            messages = KithwireChat.client.collection(channel)
            messages.set(history)
            controller = Robolectric.buildActivity(Host::class.java).setup()
            activity = controller!!.get()
            activity.supportFragmentManager
                .beginTransaction()
                .replace(CONTAINER, KithwireChannelFragment.Builder(channel).build())
                .commitNow()
            settle()
        }

        val list: RecyclerView
            get() = views(activity.window.decorView).filterIsInstance<RecyclerView>().single()

        val newMessages: View
            get() =
                views(activity.window.decorView).single {
                    it is Button &&
                        it.text.toString() == activity.getString(R.string.kithwire_newMessages)
                }

        /** Runs what the screen posted: collected updates, layout and scrolling. */
        fun settle() = repeat(3) { shadowOf(Looper.getMainLooper()).idle() }

        fun receive(message: Message) {
            messages.upsert(message, true)
            settle()
        }

        fun tagged(tag: String): View? =
            views(activity.window.decorView).firstOrNull { it.tag == tag }

        /** The reader scrolls up until the first message is on screen. */
        fun readEarlierMessages() {
            list.scrollBy(0, -100_000)
            settle()
            assertEquals(
                0,
                (list.layoutManager as LinearLayoutManager).findFirstVisibleItemPosition(),
            )
        }

        /** The first message on screen and where its top is. */
        fun place(): Pair<String, Int> {
            val manager = list.layoutManager as LinearLayoutManager
            val first = manager.findFirstVisibleItemPosition()
            val row = requireNotNull(manager.findViewByPosition(first))
            return (list.adapter as MessageListAdapter).messages[first].content to row.top
        }

        fun textTop(content: String): Int {
            val label =
                views(list).filterIsInstance<TextView>().single { it.text.toString() == content }
            return IntArray(2).also(label::getLocationInWindow)[1]
        }

        private fun views(view: View): List<View> =
            listOf(view) +
                ((view as? ViewGroup)?.let { group ->
                    (0 until group.childCount).flatMap { views(group.getChildAt(it)) }
                } ?: emptyList())
    }

    private fun text(id: Long, content: String = "Message $id. ".repeat(6)) =
        Message(id = id, channelId = channel, senderId = "alice", content = content)

    private fun hidden(id: Long) =
        text(id, "Private to Alice").copy(metadata = obj("visible_to" to listOf("alice")))

    private fun actionCard(id: Long) =
        Message(
            id = id,
            channelId = channel,
            senderId = "alice",
            type = "custom",
            customType = "action_card",
            content = "Review checklist",
            metadata =
                obj(
                    "title" to "Review checklist",
                    "body" to "Confirm that the shared notes are ready for the team.",
                    "actions" to listOf(obj("id" to "confirm", "label" to "Confirm review")),
                ),
        )

    /** Espresso's rule for a click, in full: every pixel of the view is on screen. */
    private fun assertWhollyOnScreen(view: View?) {
        assertNotNull("The view is not laid out", view)
        val visible = Rect()
        assertTrue("The view is off screen", view!!.getGlobalVisibleRect(visible))
        assertEquals(
            "Only part of the view is on screen",
            view.width to view.height,
            visible.width() to visible.height(),
        )
    }

    @Test
    fun aCardThatArrivesAfterAHiddenMessageIsShownWithItsAction() {
        val screen = Screen((1L..12).map { text(it) } + hidden(13))
        assertWhollyOnScreen(lastRow(screen))
        screen.receive(actionCard(14))
        assertWhollyOnScreen(screen.tagged("kithwire.action.confirm"))
        assertEquals(View.GONE, screen.newMessages.visibility)
    }

    @Test
    fun theNewestMessageStaysInViewWhenTheListGetsShorter() {
        val screen = Screen((1L..12).map { text(it) } + actionCard(13))
        assertWhollyOnScreen(screen.tagged("kithwire.action.confirm"))
        // A notice, the keyboard or a taller composer takes height from the list.
        val container = screen.activity.findViewById<View>(CONTAINER)
        container.layoutParams = container.layoutParams.apply { height = container.height - 300 }
        screen.settle()
        assertWhollyOnScreen(screen.tagged("kithwire.action.confirm"))
    }

    @Test
    fun aReaderOfEarlierMessagesKeepsTheirPlaceAndIsToldOfNewMessagesOnly() {
        val screen = Screen(listOf(hidden(1)) + (2L..15).map { text(it) })
        screen.readEarlierMessages()
        screen.list.scrollBy(0, 150)
        screen.settle()
        val place = screen.place()
        // An edit further down is not news, and moves nothing.
        screen.receive(text(15, "Edited"))
        assertEquals(place, screen.place())
        assertEquals(View.GONE, screen.newMessages.visibility)
        // A new message is news; the reader still keeps their place.
        screen.receive(text(16))
        assertEquals(place, screen.place())
        assertEquals(View.VISIBLE, screen.newMessages.visibility)
        screen.newMessages.performClick()
        screen.settle()
        assertWhollyOnScreen(lastRow(screen))
        assertEquals(View.GONE, screen.newMessages.visibility)
    }

    @Test
    fun prependingTheSameDayKeepsTheVisibleTextInPlaceWhenItsDateLabelDisappears() {
        val history =
            (1L..80).map { id -> text(id, "Message $id").copy(createdAt = "2026-12-20T10:30:00Z") }
        val screen = Screen(history.takeLast(30))
        screen.readEarlierMessages()
        val before = screen.textTop("Message 51")
        screen.messages.set(history)
        screen.settle()
        assertEquals(before, screen.textTop("Message 51"))
        assertEquals(View.GONE, screen.newMessages.visibility)
    }

    @Test
    fun twoUpdatesBeforeALayoutLeaveAReaderOfEarlierMessagesInPlace() {
        val history = (1L..80).map { text(it) }
        val screen = Screen(history.takeLast(30))
        screen.readEarlierMessages()
        val anchor = history[50].content
        assertEquals(anchor, screen.place().first)
        val before = screen.textTop(anchor)
        // An earlier page and a live message arrive in one frame: the list is not laid out
        // between them, so its rows still are those of the first list.
        screen.messages.set(history)
        assertEquals(View.GONE, screen.newMessages.visibility)
        screen.messages.upsert(text(81), true)
        screen.settle()
        assertEquals(before, screen.textTop(anchor))
        assertEquals(View.VISIBLE, screen.newMessages.visibility)
    }

    @Test
    fun prependingAnEarlierDayKeepsTheExistingDateAndFirstRowInPlace() {
        val history =
            (1L..80).map { id ->
                val day = if (id < 51) "19" else "20"
                text(id).copy(createdAt = "2026-12-${day}T10:30:00Z")
            }
        val screen = Screen(history.takeLast(30))
        screen.readEarlierMessages()
        val before = screen.place()
        screen.messages.set(history)
        screen.settle()
        assertEquals(before, screen.place())
    }

    @Test
    fun aMessageThatArrivesAboveAnUnsentOneIsNewsToAReaderOfEarlierMessages() {
        val unsent =
            Message(
                channelId = channel,
                senderId = "bob",
                content = "Not sent yet",
                clientMsgId = "44444444-4444-4444-8444-444444444444",
                sendingStatus = SendingStatus.pending,
            )
        val screen = Screen((1L..15).map { text(it) } + unsent)
        screen.readEarlierMessages()
        val place = screen.place()
        // Confirmed messages come before unconfirmed ones, so this one is not the last row.
        screen.receive(text(16))
        val adapter = screen.list.adapter as MessageListAdapter
        assertEquals(
            listOf(text(16).content, "Not sent yet"),
            adapter.messages.takeLast(2).map { it.content },
        )
        assertEquals(place, screen.place())
        assertEquals(View.VISIBLE, screen.newMessages.visibility)
    }

    @Test
    fun aMessageUnderAnotherSendersClientMsgIdIsNews() {
        val shared = "55555555-5555-4555-8555-555555555555"
        val history = (1L..15).map { text(it) }
        val screen = Screen(history.map { if (it.id == 9L) it.copy(clientMsgId = shared) else it })
        screen.readEarlierMessages()
        screen.receive(text(16).copy(senderId = "carol", clientMsgId = shared))
        assertEquals(View.VISIBLE, screen.newMessages.visibility)
    }

    @Test
    fun aMessageSentWhileReadingEarlierMessagesIsShown() {
        val screen = Screen((1L..15).map { text(it) })
        screen.readEarlierMessages()
        val input = screen.tagged("kithwire.messageInput") as EditText
        input.setText("Sent from further up")
        screen.tagged("kithwire.send")!!.performClick()
        screen.settle()
        val adapter = screen.list.adapter as MessageListAdapter
        assertEquals("Sent from further up", adapter.messages.last().content)
        assertWhollyOnScreen(lastRow(screen))
        assertEquals(View.GONE, screen.newMessages.visibility)
        // Showing the sent message was for that once: the reader can go back to reading.
        screen.readEarlierMessages()
        val place = screen.place()
        screen.receive(text(16))
        assertEquals(place, screen.place())
        assertEquals(View.VISIBLE, screen.newMessages.visibility)
    }

    @Test
    fun anEmptyConversationHasNoNewMessages() {
        val screen = Screen(emptyList())
        assertEquals(View.GONE, screen.newMessages.visibility)
    }

    private fun lastRow(screen: Screen): View? {
        val manager = screen.list.layoutManager as LinearLayoutManager
        return manager.findViewByPosition(screen.list.adapter!!.itemCount - 1)
    }

    private companion object {
        const val CONTAINER = 0x5017
    }
}
