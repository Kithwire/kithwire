package io.github.kithwire.sample

import android.graphics.Bitmap
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.UiController
import androidx.test.espresso.ViewAction
import androidx.test.espresso.action.ViewActions.*
import androidx.test.espresso.assertion.ViewAssertions.matches
import androidx.test.espresso.matcher.RootMatchers.withDecorView
import androidx.test.espresso.matcher.ViewMatchers.*
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.kithwire.chat.*
import io.github.kithwire.uikit.KithwireAttachmentActivity
import java.io.File
import java.util.UUID
import kotlinx.coroutines.*
import org.hamcrest.CoreMatchers.equalTo
import org.hamcrest.CoreMatchers.sameInstance
import org.hamcrest.CoreMatchers.startsWith
import org.hamcrest.Matcher
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class SimulatorTest {
    /** Opt-in matched fixture capture; does not mutate the seeded conversation. */
    @Test
    fun visualFoundation() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        fun capture(name: String) {
            instrumentation.waitForIdleSync()
            File(context.getExternalFilesDir(null), "foundation-$name.png").outputStream().use {
                instrumentation.uiAutomation
                    .takeScreenshot()
                    .compress(Bitmap.CompressFormat.PNG, 100, it)
            }
        }
        val channel = assumeVisualFoundation(context)
        ActivityScenario.launch(MainActivity::class.java).use {
            onView(withText("Bob · Friday plans")).perform(scrollTo(), click())
            capture("opened")
            runBlocking {
                val page = io.github.kithwire.uikit.KithwireChat.client.getMessages(channel)
                assertEquals(20, page.messages.size)
            }
            onView(isAssignableFrom(androidx.recyclerview.widget.RecyclerView::class.java))
                .perform(scrollMessage(15))
            onView(isRoot())
                .perform(waitForText("Let’s keep lunch flexible in case we take the longer route."))
            capture("cards")
            onView(isAssignableFrom(androidx.recyclerview.widget.RecyclerView::class.java))
                .perform(scrollMessage(5))
            capture("media")
            onView(isAssignableFrom(androidx.recyclerview.widget.RecyclerView::class.java))
                .perform(scrollMessage(0))
            capture("text")
            onView(withTagValue(equalTo<Any>("kithwire.messageInput")))
                .perform(
                    click(),
                    replaceText("A longer message to check keyboard and composer alignment"),
                    showKeyboard(),
                )
            capture("keyboard")
        }
    }

    @Test
    fun twoClientConversationOnEmulator() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val seed =
            kithwireJson.parseToJsonElement(
                context.assets.open("seed.json").bufferedReader().readText()
            )
        val channel = seed.array("channels").first().str("id")
        val alice = seed.array("users").first { it.str("id") == "alice" }
        val peer = KithwireChatClient(seed.str("gatewayUrl")) { alice.str("token") }
        val historySize = runBlocking { peer.getMessages(channel).messages.size }
        val initialModel =
            java.util.concurrent.atomic.AtomicReference<io.github.kithwire.uikit.ChannelViewModel>()
        val previousProvider = io.github.kithwire.uikit.KithwireViewModelProviders.channel
        io.github.kithwire.uikit.KithwireViewModelProviders.channel = { client, id ->
            previousProvider(client, id).also { initialModel.set(it) }
        }
        try {
            ActivityScenario.launch(MainActivity::class.java).use {
                onView(withText("Bob · Alice & Bob")).perform(scrollTo(), click())
                onView(isRoot()).perform(waitForText("Alice & Bob"))
                runBlocking {
                    try {
                        withTimeout(10000) {
                            while (
                                io.github.kithwire.uikit.KithwireChat.client
                                    .messages(channel)
                                    .value
                                    .size < historySize
                            ) delay(20)
                        }
                    } catch (error: TimeoutCancellationException) {
                        throw AssertionError(
                            "Initial history did not load: expected=$historySize actual=${io.github.kithwire.uikit.KithwireChat.client.messages(channel).value.size} error=${initialModel.get()?.error?.value}",
                            error,
                        )
                    }
                    peer.connect("alice")
                }
                // Both names must come from the channel before either user sends a message.
                onView(isRoot()).perform(waitForText("Eve"))
                onView(org.hamcrest.Matchers.anyOf(withText("Alice, Eve"), withText("Eve, Alice")))
                    .check(matches(isDisplayed()))
                val incoming = "Android emulator incoming ${UUID.randomUUID()}"
                runBlocking { peer.sendMessage(channel, incoming).result.await() }
                onView(isRoot()).perform(waitForText(incoming))
                val outgoing = "Android emulator outgoing ${UUID.randomUUID()}"
                onView(withTagValue(equalTo<Any>("kithwire.messageInput")))
                    .perform(click(), replaceText(outgoing), showKeyboard())
                onView(withTagValue(equalTo<Any>("kithwire.send"))).check(matches(isDisplayed()))
                onView(withText("Alice & Bob")).check(matches(isDisplayed()))
                instrumentation.waitForIdleSync()
                File(context.getExternalFilesDir(null), "kithwire-keyboard.png")
                    .outputStream()
                    .use { stream ->
                        instrumentation.uiAutomation
                            .takeScreenshot()
                            .compress(Bitmap.CompressFormat.PNG, 100, stream)
                    }
                onView(withTagValue(equalTo<Any>("kithwire.messageInput")))
                    .perform(closeSoftKeyboard())
                onView(withTagValue(equalTo<Any>("kithwire.send"))).perform(click())
                runBlocking {
                    withTimeout(8000) {
                        while (peer.messages(channel).value.none { it.content == outgoing }) delay(
                            20
                        )
                    }
                }
                onView(isRoot()).perform(waitForText(outgoing))
                assertTrue(
                    peer.messages(channel).value.any {
                        it.content == outgoing && it.senderId == "bob"
                    }
                )
                val output = File(context.getExternalFilesDir(null), "kithwire-android-smoke.png")
                instrumentation.uiAutomation
                    .takeScreenshot()
                    .compress(Bitmap.CompressFormat.PNG, 100, output.outputStream())
            }
        } finally {
            io.github.kithwire.uikit.KithwireViewModelProviders.channel = previousProvider
            peer.close()
        }
    }

    @Test
    fun captureConversation() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val seed =
            kithwireJson.parseToJsonElement(
                context.assets.open("seed.json").bufferedReader().readText()
            )
        val channel = seed.array("channels").first().str("id")
        val bob = seed.array("users").first { it.str("id") == "bob" }
        val peer = KithwireChatClient(seed.str("gatewayUrl")) { bob.str("token") }
        val history = runBlocking { peer.getMessages(channel).messages }
        peer.close()
        ActivityScenario.launch(MainActivity::class.java).use {
            onView(withText("Bob · Alice & Bob")).perform(scrollTo(), click())
            onView(isRoot()).perform(waitForText("Alice & Bob"))
            runBlocking {
                withTimeout(10000) {
                    while (
                        io.github.kithwire.uikit.KithwireChat.client.messages(channel).value.size <
                            history.size
                    ) delay(20)
                }
            }
            history.lastOrNull()?.let { onView(isRoot()).perform(waitForText(it.content)) }
            instrumentation.waitForIdleSync()
            val output = File(context.getExternalFilesDir(null), "kithwire-conversation.png")
            output.outputStream().use { stream ->
                instrumentation.uiAutomation
                    .takeScreenshot()
                    .compress(Bitmap.CompressFormat.PNG, 100, stream)
            }
        }
    }

    @Test
    fun richCardsFilesAndAgentContent() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val seed =
            kithwireJson.parseToJsonElement(
                context.assets.open("seed.json").bufferedReader().readText()
            )
        val review = seed.objectValue("uiReview")
        org.junit.Assume.assumeTrue(
            "Run node scripts/native/seed-ui-fixtures.mjs",
            review.isNotEmpty(),
        )
        val channels = review.array("channels")
        val cardsChannel = channels.first { it.str("name").endsWith("Cards") }.str("id")
        val alice = seed.array("users").first { it.str("id") == "alice" }
        val peer = KithwireChatClient(seed.str("gatewayUrl")) { alice.str("token") }
        val actionId = "confirm-" + UUID.randomUUID().toString().take(8)
        val actionMessage = runBlocking {
            peer.connect("alice")
            peer
                .sendMessage(
                    cardsChannel,
                    "Review checklist",
                    type = "custom",
                    customType = "action_card",
                    metadata =
                        obj(
                            "title" to "Review checklist",
                            "body" to "Confirm that the shared notes are ready for the team.",
                            "actions" to listOf(obj("id" to actionId, "label" to "Confirm review")),
                        ),
                )
                .result
                .await()
        }
        fun capture(name: String) {
            instrumentation.waitForIdleSync()
            File(context.getExternalFilesDir(null), "kithwire-$name.png").outputStream().use {
                stream ->
                instrumentation.uiAutomation
                    .takeScreenshot()
                    .compress(Bitmap.CompressFormat.PNG, 100, stream)
            }
        }
        ActivityScenario.launch(MainActivity::class.java).use {
            onView(withText("Bob · UI Review · Cards")).perform(scrollTo(), click())
            // Earlier runs left cards with this title; wait for the one this run sent.
            runBlocking {
                withTimeout(10000) {
                    while (
                        io.github.kithwire.uikit.KithwireChat.client
                            .messages(cardsChannel)
                            .value
                            .none { it.id == actionMessage.id }
                    ) delay(20)
                }
            }
            onView(isRoot()).perform(waitForText("Review checklist"))
            val list = isAssignableFrom(androidx.recyclerview.widget.RecyclerView::class.java)
            runBlocking { io.github.kithwire.uikit.KithwireChat.client.disconnect() }
            // Espresso taps a view only when at least 90% of it is on screen, so the card's button
            // is brought fully into view after everything that can move the list, before each tap.
            onView(list).perform(showNewestMessage())
            onView(withTagValue(equalTo<Any>("kithwire.action.$actionId"))).perform(click())
            onView(isRoot()).perform(waitForText("Not connected"))
            capture("card-error")
            runBlocking { io.github.kithwire.uikit.KithwireChat.client.connect("bob") }
            onView(list).perform(showNewestMessage())
            onView(withTagValue(equalTo<Any>("kithwire.action.$actionId"))).perform(click())
            onView(isRoot()).perform(waitForText("Answered: Confirm review"))
            runBlocking {
                withTimeout(10000) {
                    while (
                        peer
                            .messages(cardsChannel)
                            .value
                            .firstOrNull { it.id == actionMessage.id }
                            ?.metadata
                            ?.array("_actions")
                            ?.any { it.str("action") == actionId } != true
                    ) delay(30)
                }
            }
            capture("cards")
        }
        ActivityScenario.launch(MainActivity::class.java).use {
            onView(withText("Bob · UI Review · Files")).perform(scrollTo(), click())
            onView(isRoot()).perform(waitForText("review.docx"))
            capture("files")
            onView(isAssignableFrom(androidx.recyclerview.widget.RecyclerView::class.java))
                .perform(scrollMessage(1))
            openPreview("review.pdf").perform(waitForText("1 page"), waitForBitmap())
            capture("pdf")
            androidx.test.espresso.Espresso.pressBack()
            onView(isAssignableFrom(androidx.recyclerview.widget.RecyclerView::class.java))
                .perform(scrollMessage(2))
            onView(withContentDescription(startsWith("Open file: review.mp4"))).perform(click())
            onView(isAssignableFrom(android.widget.VideoView::class.java))
                .inRoot(
                    androidx.test.espresso.matcher.RootMatchers.withDecorView(
                        hasDescendant(isAssignableFrom(android.widget.VideoView::class.java))
                    )
                )
                .perform(
                    object : ViewAction {
                        override fun getConstraints(): Matcher<View> =
                            isAssignableFrom(android.widget.VideoView::class.java)

                        override fun getDescription() = "wait for video to prepare"

                        override fun perform(ui: UiController, view: View) {
                            val video = view as android.widget.VideoView
                            val deadline = System.currentTimeMillis() + 10000
                            while (video.duration <= 0 && System.currentTimeMillis() < deadline) ui
                                .loopMainThreadForAtLeast(50)
                            check(video.duration > 0)
                        }
                    }
                )
            capture("video")
            onView(withText("Back"))
                .inRoot(
                    androidx.test.espresso.matcher.RootMatchers.withDecorView(
                        hasDescendant(isAssignableFrom(android.widget.VideoView::class.java))
                    )
                )
                .perform(click())
            onView(isAssignableFrom(androidx.recyclerview.widget.RecyclerView::class.java))
                .perform(scrollMessage(0))
            openPreview("review.png").perform(waitForText("Share file"), waitForBitmap())
            capture("image")
            androidx.test.espresso.Espresso.pressBack()
            onView(isAssignableFrom(androidx.recyclerview.widget.RecyclerView::class.java))
                .perform(scrollMessage(3))
            openPreview("review.docx").perform(waitForText("Open this document"))
            capture("document")
            androidx.test.espresso.Espresso.pressBack()
        }
        ActivityScenario.launch(MainActivity::class.java).use {
            onView(withText("Bob · UI Review · Agent")).perform(scrollTo(), click())
            onView(isRoot()).perform(waitForText("Read shared notes"))
            onView(withTagValue(equalTo<Any>("kithwire.reasoning"))).perform(click())
            onView(isRoot()).perform(waitForText("I checked the shared notes"))
            capture("agent")
        }
        ActivityScenario.launch(MainActivity::class.java).use {
            onView(withText("Bob · UI Review · Empty")).perform(scrollTo(), click())
            onView(isRoot()).perform(waitForText("No messages yet"))
            capture("empty")
        }
        peer.close()
    }

    @Test
    fun uploadNoticesAndMessageMenu() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        fun capture(name: String) {
            instrumentation.waitForIdleSync()
            File(context.getExternalFilesDir(null), "android-notice-$name.png").outputStream().use {
                instrumentation.uiAutomation
                    .takeScreenshot()
                    .compress(Bitmap.CompressFormat.PNG, 100, it)
            }
        }
        val channel = assumeVisualFoundation(context)
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            onView(withText("Bob · Friday plans")).perform(scrollTo(), click())
            runBlocking {
                val page = io.github.kithwire.uikit.KithwireChat.client.getMessages(channel)
                assertEquals(20, page.messages.size)
            }
            onView(isAssignableFrom(androidx.recyclerview.widget.RecyclerView::class.java))
                .perform(scrollMessage(19))
            onView(isRoot()).perform(waitForText("Agreed. See you Friday!"))
            scenario.onActivity { activity ->
                val fragment =
                    activity.supportFragmentManager.fragments
                        .filterIsInstance<io.github.kithwire.uikit.KithwireChannelFragment>()
                        .first()
                val model =
                    androidx.lifecycle
                        .ViewModelProvider(fragment)[
                            io.github.kithwire.uikit.ChannelViewModel::class.java]
                model.uploadName.value = "shared-notes.pdf"
            }
            onView(isRoot()).perform(waitForText("Uploading"))
            capture("uploading")
            scenario.onActivity { activity ->
                val fragment =
                    activity.supportFragmentManager.fragments
                        .filterIsInstance<io.github.kithwire.uikit.KithwireChannelFragment>()
                        .first()
                val model =
                    androidx.lifecycle
                        .ViewModelProvider(fragment)[
                            io.github.kithwire.uikit.ChannelViewModel::class.java]
                model.uploadName.value = null
                model.uploadError.value = "Upload failed. Try again."
            }
            onView(isRoot()).perform(waitForText("Upload failed. Try again."))
            capture("error")
            onView(withText("Dismiss")).perform(click())
            onView(isAssignableFrom(androidx.recyclerview.widget.RecyclerView::class.java))
                .perform(scrollMessage(19))
            onView(withText("Agreed. See you Friday!")).perform(longClick())
            onView(withText("Reply")).check(matches(isDisplayed()))
            capture("menu")
            androidx.test.espresso.Espresso.pressBack()
        }
    }

    /** Returns the seeded "Friday plans" channel ID, skipping when the fixture is absent. */
    private fun assumeVisualFoundation(context: android.content.Context): String {
        val seed =
            kithwireJson.parseToJsonElement(
                context.assets.open("seed.json").bufferedReader().readText()
            )
        val channel = seed.array("channels").lastOrNull { it.str("name") == "Friday plans" }
        org.junit.Assume.assumeTrue(
            "Run node scripts/native/seed-visual-foundation.mjs",
            channel != null,
        )
        return requireNotNull(channel).str("id")
    }

    private fun scrollMessage(position: Int) =
        object : ViewAction {
            override fun getConstraints(): Matcher<View> =
                isAssignableFrom(androidx.recyclerview.widget.RecyclerView::class.java)

            override fun getDescription() = "scroll to message $position"

            override fun perform(ui: UiController, view: View) {
                val list = view as androidx.recyclerview.widget.RecyclerView
                (list.layoutManager as androidx.recyclerview.widget.LinearLayoutManager)
                    .scrollToPositionWithOffset(position, 0)
                ui.loopMainThreadForAtLeast(350)
            }
        }

    /** Rests the list on its newest message, whose action buttons are at its end. */
    private fun showNewestMessage() =
        object : ViewAction {
            override fun getConstraints(): Matcher<View> =
                isAssignableFrom(androidx.recyclerview.widget.RecyclerView::class.java)

            override fun getDescription() = "show the newest message"

            override fun perform(ui: UiController, view: View) {
                val list = view as androidx.recyclerview.widget.RecyclerView
                val deadline = System.currentTimeMillis() + 5000
                do {
                    list.scrollToPosition(requireNotNull(list.adapter).itemCount - 1)
                    ui.loopMainThreadForAtLeast(100)
                } while (list.canScrollVertically(1) && System.currentTimeMillis() < deadline)
                check(!list.canScrollVertically(1)) { "The list is not at its newest message" }
                ui.loopMainThreadForAtLeast(300)
            }
        }

    private fun showKeyboard() =
        object : ViewAction {
            override fun getConstraints(): Matcher<View> =
                isAssignableFrom(android.widget.EditText::class.java)

            override fun getDescription() = "show and wait for software keyboard"

            override fun perform(ui: UiController, view: View) {
                view.requestFocus()
                val manager =
                    view.context.getSystemService(android.content.Context.INPUT_METHOD_SERVICE)
                        as android.view.inputmethod.InputMethodManager
                manager.showSoftInput(
                    view,
                    android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT,
                )
                val end = System.currentTimeMillis() + 5000
                while (
                    view.rootWindowInsets?.isVisible(android.view.WindowInsets.Type.ime()) !=
                        true && System.currentTimeMillis() < end
                ) ui.loopMainThreadForAtLeast(50)
                check(
                    view.rootWindowInsets?.isVisible(android.view.WindowInsets.Type.ime()) == true
                )
                ui.loopMainThreadForAtLeast(300)
            }
        }

    // The signed URL is fetched asynchronously. Espresso can otherwise select the conversation
    // window before the preview opens and keep looking for the page count in that old window.
    private fun openPreview(name: String): androidx.test.espresso.ViewInteraction {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val monitor =
            instrumentation.addMonitor(KithwireAttachmentActivity::class.java.name, null, false)
        try {
            onView(withContentDescription(startsWith("Open file: $name"))).perform(click())
            val preview =
                checkNotNull(monitor.waitForActivityWithTimeout(10000)) {
                    "Preview did not open for $name"
                }
            return onView(isRoot()).inRoot(withDecorView(sameInstance(preview.window.decorView)))
        } finally {
            instrumentation.removeMonitor(monitor)
        }
    }

    private fun waitForBitmap() =
        object : ViewAction {
            override fun getConstraints(): Matcher<View> = isRoot()

            override fun getDescription() = "wait for visible decoded preview"

            override fun perform(ui: UiController, root: View) {
                fun rendered(view: View): Boolean =
                    (view is android.widget.ImageView &&
                        view.isShown &&
                        view.width > 0 &&
                        view.height > 0 &&
                        view.drawable is android.graphics.drawable.BitmapDrawable) ||
                        (view is ViewGroup &&
                            (0 until view.childCount).any { rendered(view.getChildAt(it)) })
                val deadline = System.currentTimeMillis() + 10000
                while (!rendered(root) && System.currentTimeMillis() < deadline) ui
                    .loopMainThreadForAtLeast(50)
                check(rendered(root)) { "Preview bitmap was not rendered" }
                ui.loopMainThreadForAtLeast(400)
            }
        }

    private fun waitForText(text: String) =
        object : ViewAction {
            override fun getConstraints(): Matcher<View> = isRoot()

            override fun getDescription() = "wait for rendered text: $text"

            override fun perform(ui: UiController, root: View) {
                fun contains(view: View): Boolean =
                    (view is TextView && view.text.toString().contains(text)) ||
                        (view is ViewGroup &&
                            (0 until view.childCount).any { contains(view.getChildAt(it)) })
                val end = System.currentTimeMillis() + 10000
                while (!contains(root) && System.currentTimeMillis() < end) ui
                    .loopMainThreadForAtLeast(50)
                check(contains(root)) { "Text was not rendered: $text" }
            }
        }
}
