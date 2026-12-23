package io.github.kithwire.uikit

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.graphics.drawable.StateListDrawable
import android.text.Spanned
import android.text.style.ClickableSpan
import android.util.TypedValue
import android.view.*
import android.widget.*
import androidx.annotation.DimenRes
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.RecyclerView
import io.github.kithwire.chat.*
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlin.math.ceil
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

fun Context.kithwireColor(attribute: Int): Int {
    val value = TypedValue()
    if (theme.resolveAttribute(attribute, value, true)) {
        if (value.type in TypedValue.TYPE_FIRST_COLOR_INT..TypedValue.TYPE_LAST_COLOR_INT) {
            return value.data
        }
        if (value.resourceId != 0) {
            return ContextCompat.getColor(this, value.resourceId)
        }
    }
    // Resolve missing host overrides through the generated day/night theme.
    // Keep the historical fallback to the text color for unknown attributes.
    val colors = obtainStyledAttributes(R.style.Theme_Kithwire_DayNight, intArrayOf(attribute))
    return try {
        if (attribute == R.attr.kithwire_text || colors.hasValue(0)) colors.getColor(0, Color.BLACK)
        else kithwireColor(R.attr.kithwire_text)
    } finally {
        colors.recycle()
    }
}

internal fun Context.dp(value: Int) = (value * resources.displayMetrics.density).toInt()

/**
 * Minimum accessible touch target (48dp), rounded up so fractional densities never drop below 48dp.
 */
internal fun Context.minTouchTargetPx(): Int = ceil(48f * resources.displayMetrics.density).toInt()

internal fun Context.dimenPx(@DimenRes id: Int): Int = resources.getDimensionPixelSize(id)

internal fun Context.dimenDp(@DimenRes id: Int): Int {
    val density = resources.displayMetrics.density
    return if (density > 0f) (resources.getDimension(id) / density).toInt() else 0
}

/** Up to two word-initial letters, matching iOS and React Native avatars. */
internal fun kithwireInitials(name: String): String =
    name
        .trim()
        .split(Regex("\\s+"))
        .filter { it.isNotEmpty() }
        .take(2)
        .mapNotNull { part ->
            val cp = part.codePointAt(0)
            String(Character.toChars(cp))
        }
        .joinToString("")
        .uppercase()

/** A rounded fill; `stroke`, when given, draws a 1dp boundary in that colour. */
internal fun Context.kithwireSurface(color: Int, radius: Int = 16, stroke: Int? = null) =
    GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
        if (stroke != null) setStroke(dp(1), stroke)
    }

internal fun Context.messageBubble(own: Boolean): GradientDrawable =
    kithwireSurface(
        kithwireColor(if (own) R.attr.kithwire_bubbleOutgoing else R.attr.kithwire_bubbleIncoming),
        dimenDp(R.dimen.kithwire_radius_bubble),
    )

/**
 * A control's background: its fill and boundary (`kithwire_controlBorder` unless the fill itself
 * contrasts with what surrounds it), replaced by a 2dp `kithwire_focus` ring while the control has
 * keyboard or D-pad focus. Filled actions use an inset ring in the icon or text colour when
 * pressed. A surface-coloured ripple can wash out their foreground during a long press.
 */
internal fun Context.kithwireControl(
    color: Int,
    radius: Int = 12,
    stroke: Int? = kithwireColor(R.attr.kithwire_controlBorder),
    pressedStroke: Int? = null,
): Drawable {
    val states =
        StateListDrawable().apply {
            if (pressedStroke != null) {
                addState(
                    intArrayOf(android.R.attr.state_enabled, android.R.attr.state_pressed),
                    kithwireSurface(color, radius).apply { setStroke(dp(2), pressedStroke) },
                )
            }
            addState(
                intArrayOf(android.R.attr.state_focused),
                kithwireSurface(color, radius).apply {
                    setStroke(dp(2), kithwireColor(R.attr.kithwire_focus))
                },
            )
            addState(intArrayOf(), kithwireSurface(color, radius, stroke))
        }
    if (pressedStroke != null) return states
    val mask = kithwireSurface(Color.WHITE, radius)
    return RippleDrawable(
        ColorStateList.valueOf(kithwireColor(R.attr.kithwire_border)),
        states,
        mask,
    )
}

internal fun parseInstant(value: String): Instant? =
    runCatching { Instant.parse(value) }
        .recoverCatching { OffsetDateTime.parse(value).toInstant() }
        .getOrNull()

internal fun messageTime(value: String): String =
    parseInstant(value)
        ?.atZone(ZoneId.systemDefault())
        ?.format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT))
        .orEmpty()

/** The local calendar day of a timestamp, keyed like [shouldGroup]; null when unparseable. */
internal fun localDay(value: String): LocalDate? =
    parseInstant(value)?.atZone(ZoneId.systemDefault())?.toLocalDate()

// The gateway fills a missing nickname with the user ID.
private fun String.displayNameFor(userId: String): String? =
    trim().takeUnless { it.isEmpty() || it == userId }

private fun JsonObject.profileName(userId: String): String? =
    str("nickname").displayNameFor(userId) ?: str("name").displayNameFor(userId)

/** Tag on the time/receipt footer row of a message group. */
internal const val FOOTER_TAG = "kithwire.footer"

open class MessageViewHolder(val stack: LinearLayout) : RecyclerView.ViewHolder(stack) {
    /** Whether the sender avatar is drawn beside this row (last incoming row of a group). */
    var showsAvatar = false
        internal set

    /**
     * The message this row was last bound to. A row on screen keeps saying which message it shows
     * when the adapter's list has moved on and the list has not been laid out again yet.
     */
    var message: Message? = null
        internal set

    /** The accessibility actions of the row's links, replaced on every bind. */
    internal val linkActions = mutableListOf<Int>()
}

class TextMessageViewHolder(stack: LinearLayout) : MessageViewHolder(stack)

class FileMessageViewHolder(stack: LinearLayout) : MessageViewHolder(stack)

class ImageMessageViewHolder(stack: LinearLayout) : MessageViewHolder(stack)

class VideoMessageViewHolder(stack: LinearLayout) : MessageViewHolder(stack)

class SystemMessageViewHolder(stack: LinearLayout) : MessageViewHolder(stack)

class CustomCardViewHolder(stack: LinearLayout) : MessageViewHolder(stack)

class UnknownMessageViewHolder(stack: LinearLayout) : MessageViewHolder(stack)

/**
 * [userId] is the viewer: whose messages are styled as their own and what `visible_to` shows. The
 * channel screen changes it, with the timeline, when another identity signs in.
 */
open class MessageListAdapter(var userId: String, val cards: CardRegistry) :
    RecyclerView.Adapter<MessageViewHolder>() {
    var messages: List<Message> = emptyList()
        private set

    /**
     * The channel's Agent participants ([Participant.isAgent]). Agent presentation (the badge,
     * reasoning, activity, the working state of a Stream) follows the sender's membership in this
     * set, never the message's own `metadata.agent`.
     */
    var agentIds: Set<String> = emptySet()
    var receipts: Map<String, Long> = emptyMap()
    var onClick: (Message) -> Unit = {}
    var onLongClick: (View, Message) -> Unit = { _, _ -> }
    var pendingActions: Set<Long> = emptySet()
    var actionErrors: Map<Long, String> = emptyMap()
    var onAttachment: (Message, Attachment) -> Unit = { _, _ -> }
    var attachmentSource: suspend (Message, Attachment) -> String = { _, a ->
        requireNotNull(a.url)
    }
    var onOpenLink: (String) -> Unit = {}
    var onAction: (Message, String, JsonObject) -> Unit = { _, _, _ -> }
    /** A reply the newest Agent message offers ([SuggestedReplies]) was chosen. */
    var onSuggestedReply: (String) -> Unit = {}
    /** Keys of completed activity lists the user expanded; survives rebinds. */
    private val expandedActivity = mutableSetOf<String>()
    private var parentById: Map<Long, Message> = emptyMap()
    private var participantNames: Map<String, String> = emptyMap()
    private var senderNames: Map<String, String> = emptyMap()
    private var attachedRecyclerView: RecyclerView? = null
    private var recyclerWidthPx: Int = 0
    private var lastBoundContainerWidth: Int = 0
    private var rowGrouping: List<RowGrouping> = emptyList()
    private val widthListener =
        View.OnLayoutChangeListener { view, left, _, right, _, _, _, _, _ ->
            val nextWidth = right - left
            if (nextWidth > 0 && nextWidth != recyclerWidthPx) {
                recyclerWidthPx = nextWidth
                if (
                    messages.isNotEmpty() &&
                        (lastBoundContainerWidth == 0 || nextWidth != lastBoundContainerWidth)
                ) {
                    view.post { notifyItemRangeChanged(0, messages.size) }
                }
            }
        }

    private data class ParentSummary(
        val sender: String,
        val content: String,
        val isDeleted: Boolean,
    )

    private data class RowGrouping(
        val own: Boolean,
        val system: Boolean,
        val showDateHeader: Boolean,
        val dateHeaderText: String?,
        val groupWithPrev: Boolean,
        val groupWithNext: Boolean,
        val showSender: Boolean,
        val showTimestamp: Boolean,
        val showEditedInline: Boolean,
        val showAvatar: Boolean,
        val parentSummary: ParentSummary?,
        val suggestedReplies: List<String>,
    )

    private fun computeGrouping(
        list: List<Message>,
        parents: Map<Long, Message>,
        viewerId: String,
    ): List<RowGrouping> {
        if (list.isEmpty()) return emptyList()
        val formatter = DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)
        val days = list.map { localDay(it.createdAt) }
        val replies = SuggestedReplies.of(list, agentIds)
        return List(list.size) { index ->
            val m = list[index]
            val prev = list.getOrNull(index - 1)
            val next = list.getOrNull(index + 1)
            val own = m.senderId == viewerId
            val system = m.type == "system" || m.isDeleted
            val day = days[index]
            val prevDay = if (index > 0) days[index - 1] else null
            val showDateHeader = day != null && day != prevDay
            val dateHeaderText = if (showDateHeader) day!!.format(formatter) else null
            val groupWithPrev = shouldGroup(prev, m)
            val groupWithNext = shouldGroup(m, next)
            val groupEnd = !groupWithNext
            val edited = m.type == "text" && m.updatedAt.isNotEmpty() && m.updatedAt != m.createdAt
            RowGrouping(
                own = own,
                system = system,
                showDateHeader = showDateHeader,
                dateHeaderText = dateHeaderText,
                groupWithPrev = groupWithPrev,
                groupWithNext = groupWithNext,
                showSender = !system && !own && !groupWithPrev,
                showTimestamp = groupEnd && !system,
                showEditedInline = !system && !groupEnd && edited,
                showAvatar = !own && !system && groupEnd,
                parentSummary = parentSummary(m, parents),
                suggestedReplies = if (index == list.lastIndex) replies else emptyList(),
            )
        }
    }

    private fun indexParents(list: List<Message>): Map<Long, Message> {
        if (list.isEmpty()) return emptyMap()
        val map = HashMap<Long, Message>(list.size)
        for (message in list) {
            if (message.id > 0) map[message.id] = message
        }
        return map
    }

    private fun parentSummary(message: Message, parents: Map<Long, Message>): ParentSummary? {
        val parent = message.parentId?.let { parents[it] } ?: return null
        return ParentSummary(
            sender = parent.senderId,
            content = parent.content,
            isDeleted = parent.isDeleted,
        )
    }

    override fun onAttachedToRecyclerView(recyclerView: RecyclerView) {
        super.onAttachedToRecyclerView(recyclerView)
        attachedRecyclerView = recyclerView
        recyclerWidthPx = recyclerView.width
        recyclerView.addOnLayoutChangeListener(widthListener)
    }

    override fun onDetachedFromRecyclerView(recyclerView: RecyclerView) {
        recyclerView.removeOnLayoutChangeListener(widthListener)
        if (attachedRecyclerView === recyclerView) {
            attachedRecyclerView = null
            recyclerWidthPx = 0
        }
        super.onDetachedFromRecyclerView(recyclerView)
    }

    fun updatePendingActions(next: Set<Long>) {
        if (pendingActions == next) return
        val changed = (pendingActions - next) + (next - pendingActions)
        pendingActions = next
        messages.forEachIndexed { index, message ->
            if (message.id in changed) notifyItemChanged(index)
        }
    }

    fun updateActionErrors(next: Map<Long, String>) {
        if (actionErrors == next) return
        val changed =
            (actionErrors.keys + next.keys).filterTo(HashSet()) { actionErrors[it] != next[it] }
        actionErrors = next
        messages.forEachIndexed { index, message ->
            if (message.id in changed) notifyItemChanged(index)
        }
    }

    fun updateAgentIds(next: Set<String>) {
        if (agentIds == next) return
        val changed = (agentIds - next) + (next - agentIds)
        agentIds = next
        rowGrouping = computeGrouping(messages, parentById, userId)
        messages.forEachIndexed { index, message ->
            if (message.senderId in changed) notifyItemChanged(index)
        }
    }

    fun updateReceipts(next: Map<String, Long>) {
        if (receipts == next) return
        val oldMax = receipts.filterKeys { it != userId }.values.maxOrNull() ?: 0L
        val newMax = next.filterKeys { it != userId }.values.maxOrNull() ?: 0L
        receipts = next
        if (oldMax == newMax) return
        messages.forEachIndexed { index, message ->
            if (message.senderId == userId && message.id > 0) {
                val wasRead = message.id <= oldMax
                val isRead = message.id <= newMax
                if (wasRead != isRead) notifyItemChanged(index)
            }
        }
    }

    internal fun updateParticipants(participants: List<Participant>) {
        val next = buildMap {
            for (member in participants) {
                val name =
                    member.nickname?.displayNameFor(member.userId)
                        ?: member.metadata.profileName(member.userId)
                if (name != null) put(member.userId, name)
            }
        }
        if (participantNames == next) return
        participantNames = next
        // A name may occur on a different sender's row, in a reply or an answered card.
        if (messages.isNotEmpty()) notifyItemRangeChanged(0, messages.size)
    }

    /** The newest sender profile name loaded for [userId], or null when none is known. */
    fun senderName(userId: String): String? = senderNames[userId]

    /** Live sender profiles supplement the directory, including for users who left. */
    open fun resolveUser(userId: String): String =
        senderName(userId) ?: participantNames[userId] ?: userId

    fun submit(values: List<Message>) {
        val oldList = messages
        val newList =
            values.filter { message ->
                val allowed = message.metadata["visible_to"] as? JsonArray
                allowed == null ||
                    allowed.any { it !is JsonPrimitive || !it.isString } ||
                    allowed.any { (it as? JsonPrimitive)?.content == userId }
            }
        val nextNames = buildMap {
            for (message in newList) {
                val name = message.sender.profileName(message.senderId) ?: continue
                put(message.senderId, name)
            }
        }
        val oldGrouping = rowGrouping
        val newParents = indexParents(newList)
        val newGrouping = computeGrouping(newList, newParents, userId)
        val diff =
            DiffUtil.calculateDiff(
                object : DiffUtil.Callback() {
                    override fun getOldListSize() = oldList.size

                    override fun getNewListSize() = newList.size

                    override fun areItemsTheSame(oldPos: Int, newPos: Int): Boolean {
                        val a = oldList[oldPos]
                        val b = newList[newPos]
                        if (a.id > 0 && a.id == b.id) return true
                        return a.clientMsgId.isNotEmpty() &&
                            a.senderId == b.senderId &&
                            a.clientMsgId == b.clientMsgId
                    }

                    override fun areContentsTheSame(oldPos: Int, newPos: Int): Boolean {
                        return oldList[oldPos] == newList[newPos] &&
                            oldGrouping[oldPos] == newGrouping[newPos]
                    }
                }
            )
        messages = newList
        parentById = newParents
        rowGrouping = newGrouping
        val namesChanged = senderNames != nextNames
        senderNames = nextNames
        diff.dispatchUpdatesTo(this)
        if (namesChanged && oldList.isNotEmpty() && newList.isNotEmpty())
            notifyItemRangeChanged(0, newList.size)
    }

    /**
     * The text shown for [message]'s content: an Agent's as Markdown, a person's as they typed it.
     */
    open fun renderContent(
        context: Context,
        message: Message,
        senderIsAgent: Boolean,
    ): CharSequence =
        if (senderIsAgent && message.type != "system")
            AgentMarkdown.render(context, message.content) { onOpenLink(it) }
        else message.content

    override fun getItemCount() = messages.size

    override fun getItemViewType(position: Int) =
        listOf("text", "file", "file.image", "file.video", "system", "custom")
            .indexOf(messages[position].resolvedType)
            .let { if (it < 0) 6 else it }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): MessageViewHolder {
        val stack =
            LinearLayout(parent.context).apply {
                orientation = LinearLayout.VERTICAL
                minimumHeight = context.minTouchTargetPx()
                setPadding(context.dp(20), context.dp(6), context.dp(20), context.dp(6))
                layoutParams = RecyclerView.LayoutParams(-1, -2)
            }
        return when (viewType) {
            0 -> TextMessageViewHolder(stack)
            1 -> FileMessageViewHolder(stack)
            2 -> ImageMessageViewHolder(stack)
            3 -> VideoMessageViewHolder(stack)
            4 -> SystemMessageViewHolder(stack)
            5 -> CustomCardViewHolder(stack)
            else -> UnknownMessageViewHolder(stack)
        }
    }

    override fun onBindViewHolder(holder: MessageViewHolder, position: Int) {
        val stack = holder.stack
        stack.removeAllViews()
        val context = stack.context
        val m = messages[position]
        holder.message = m
        holder.linkActions.forEach { ViewCompat.removeAccessibilityAction(stack, it) }
        holder.linkActions.clear()
        val grouping =
            rowGrouping.getOrNull(position)
                ?: computeGrouping(messages, parentById, userId)[position]
        val own = grouping.own
        stack.setBackgroundColor(context.kithwireColor(R.attr.kithwire_background))
        val system = grouping.system
        stack.gravity =
            Gravity.BOTTOM or
                if (system) Gravity.CENTER_HORIZONTAL else if (own) Gravity.END else Gravity.START
        val groupEnd = !grouping.groupWithNext
        val edgePad = context.dimenPx(R.dimen.kithwire_space_lg)
        val groupIn = context.dimenPx(R.dimen.kithwire_space_group_in)
        val groupBetween = context.dimenPx(R.dimen.kithwire_space_group_between)
        // Relative padding keeps the incoming avatar gutter on the start side in RTL.
        stack.setPaddingRelative(
            if (own || system) edgePad else context.dp(56),
            if (grouping.groupWithPrev) groupIn else groupBetween,
            edgePad,
            context.dp(2),
        )
        val containerWidth =
            recyclerWidthPx.takeIf { it > 0 }
                ?: (stack.parent as? View)?.width?.takeIf { it > 0 }
                ?: attachedRecyclerView?.width?.takeIf { it > 0 }
                ?: context.resources.displayMetrics.widthPixels
        lastBoundContainerWidth = containerWidth
        // 78% of the container, but never wider than the space left by the row gutters.
        val contentWidth =
            minOf(
                    (containerWidth * 0.78f).toInt(),
                    containerWidth - stack.paddingLeft - stack.paddingRight,
                )
                .coerceAtLeast(context.dp(120))
        fun label(text: CharSequence, small: Boolean = false): TextView =
            TextView(context).apply {
                this.text = text
                textSize = if (small) 12f else 16f
                setTextColor(
                    context.kithwireColor(
                        if (small) R.attr.kithwire_textMuted else R.attr.kithwire_text
                    )
                )
                includeFontPadding = false
                maxWidth = contentWidth
                // The row container announces the complete message consistently in both
                // TalkBack swipe directions; redundant inner labels stay silent.
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
                setPadding(
                    0,
                    context.dimenPx(R.dimen.kithwire_space_xs),
                    0,
                    context.dimenPx(R.dimen.kithwire_space_xs),
                )
                stack.addView(this, LinearLayout.LayoutParams(-2, -2))
            }
        val dateHeaderText = grouping.dateHeaderText
        if (grouping.showDateHeader && dateHeaderText != null)
            label(dateHeaderText, true).apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(-1, -2)
                setPadding(0, edgePad, 0, edgePad)
            }
        val senderIsAgent = m.senderId in agentIds
        val agentExtras = AgentExtras.of(m, senderIsAgent)
        val senderLabel = resolveUser(m.senderId)
        if (grouping.showSender)
            label(
                    senderLabel +
                        if (senderIsAgent) " · ${context.getString(R.string.kithwire_agent)}"
                        else "",
                    true,
                )
                .apply {
                    setTypeface(typeface, android.graphics.Typeface.BOLD)
                    setTextColor(context.kithwireColor(R.attr.kithwire_textMuted))
                }
        var replyA11ySummary: String? = null
        if (!system && m.parentId != null) {
            val parent = m.parentId?.let { parentById[it] }
            val replyText =
                if (parent != null) {
                    val who = resolveUser(parent.senderId)
                    val snippet =
                        if (parent.isDeleted) context.getString(R.string.kithwire_deleted)
                        else
                            parent.content.trim().ifEmpty {
                                context.getString(R.string.kithwire_attachment)
                            }
                    replyA11ySummary =
                        "${context.getString(R.string.kithwire_reply)}: $who, $snippet"
                    "↩ ${context.getString(R.string.kithwire_reply)}: $who — $snippet"
                } else {
                    replyA11ySummary = context.getString(R.string.kithwire_reply)
                    "↩ ${context.getString(R.string.kithwire_reply)}"
                }
            label(replyText, true)
        }
        fun rich(view: View) {
            stack.addView(
                view,
                LinearLayout.LayoutParams(contentWidth, -2).apply {
                    topMargin = context.dp(6)
                    bottomMargin = context.dimenPx(R.dimen.kithwire_space_xs)
                },
            )
        }
        // The Agent renderers are reached through the sender's participant record only.
        val renderer =
            if (m.type == "custom" && m.customType !in AgentExtras.RENDERER_KEYS)
                cards[m.customType]
            else null
        var bodyA11ySummary: String? = null
        if (!m.isDeleted && m.type == "custom") {
            val meta = m.metadata
            val link = m.customType in listOf("link", "link_preview")
            val actionable = m.customType in listOf("action", "action_card")
            val cardTitle =
                meta.str("title").ifEmpty {
                    context.getString(
                        if (link) R.string.kithwire_link
                        else if (actionable) R.string.kithwire_actionRequired
                        else R.string.kithwire_card
                    )
                }
            val cardBody = meta.str(if (link) "description" else "body").ifEmpty { m.content }
            val cardStatus =
                if (actionable) {
                    val actions = meta.array("actions")
                    val last = meta.array("_actions").lastOrNull()
                    when {
                        last != null -> {
                            val chosen =
                                actions
                                    .firstOrNull { it.str("id") == last.str("action") }
                                    ?.str("label") ?: last.str("action")
                            "${context.getString(R.string.kithwire_answered)}: $chosen, ${resolveUser(last.str("user_id"))}"
                        }
                        m.id in pendingActions -> context.getString(R.string.kithwire_pending)
                        actionErrors[m.id] != null ->
                            context.sanitizeErrorMessage(actionErrors[m.id].orEmpty())
                        else -> null
                    }
                } else null
            bodyA11ySummary =
                listOfNotNull(cardTitle, cardBody.ifEmpty { null }, cardStatus).joinToString(", ")
            rich(
                renderer?.render(context, m) { action, data -> onAction(m, action, data) }
                    ?: BuiltInCardView(
                        context,
                        m,
                        m.id in pendingActions,
                        actionErrors[m.id],
                        { action, data -> onAction(m, action, data) },
                        onOpenLink,
                        this::resolveUser,
                        hideRedundantLabels = actionable,
                    )
            )
        } else if (
            m.content.isNotEmpty() ||
                agentExtras?.streaming == true ||
                m.isDeleted ||
                m.resolvedType == "unknown"
        ) {
            if (m.attachments.none { it.fileName == m.content }) {
                val padH = context.dimenPx(R.dimen.kithwire_space_md)
                val bodyText =
                    when {
                        m.isDeleted -> context.getString(R.string.kithwire_deleted)
                        m.content.isNotEmpty() -> renderContent(context, m, senderIsAgent)
                        agentExtras?.streaming == true ->
                            context.getString(R.string.kithwire_working)
                        else -> context.getString(R.string.kithwire_unknownMessage)
                    }
                bodyA11ySummary = bodyText.toString()
                label(bodyText, system).apply {
                    val links =
                        (bodyText as? Spanned)
                            ?.getSpans(0, bodyText.length, ClickableSpan::class.java)
                            .orEmpty()
                    if (links.isNotEmpty()) {
                        movementMethod = AgentMarkdown.LinkTaps
                        // The body takes the touches now; a long press still opens the row's menu.
                        setOnLongClickListener { stack.performLongClick() }
                    }
                    // The row speaks for its labels, so it offers their links as well.
                    links.forEach { link ->
                        val spanned = bodyText as Spanned
                        val name =
                            spanned.substring(spanned.getSpanStart(link), spanned.getSpanEnd(link))
                        holder.linkActions +=
                            ViewCompat.addAccessibilityAction(
                                stack,
                                "${context.getString(R.string.kithwire_openLink)}: $name",
                            ) { view, _ ->
                                link.onClick(view)
                                true
                            }
                    }
                    background = if (system) null else context.messageBubble(own)
                    setPadding(padH, context.dp(10), padH, context.dp(10))
                    setLineSpacing(context.dp(2).toFloat(), 1f)
                    setTextColor(
                        context.kithwireColor(
                            if (system) R.attr.kithwire_textMuted
                            else if (own) R.attr.kithwire_bubbleOutgoingText
                            else R.attr.kithwire_text
                        )
                    )
                    if (system) gravity = Gravity.CENTER
                }
            }
        }
        if (!m.isDeleted)
            m.attachments.forEach { attachment ->
                var first = true
                rich(
                    AttachmentView(
                        context,
                        attachment,
                        {
                            val initial = first
                            first = false
                            if (initial && attachment.url != null) requireNotNull(attachment.url)
                            else attachmentSource(m, attachment)
                        },
                    ) {
                        onAttachment(m, attachment)
                    }
                )
            }
        val reasoning = agentExtras?.reasoning
        if (!m.isDeleted && reasoning != null) {
            val custom = cards["agent.reasoning"]
            if (custom != null)
                stack.addView(custom.render(context, m) { a, d -> onAction(m, a, d) })
            else rich(ReasoningView(context, reasoning))
        }
        // An Agent may repeat an item id; each id is shown once, as first listed.
        val activityItems = agentExtras?.activity.orEmpty().distinctBy { it.str("id") }
        if (!m.isDeleted && activityItems.isNotEmpty()) {
            val custom = cards["agent.activity"]
            if (custom != null)
                stack.addView(custom.render(context, m) { a, d -> onAction(m, a, d) })
            else {
                val activity = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
                activityItems.forEach {
                    val status = it.str("status")
                    val symbol =
                        when (status) {
                            "done" -> "✓"
                            "error" -> "!"
                            "running" -> "◉"
                            else -> "○"
                        }
                    activity.addSpaced(
                        context.richLabel("$symbol ${it.str("label")}", true).apply {
                            setTextColor(
                                context.kithwireColor(
                                    when (status) {
                                        "done" -> R.attr.kithwire_success
                                        "error" -> R.attr.kithwire_error
                                        "running" -> R.attr.kithwire_primary
                                        else -> R.attr.kithwire_textMuted
                                    }
                                )
                            )
                            contentDescription = "${it.str("label")}, $status"
                        }
                    )
                }
                if (activityItems.all { it.str("status") == "done" }) {
                    val disclosure =
                        LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
                    val count = activityItems.size
                    // Stream placeholders and their final Message share the client_msg_id.
                    val key = m.clientMsgId.ifEmpty { m.id.toString() }
                    val toggle =
                        context.richButton(
                            context.resources.getQuantityString(
                                R.plurals.kithwire_activity_complete,
                                count,
                                count,
                            )
                        ) {}
                    toggle.background = context.kithwireControl(Color.TRANSPARENT, stroke = null)
                    toggle.gravity = Gravity.START or Gravity.CENTER_VERTICAL
                    fun showExpanded(expanded: Boolean) {
                        activity.visibility = if (expanded) View.VISIBLE else View.GONE
                        toggle.setDisclosure(expanded)
                    }
                    toggle.setOnClickListener {
                        if (!expandedActivity.remove(key)) expandedActivity.add(key)
                        showExpanded(key in expandedActivity)
                    }
                    showExpanded(key in expandedActivity)
                    disclosure.addView(toggle)
                    disclosure.addView(activity)
                    rich(disclosure)
                } else rich(activity)
            }
        }
        // Receipt text and glyph: status never relies on colour alone.
        val delivery =
            if (!own || system) null
            else
                when {
                    m.sendingStatus == SendingStatus.failed ->
                        R.string.kithwire_failed to R.drawable.kithwire_error
                    m.sendingStatus == SendingStatus.pending ->
                        R.string.kithwire_pending to R.drawable.kithwire_pending
                    m.id > 0 && receipts.any { it.key != userId && it.value >= m.id } ->
                        R.string.kithwire_read to R.drawable.kithwire_checks
                    else -> R.string.kithwire_sent to R.drawable.kithwire_check
                }
        val edited = m.type == "text" && m.updatedAt.isNotEmpty() && m.updatedAt != m.createdAt
        val timeText = messageTime(m.createdAt)
        val deliveryText = delivery?.let { context.getString(it.first) }.orEmpty()
        if (grouping.showTimestamp)
            label(
                    listOf(
                            timeText,
                            if (edited) context.getString(R.string.kithwire_edited) else "",
                            deliveryText,
                        )
                        .filter { it.isNotEmpty() }
                        .joinToString(" · "),
                    true,
                )
                .apply {
                    tag = FOOTER_TAG
                    val color =
                        if (m.sendingStatus == SendingStatus.failed) R.attr.kithwire_error
                        else R.attr.kithwire_textMuted
                    setTextColor(context.kithwireColor(color))
                    if (delivery != null) {
                        setCompoundDrawablesRelative(
                            null,
                            null,
                            context.kithwireIcon(delivery.second, color, 14),
                            null,
                        )
                        compoundDrawablePadding = context.dimenPx(R.dimen.kithwire_space_xs)
                    }
                }
        if (grouping.showEditedInline) label(context.getString(R.string.kithwire_edited), true)
        if (grouping.suggestedReplies.isNotEmpty())
            stack.addView(
                SuggestedRepliesView(context, grouping.suggestedReplies) { onSuggestedReply(it) },
                LinearLayout.LayoutParams(-1, -2).apply {
                    topMargin = context.dimenPx(R.dimen.kithwire_space_sm)
                },
            )
        stack.overlay.clear()
        holder.showsAvatar = grouping.showAvatar
        if (holder.showsAvatar) {
            val initials = kithwireInitials(senderLabel)
            // Initials follow the font scale (sp); the circle grows with them from 32dp but
            // stays inside the 56dp start gutter.
            val initialsSize =
                TypedValue.applyDimension(
                    TypedValue.COMPLEX_UNIT_SP,
                    12f,
                    context.resources.displayMetrics,
                )
            val radius =
                maxOf(context.dp(16).toFloat(), initialsSize).coerceAtMost(context.dp(26).toFloat())
            val avatar =
                object : Drawable() {
                    val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG)

                    override fun draw(canvas: android.graphics.Canvas) {
                        val rtl = stack.layoutDirection == View.LAYOUT_DIRECTION_RTL
                        val x =
                            (if (rtl) stack.width - context.dp(28) else context.dp(28)).toFloat()
                        // Align the circle's bottom with the last bubble, above the footer.
                        var bottom = stack.height - stack.paddingBottom
                        for (index in stack.childCount - 1 downTo 0) {
                            val child = stack.getChildAt(index)
                            if (
                                child.visibility != View.GONE &&
                                    child.tag != FOOTER_TAG &&
                                    child !is SuggestedRepliesView
                            ) {
                                bottom = child.bottom
                                break
                            }
                        }
                        val y = (bottom - radius).coerceAtLeast(radius)
                        paint.color =
                            context.kithwireColor(
                                if (senderIsAgent) R.attr.kithwire_text
                                else R.attr.kithwire_bubbleIncoming
                            )
                        canvas.drawCircle(x, y, radius, paint)
                        paint.color =
                            context.kithwireColor(
                                if (senderIsAgent) R.attr.kithwire_surface
                                else R.attr.kithwire_primary
                            )
                        paint.textSize = initialsSize
                        paint.textAlign = android.graphics.Paint.Align.CENTER
                        canvas.drawText(
                            initials,
                            x,
                            y - (paint.ascent() + paint.descent()) / 2,
                            paint,
                        )
                    }

                    override fun setAlpha(alpha: Int) {
                        paint.alpha = alpha
                    }

                    override fun setColorFilter(filter: android.graphics.ColorFilter?) {
                        paint.colorFilter = filter
                    }

                    override fun getOpacity() = android.graphics.PixelFormat.TRANSLUCENT
                }
            stack.overlay.add(avatar)
        }
        stack.tag = "kithwire.message.${m.clientMsgId}"
        val attachmentSummary =
            if (!m.isDeleted && m.attachments.isNotEmpty()) {
                m.attachments.joinToString(", ") {
                    it.fileName.ifEmpty { context.getString(R.string.kithwire_attachment) }
                }
            } else null
        val senderA11y =
            if (system) null
            else if (senderIsAgent) "$senderLabel, ${context.getString(R.string.kithwire_agent)}"
            else senderLabel.ifEmpty { null }
        stack.contentDescription =
            listOfNotNull(
                    dateHeaderText,
                    senderA11y,
                    replyA11ySummary,
                    bodyA11ySummary,
                    attachmentSummary?.takeIf { it != bodyA11ySummary },
                    if (!system && edited) context.getString(R.string.kithwire_edited) else null,
                    if (!system) timeText.ifEmpty { null } else null,
                    deliveryText.ifEmpty { null },
                )
                .joinToString(", ")
                .ifEmpty { null }
        stack.isFocusable = true
        stack.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
        stack.setOnClickListener { onClick(m) }
        stack.setOnLongClickListener {
            onLongClick(it, m)
            true
        }
    }
}
