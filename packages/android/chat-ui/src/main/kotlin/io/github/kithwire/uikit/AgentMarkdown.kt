package io.github.kithwire.uikit

import android.content.Context
import android.graphics.Typeface
import android.text.Spannable
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.method.LinkMovementMethod
import android.text.style.BackgroundColorSpan
import android.text.style.ClickableSpan
import android.text.style.LeadingMarginSpan
import android.text.style.QuoteSpan
import android.text.style.RelativeSizeSpan
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.widget.TextView
import org.commonmark.node.*
import org.commonmark.parser.Parser

/**
 * The Markdown (CommonMark) an Agent writes, as styled text. Raw HTML is shown as written, an image
 * by its alternative text, and only an unambiguous http(s) link ([WebUrl]) can be opened.
 */
internal object AgentMarkdown {
    private val parser: Parser = Parser.builder().build()
    private val bareUrl = Regex("https?://[^\\s<>\"]+", RegexOption.IGNORE_CASE)

    fun render(context: Context, source: String, onOpenLink: (String) -> Unit): Spanned {
        val text = SpannableStringBuilder()
        parser.parse(source).accept(Renderer(context, text, onOpenLink))
        linkBareUrls(context, text, onOpenLink)
        // Nothing but syntax (a link definition, say): show what the Agent wrote.
        return if (text.isBlank()) SpannableStringBuilder(source) else text
    }

    /** A URL written without link syntax opens too, except inside code. */
    private fun linkBareUrls(
        context: Context,
        text: SpannableStringBuilder,
        onOpenLink: (String) -> Unit,
    ) {
        for (match in bareUrl.findAll(text.toString())) {
            val url = match.value.trimEnd('.', ',', ';', ':', '!', '?', ')', ']', '\'', '*', '_')
            val start = match.range.first
            val end = start + url.length
            val taken =
                text.getSpans(start, end, LinkSpan::class.java).isNotEmpty() ||
                    text.getSpans(start, end, TypefaceSpan::class.java).isNotEmpty()
            if (!taken && WebUrl.parse(url) != null)
                text.setSpan(
                    LinkSpan(context.kithwireColor(R.attr.kithwire_primary), url, onOpenLink),
                    start,
                    end,
                    Spanned.SPAN_EXCLUSIVE_EXCLUSIVE,
                )
        }
    }

    private class Renderer(
        private val context: Context,
        private val text: SpannableStringBuilder,
        private val onOpenLink: (String) -> Unit,
    ) : AbstractVisitor() {
        private val step = context.dp(16)
        /** How many lists enclose the current block. */
        private var depth = 0
        /** The marker of the list item whose first block is still to come. */
        private var marker: String? = null
        /** A quote has made room already for the first block in it. */
        private var separated = false

        override fun visit(paragraph: Paragraph) = block(paragraph) { visitChildren(paragraph) }

        override fun visit(heading: Heading) =
            block(heading) {
                val start = text.length
                visitChildren(heading)
                style(start, StyleSpan(Typeface.BOLD))
                if (heading.level <= 2)
                    style(start, RelativeSizeSpan(if (heading.level == 1) 1.25f else 1.125f))
            }

        override fun visit(code: FencedCodeBlock) = codeBlock(code, code.literal)

        override fun visit(code: IndentedCodeBlock) = codeBlock(code, code.literal)

        override fun visit(html: HtmlBlock) = block(html) { text.append(html.literal) }

        override fun visit(line: ThematicBreak) = block(line) { text.append("———") }

        override fun visit(quote: BlockQuote) {
            separate(quote)
            separated = true
            val start = text.length
            visitChildren(quote)
            separated = false
            style(start, QuoteSpan(context.kithwireColor(R.attr.kithwire_primary)))
        }

        override fun visit(list: BulletList) = list(list) { "•" }

        override fun visit(list: OrderedList) {
            val first = list.markerStartNumber ?: 1
            list(list) { index -> "${first + index}." }
        }

        override fun visit(emphasis: Emphasis) =
            styled(StyleSpan(Typeface.ITALIC)) { visitChildren(emphasis) }

        override fun visit(strong: StrongEmphasis) =
            styled(StyleSpan(Typeface.BOLD)) { visitChildren(strong) }

        override fun visit(code: Code) {
            val start = text.length
            text.append(code.literal)
            codeStyle(start)
        }

        override fun visit(link: Link) {
            val start = text.length
            visitChildren(link)
            if (WebUrl.parse(link.destination) != null)
                style(
                    start,
                    LinkSpan(
                        context.kithwireColor(R.attr.kithwire_primary),
                        link.destination,
                        onOpenLink,
                    ),
                )
        }

        override fun visit(node: Text) {
            text.append(node.literal)
        }

        override fun visit(html: HtmlInline) {
            text.append(html.literal)
        }

        // An Agent breaks a line where it wants one, as people do in chat.
        override fun visit(line: SoftLineBreak) {
            text.append('\n')
        }

        override fun visit(line: HardLineBreak) {
            text.append('\n')
        }

        private fun list(list: ListBlock, markerOf: (Int) -> String) {
            // A list that opens an item begins on the line after that item's marker.
            marker?.let { block(list) {} }
            depth++
            var item = list.firstChild
            var index = 0
            while (item != null) {
                marker = markerOf(index++)
                // An item without content still shows its marker.
                if (item.firstChild == null) block(item) {} else visitChildren(item)
                item = item.next
            }
            depth--
        }

        private fun codeBlock(node: Node, literal: String) =
            block(node) {
                val start = text.length
                text.append(literal.trimEnd('\n'))
                codeStyle(start)
            }

        private fun codeStyle(start: Int) {
            style(start, TypefaceSpan("monospace"))
            style(start, BackgroundColorSpan(context.kithwireColor(R.attr.kithwire_surface)))
        }

        /** One block on lines of its own, indented under the lists that enclose it. */
        private fun block(node: Node, content: () -> Unit) {
            separate(node)
            val start = text.length
            val opensItem = marker != null
            marker?.let { text.append(it).append(' ') }
            marker = null
            content()
            if (depth == 0) return
            // Android starts a paragraph at every line break, so each line gets its own margin.
            var line = start
            while (line < text.length) {
                val end = text.indexOf("\n", line).let { if (it < 0) text.length else it + 1 }
                val first = if (opensItem && line == start) (depth - 1) * step else depth * step
                text.setSpan(
                    LeadingMarginSpan.Standard(first, depth * step),
                    line,
                    end,
                    Spanned.SPAN_EXCLUSIVE_EXCLUSIVE,
                )
                line = end
            }
        }

        /** Blocks stand a blank line apart; the lines of a tight list follow each other. */
        private fun separate(node: Node) {
            if (separated || text.isEmpty()) {
                separated = false
                return
            }
            val item = generateSequence(node.parent) { it.parent }.firstOrNull { it is ListItem }
            val tight = (item?.parent as? ListBlock)?.isTight == true
            val opensOutermostList = depth == 1 && marker != null && item?.previous == null
            text.append(if (tight && !opensOutermostList) "\n" else "\n\n")
        }

        private fun styled(span: Any, content: () -> Unit) {
            val start = text.length
            content()
            style(start, span)
        }

        private fun style(start: Int, span: Any) {
            if (start < text.length)
                text.setSpan(span, start, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }

        private fun SpannableStringBuilder.indexOf(value: String, from: Int) =
            android.text.TextUtils.indexOf(this, value, from)
    }

    /** A link that keeps its underline: colour alone never marks it. */
    class LinkSpan(
        private val color: Int,
        val url: String,
        private val onOpenLink: (String) -> Unit,
    ) : ClickableSpan() {
        override fun onClick(widget: View) = onOpenLink(url)

        override fun updateDrawState(paint: TextPaint) {
            paint.color = color
            paint.isUnderlineText = true
        }
    }

    /** Opens a link on a tap only: a long press belongs to the message's menu. */
    object LinkTaps : LinkMovementMethod() {
        override fun onTouchEvent(widget: TextView, buffer: Spannable, event: MotionEvent) =
            if (
                event.action == MotionEvent.ACTION_UP &&
                    event.eventTime - event.downTime >= ViewConfiguration.getLongPressTimeout()
            )
                false
            else super.onTouchEvent(widget, buffer, event)
    }
}
