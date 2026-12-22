package io.github.kithwire.uikit

import android.content.Context
import android.view.ContextThemeWrapper
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import io.github.kithwire.chat.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** Data the types do not promise but cached rows, newer gateways and Agents produce. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class UiToleranceTest {
    private val context: Context =
        ContextThemeWrapper(RuntimeEnvironment.getApplication(), R.style.Theme_Kithwire_Light)

    private fun texts(view: View): List<String> =
        when (view) {
            is TextView -> listOf(view.text.toString())
            is ViewGroup -> (0 until view.childCount).flatMap { texts(view.getChildAt(it)) }
            else -> emptyList()
        }

    private fun bound(message: Message): View {
        val adapter = MessageListAdapter("bob", CardRegistry()).apply { agentIds = setOf("agent") }
        adapter.submit(listOf(message))
        val holder = adapter.onCreateViewHolder(LinearLayout(context), adapter.getItemViewType(0))
        adapter.onBindViewHolder(holder, 0)
        return holder.stack
    }

    private fun card(metadata: kotlinx.serialization.json.JsonObject, customType: String) =
        BuiltInCardView(
            context,
            Message(
                id = 1,
                channelId = "c",
                senderId = "alice",
                type = "custom",
                customType = customType,
                metadata = metadata,
            ),
            onAction = { _, _ -> },
            onOpen = {},
        )

    @Test
    fun anUnknownMessageTypeRendersTheUnknownFallback() {
        val voice = Message(channelId = "c", senderId = "alice", type = "voice", content = "")
        assertEquals("unknown", voice.resolvedType)
        assertTrue("This message can't be shown" in texts(bound(voice)))
        assertTrue("Hello" in texts(bound(voice.copy(content = "Hello"))))
    }

    @Test
    fun attachmentsWithoutANameOrWithAnUppercaseTypeRender() {
        val nameless =
            AttachmentView(
                context,
                Attachment(storageKey = "", fileName = "", mimeType = "", fileSize = 0),
                { "" },
            ) {}
        assertTrue("Attachment" in texts(nameless))
        val image =
            AttachmentView(
                context,
                Attachment(storageKey = "k", fileName = "p", mimeType = "IMAGE/PNG", fileSize = 1),
                { "" },
            ) {}
        assertEquals(LinearLayout.VERTICAL, image.orientation)
    }

    @Test
    fun repeatedActionAndActivityIdsAreShownOnce() {
        val actions =
            card(
                obj(
                    "actions" to
                        listOf(
                            obj("id" to "approve", "label" to "Approve"),
                            obj("id" to "approve", "label" to "Again"),
                        )
                ),
                "action_card",
            )
        assertEquals(listOf("Approve"), actions.actionButtons.map { it.text.toString() })
        val item = obj("id" to "a", "label" to "Search", "status" to "running")
        val stack =
            bound(
                Message(
                    channelId = "c",
                    senderId = "agent",
                    content = "Working",
                    metadata = obj("activity" to listOf(item, item)),
                )
            )
        assertEquals(1, texts(stack).count { it.endsWith("Search") })
    }

    @Test
    fun linkCardsShowTheHostThatWillOpen() {
        fun host(url: String) = texts(card(obj("title" to "T", "url" to url), "link_preview"))
        assertTrue("example.com" in host("https://EXAMPLE.com:443/a"))
        assertTrue("127.0.0.1:8080" in host("http://127.0.0.1:8080/"))
        for (refused in
            listOf(
                "https://0x7f.1/",
                "https://2130706433/",
                "https://trusted.com@evil.com/",
                "https://bücher.de/",
                "https://evil.com\\\\@trusted.com/",
                "javascript:alert(1)",
            )) assertTrue(refused, "This link is unavailable." in host(refused))
    }
}
