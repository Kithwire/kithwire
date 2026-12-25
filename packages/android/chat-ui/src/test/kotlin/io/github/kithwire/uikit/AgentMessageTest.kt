package io.github.kithwire.uikit

import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.InsetDrawable
import android.text.Spanned
import android.text.style.ClickableSpan
import android.text.style.LeadingMarginSpan
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.view.ContextThemeWrapper
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import io.github.kithwire.chat.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** What an Agent's message shows that a person's does not: Markdown and suggested replies. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24, 34])
class AgentMessageTest {
    private val context: Context =
        ContextThemeWrapper(RuntimeEnvironment.getApplication(), R.style.Theme_Kithwire_Light)
    private val opened = mutableListOf<String>()
    private val chosen = mutableListOf<String>()

    private fun render(source: String) = AgentMarkdown.render(context, source) { opened += it }

    private inline fun <reified T : Any> Spanned.marked(): List<String> =
        getSpans(0, length, T::class.java).sortedBy(::getSpanStart).map {
            substring(getSpanStart(it), getSpanEnd(it))
        }

    private fun message(id: Long, sender: String, content: String, vararg replies: String) =
        Message(
            id = id,
            channelId = "c",
            senderId = sender,
            content = content,
            metadata = obj("suggested_replies" to replies.toList()),
            createdAt = "2026-12-17T10:00:0${id}Z",
        )

    private fun adapter(vararg messages: Message) =
        MessageListAdapter("alice", CardRegistry()).apply {
            onOpenLink = { opened += it }
            onSuggestedReply = { chosen += it }
            updateAgentIds(setOf("agent"))
            submit(messages.toList())
        }

    private fun MessageListAdapter.row(position: Int): LinearLayout {
        val holder = onCreateViewHolder(LinearLayout(context), getItemViewType(position))
        onBindViewHolder(holder, position)
        return holder.stack
    }

    private fun views(view: View): List<View> =
        listOf(view) +
            ((view as? ViewGroup)?.let { group ->
                (0 until group.childCount).flatMap { views(group.getChildAt(it)) }
            } ?: emptyList())

    private fun texts(view: View) = views(view).filterIsInstance<TextView>()

    private fun replies(view: View) =
        views(view).filterIsInstance<SuggestedRepliesView>().flatMap { group ->
            views(group).filterIsInstance<Button>()
        }

    @Test
    fun emphasisHeadingsAndCodeAreStyledWithoutTheirSyntax() {
        val text = render("# Fever\nTake **rest** and *water*, not `aspirin`.")
        assertEquals("Fever\n\nTake rest and water, not aspirin.", text.toString())
        val bold =
            text.getSpans(0, text.length, StyleSpan::class.java).filter {
                it.style == Typeface.BOLD
            }
        assertEquals(
            setOf("Fever", "rest"),
            bold.map { text.substring(text.getSpanStart(it), text.getSpanEnd(it)) }.toSet(),
        )
        assertEquals(listOf("aspirin"), text.marked<TypefaceSpan>())
    }

    @Test
    fun listsKeepTheirMarkersAndIndentEveryLine() {
        val text =
            render("Try:\n\n- rest\n- fluids\n  and soup\n  1. water\n  2. tea\n\nThen call.")
        assertEquals(
            "Try:\n\n• rest\n• fluids\nand soup\n1. water\n2. tea\n\nThen call.",
            text.toString(),
        )
        val margins =
            text
                .getSpans(0, text.length, LeadingMarginSpan.Standard::class.java)
                .sortedBy(text::getSpanStart)
                .map { it.getLeadingMargin(true) / context.dp(16) }
        assertEquals(listOf(0, 0, 1, 1, 1), margins)
    }

    @Test
    fun aQuoteAndTheTextAfterItStandApart() {
        assertEquals("Before\n\nquoted\n\nAfter", render("Before\n\n> quoted\n\nAfter").toString())
        assertEquals("• one\n• two", render("> - one\n> - two").toString())
    }

    @Test
    fun onlyUnambiguousWebLinksCanBeOpened() {
        val text =
            render(
                "[Book](https://example.com/book) [bad](javascript:alert) " +
                    "[odd](https://user@example.com) https://example.com/a_b. `https://example.com/c`"
            )
        assertEquals(listOf("Book", "https://example.com/a_b"), text.marked<ClickableSpan>())
        text.getSpans(0, text.length, ClickableSpan::class.java).forEach {
            it.onClick(View(context))
        }
        assertEquals(setOf("https://example.com/book", "https://example.com/a_b"), opened.toSet())
    }

    @Test
    fun rawHtmlAndBareSyntaxAreShownAsWritten() {
        assertEquals("a <b>c</b>", render("a <b>c</b>").toString())
        assertEquals("[x]: https://example.com", render("[x]: https://example.com").toString())
    }

    @Test
    fun onlyAnAgentsMessageIsReadAsMarkdown() {
        val adapter = adapter(message(1, "alice", "2 **3** 4"), message(2, "agent", "2 **3** 4"))
        assertTrue(texts(adapter.row(0)).any { it.text.toString() == "2 **3** 4" })
        val agentRow = adapter.row(1)
        assertTrue(texts(agentRow).any { it.text.toString() == "2 3 4" })
        // TalkBack reads the text, not its syntax.
        assertTrue(agentRow.contentDescription.contains("2 3 4"))
    }

    @Test
    fun aRowOffersItsLinksToAccessibilityServices() {
        val adapter = adapter(message(1, "agent", "[Book](https://example.com/book)"))
        val info = adapter.row(0).createAccessibilityNodeInfo()
        val action = info.actionList.single { it.label == "Open link: Book" }
        assertNotNull(action)
    }

    @Test
    fun reboundRowsDropTheLinksOfTheMessageTheyShowedBefore() {
        val adapter =
            adapter(
                message(1, "agent", "[Book](https://example.com/book)"),
                message(2, "agent", "No link"),
            )
        val holder = adapter.onCreateViewHolder(LinearLayout(context), 0)
        adapter.onBindViewHolder(holder, 0)
        adapter.onBindViewHolder(holder, 1)
        val labels = holder.stack.createAccessibilityNodeInfo().actionList.map { it.label }
        assertFalse("Open link: Book" in labels)
    }

    @Test
    fun theNewestAgentMessageShowsItsRepliesAndReportsTheChoice() {
        val adapter =
            adapter(message(1, "agent", "Hi", "Old"), message(2, "agent", "Book?", "Yes", "No"))
        assertEquals(emptyList<Button>(), replies(adapter.row(0)))
        val buttons = replies(adapter.row(1))
        assertEquals(listOf("Yes", "No"), buttons.map { it.text.toString() })
        buttons[1].performClick()
        assertEquals(listOf("No"), chosen)
    }

    @Test
    fun aSuggestedReplyIsDrawnSmallerThanItsTouchTarget() {
        val row = adapter(message(1, "agent", "Book?", "Yes", "No")).row(0)
        val unbounded = View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
        replies(row).forEach { button ->
            button.measure(unbounded, unbounded)
            assertTrue(button.measuredHeight >= context.minTouchTargetPx())
            val outline = button.background as InsetDrawable
            outline.setBounds(0, 0, button.measuredWidth, button.measuredHeight)
            val drawn = outline.drawable!!.bounds
            assertEquals(context.dp(4), drawn.top)
            assertEquals(button.measuredHeight - context.dp(4), drawn.bottom)
            assertEquals(button.measuredWidth, drawn.width())
        }
    }

    @Test
    fun repliesFollowTheAgentRecordAndGoWithTheAnswer() {
        val question = message(1, "agent", "Book?", "Yes")
        val adapter = MessageListAdapter("alice", CardRegistry())
        adapter.submit(listOf(question))
        assertEquals(emptyList<Button>(), replies(adapter.row(0)))
        adapter.updateAgentIds(setOf("agent"))
        assertEquals(1, replies(adapter.row(0)).size)
        adapter.submit(listOf(question, message(2, "alice", "Yes")))
        assertEquals(emptyList<Button>(), replies(adapter.row(0)))
    }
}
