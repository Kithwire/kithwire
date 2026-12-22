package io.github.kithwire.uikit

import android.content.Context
import android.view.ContextThemeWrapper
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.descendants
import io.github.kithwire.chat.*
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class UITest {
    @Test
    fun holdingSendKeepsItsOpaqueFillAndContrastingIcon() {
        for (theme in listOf(R.style.Theme_Kithwire_Light, R.style.Theme_Kithwire_Dark)) {
            val context = ContextThemeWrapper(RuntimeEnvironment.getApplication(), theme)
            val send = io.github.kithwire.uikit.modules.MessageInputComponent(context).send
            send.isEnabled = true
            val idle = send.background.current
            send.isPressed = true
            val held = send.background.current as android.graphics.drawable.GradientDrawable
            assertNotSame(idle, held)
            val fill = requireNotNull(held.color).defaultColor
            assertEquals(context.kithwireColor(R.attr.kithwire_bubbleOutgoing), fill)
            assertTrue(
                androidx.core.graphics.ColorUtils.calculateContrast(send.currentTextColor, fill) >=
                    3
            )
            send.isPressed = false
            assertSame(idle, send.background.current)
        }
    }

    @Test
    fun resolvingAThumbnailKeepsTheSameHistoryRowHeight() {
        val context =
            ContextThemeWrapper(RuntimeEnvironment.getApplication(), R.style.Theme_Kithwire_Light)
        val image = RemoteImageView(context) { error("No network for layout measurements") }
        image.retry.visibility = View.GONE
        fun height(): Int {
            image.measure(
                View.MeasureSpec.makeMeasureSpec(context.dp(240), View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED),
            )
            return image.measuredHeight
        }
        val loading = height()
        image.descendants.filterIsInstance<ProgressBar>().single().visibility = View.GONE
        image.status.setText(R.string.kithwire_previewUnavailable)
        image.retry.visibility = View.VISIBLE
        assertEquals(loading, height())
        image.retry.visibility = View.GONE
        image.status.visibility = View.GONE
        assertEquals(loading, height())
        assertEquals(context.dp(160), loading)
    }

    @Test
    fun bothSendersUseTheHostBubbleRadiusAndTheirOwnFill() {
        val context =
            ContextThemeWrapper(RuntimeEnvironment.getApplication(), R.style.Theme_Kithwire_Light)
        val radius = context.dimenPx(R.dimen.kithwire_radius_bubble).toFloat()
        for (own in listOf(true, false)) {
            val bubble = context.messageBubble(own)
            val fill = if (own) R.attr.kithwire_bubbleOutgoing else R.attr.kithwire_bubbleIncoming
            assertEquals(radius, bubble.cornerRadius, 0f)
            assertEquals(context.kithwireColor(fill), bubble.color?.defaultColor)
        }
    }

    @Test
    fun everyMessageTypeAndFallback() {
        val context =
            ContextThemeWrapper(RuntimeEnvironment.getApplication(), R.style.Theme_Kithwire_Light)
        val adapter = MessageListAdapter("bob", CardRegistry())
        val parent = LinearLayout(context)
        for ((index, type) in
            listOf("text", "file", "file.image", "file.video", "system", "custom").withIndex()) {
            val m =
                Message(
                    channelId = "channel",
                    senderId = "alice",
                    type = if (type.startsWith("file")) "file" else type,
                    content = "Fallback",
                    attachments =
                        if (type.contains('.'))
                            listOf(
                                Attachment(
                                    storageKey = "k",
                                    fileName = "example",
                                    mimeType =
                                        if (type == "file.image") "image/png" else "video/mp4",
                                    fileSize = 1,
                                )
                            )
                        else emptyList(),
                )
            adapter.submit(listOf(m))
            assertEquals(index, adapter.getItemViewType(0))
            val holder = adapter.onCreateViewHolder(parent, index)
            adapter.onBindViewHolder(holder, 0)
            fun hasText(view: android.view.View): Boolean =
                (view is TextView && view.text.toString() == "Fallback") ||
                    (view is android.view.ViewGroup &&
                        (0 until view.childCount).any { hasText(view.getChildAt(it)) })
            assertTrue(hasText(holder.stack))
        }
    }

    @Test
    @org.robolectric.annotation.GraphicsMode(org.robolectric.annotation.GraphicsMode.Mode.NATIVE)
    fun bubblesWrapAndAlignWithoutFillingTheConversation() {
        val context =
            ContextThemeWrapper(RuntimeEnvironment.getApplication(), R.style.Theme_Kithwire_Light)
        val parent = LinearLayout(context)
        val width = context.resources.displayMetrics.widthPixels
        for (sender in listOf("alice", "bob")) {
            val adapter = MessageListAdapter("bob", CardRegistry())
            val content = "A longer message that wraps naturally. ".repeat(5)
            adapter.submit(listOf(Message(channelId = "c", senderId = sender, content = content)))
            val holder = adapter.onCreateViewHolder(parent, 0)
            adapter.onBindViewHolder(holder, 0)
            holder.stack.measure(
                android.view.View.MeasureSpec.makeMeasureSpec(
                    width,
                    android.view.View.MeasureSpec.EXACTLY,
                ),
                android.view.View.MeasureSpec.makeMeasureSpec(
                    0,
                    android.view.View.MeasureSpec.UNSPECIFIED,
                ),
            )
            holder.stack.layout(0, 0, width, holder.stack.measuredHeight)
            val bubble =
                (0 until holder.stack.childCount)
                    .map { holder.stack.getChildAt(it) }
                    .filterIsInstance<TextView>()
                    .first { it.text == content }
            assertTrue(bubble.width <= (width * 0.78f).toInt())
            assertTrue(bubble.lineCount > 1)
            if (sender == "bob") assertEquals(width - holder.stack.paddingRight, bubble.right)
            else assertEquals(holder.stack.paddingLeft, bubble.left)
        }
    }

    @Test
    fun cardStatesAttachmentActionsAndVisibility() {
        val context =
            ContextThemeWrapper(RuntimeEnvironment.getApplication(), R.style.Theme_Kithwire_Dark)
        val message =
            Message(
                id = 42,
                channelId = "c",
                senderId = "alice",
                type = "custom",
                customType = "action_card",
                metadata =
                    obj(
                        "title" to "Review",
                        "actions" to listOf(obj("id" to "approve", "label" to "Approve")),
                    ),
            )
        var action = ""
        val card =
            BuiltInCardView(context, message, onAction = { id, _ -> action = id }, onOpen = {})
        assertEquals(
            context.kithwireColor(R.attr.kithwire_actionText),
            card.actionButtons.single().currentTextColor,
        )
        assertEquals(0f, card.elevation, 0f)
        card.actionButtons.single().performClick()
        assertEquals("approve", action)
        assertFalse(
            BuiltInCardView(context, message, pending = true, onAction = { _, _ -> }, onOpen = {})
                .actionButtons
                .single()
                .isEnabled
        )
        val answered =
            message.copy(
                metadata =
                    obj(
                        "actions" to listOf(obj("id" to "approve")),
                        "_actions" to listOf(obj("action" to "approve")),
                    )
            )
        assertTrue(
            BuiltInCardView(context, answered, onAction = { _, _ -> }, onOpen = {})
                .actionButtons
                .isEmpty()
        )
        val adapter = MessageListAdapter("bob", CardRegistry())
        val file =
            Message(
                channelId = "c",
                senderId = "alice",
                type = "file",
                content = "Documents",
                attachments =
                    listOf("first.pdf", "second.pdf").map {
                        Attachment(
                            storageKey = it,
                            fileName = it,
                            mimeType = "application/pdf",
                            fileSize = 2048,
                        )
                    },
            )
        adapter.submit(listOf(file, message.copy(metadata = obj("visible_to" to listOf("alice")))))
        assertEquals(1, adapter.itemCount)
        var opened = ""
        adapter.onAttachment = { _, attachment -> opened = attachment.fileName }
        val holder = adapter.onCreateViewHolder(LinearLayout(context), 1)
        adapter.onBindViewHolder(holder, 0)
        val tiles =
            (0 until holder.stack.childCount)
                .map { holder.stack.getChildAt(it) }
                .filterIsInstance<AttachmentView>()
        assertEquals(2, tiles.size)
        tiles[1].openButton.performClick()
        assertEquals("second.pdf", opened)
        assertEquals("", obj("title" to listOf(1)).str("title"))
    }

    @Test
    fun streamExtrasAndThemeAttributes() {
        val context =
            ContextThemeWrapper(RuntimeEnvironment.getApplication(), R.style.Theme_Kithwire_Dark)
        assertNotEquals(0, context.kithwireColor(R.attr.kithwire_background))
        assertNotEquals(
            context.kithwireColor(R.attr.kithwire_background),
            context.kithwireColor(R.attr.kithwire_text),
        )
        val m =
            Message(
                channelId = "c",
                senderId = "agent",
                content = "working",
                metadata =
                    obj(
                        "agent" to true,
                        "stream" to
                            obj(
                                "reasoning" to "thinking",
                                "activity" to
                                    listOf(
                                        obj("id" to "a", "label" to "Search", "status" to "done")
                                    ),
                            ),
                    ),
            )
        val adapter = MessageListAdapter("bob", CardRegistry()).apply { agentIds = setOf("agent") }
        adapter.submit(listOf(m))
        val holder = adapter.onCreateViewHolder(LinearLayout(context), 0)
        adapter.onBindViewHolder(holder, 0)
        fun labels(view: android.view.View): List<TextView> =
            when (view) {
                is TextView -> listOf(view)
                is android.view.ViewGroup ->
                    (0 until view.childCount).flatMap { labels(view.getChildAt(it)) }
                else -> emptyList()
            }
        assertTrue(
            labels(holder.stack).any {
                it.text.toString() == "✓ Search" && it.contentDescription == "Search, done"
            }
        )
    }

    private fun lightContext(): Context =
        ContextThemeWrapper(RuntimeEnvironment.getApplication(), R.style.Theme_Kithwire_Light)

    private fun bind(adapter: MessageListAdapter, position: Int, context: Context) =
        adapter.onCreateViewHolder(LinearLayout(context), adapter.getItemViewType(position)).also {
            adapter.onBindViewHolder(it, position)
        }

    private fun texts(view: View): List<TextView> =
        when (view) {
            is TextView -> listOf(view)
            is ViewGroup -> (0 until view.childCount).flatMap { texts(view.getChildAt(it)) }
            else -> emptyList()
        }

    @Test
    fun groupedRowsShowDetailsOnlyWhereNeeded() {
        val context = lightContext()
        val profile = obj("nickname" to "Alice Liddell")
        // A minute apart, clear of any quarter-hour local midnight, so they always group.
        val first =
            Message(
                id = 1,
                channelId = "c",
                senderId = "alice",
                content = "First",
                createdAt = "2026-01-05T12:00:30Z",
                updatedAt = "2026-01-05T12:00:50Z",
                sender = profile,
            )
        val second =
            Message(
                id = 2,
                channelId = "c",
                senderId = "alice",
                content = "Second",
                createdAt = "2026-01-05T12:01:30Z",
                sender = profile,
            )
        val adapter = MessageListAdapter("bob", CardRegistry())
        adapter.submit(listOf(first, second))
        val top = bind(adapter, 0, context)
        val bottom = bind(adapter, 1, context)
        fun footer(holder: MessageViewHolder) =
            texts(holder.stack).singleOrNull { it.tag == FOOTER_TAG }
        fun has(holder: MessageViewHolder, text: String) =
            texts(holder.stack).any { it.text.toString() == text }
        assertNull(footer(top))
        assertEquals(messageTime(second.createdAt), requireNotNull(footer(bottom)).text.toString())
        assertTrue(has(top, "Edited"))
        assertFalse(has(bottom, "Edited"))
        assertTrue(has(top, "Alice Liddell"))
        assertFalse(has(bottom, "Alice Liddell"))
        val day =
            requireNotNull(localDay(first.createdAt))
                .format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
        assertTrue(has(top, day))
        assertFalse(has(bottom, day))
        assertFalse(top.showsAvatar)
        assertTrue(bottom.showsAvatar)
    }

    @Test
    fun answeredCardUsesResolvedDisplayName() {
        val context = lightContext()
        val greeting =
            Message(
                id = 1,
                channelId = "c",
                senderId = "alice",
                content = "Hi",
                sender = obj("nickname" to "Alice Liddell"),
            )
        val card =
            Message(
                id = 2,
                channelId = "c",
                senderId = "agent",
                type = "custom",
                customType = "action_card",
                metadata =
                    obj(
                        "actions" to listOf(obj("id" to "approve", "label" to "Approve")),
                        "_actions" to listOf(obj("action" to "approve", "user_id" to "alice")),
                    ),
            )
        val adapter = MessageListAdapter("bob", CardRegistry())
        adapter.submit(listOf(greeting, card))
        val holder = bind(adapter, 1, context)
        assertTrue(
            texts(holder.stack).any { it.text.toString() == "Answered: Approve · Alice Liddell" }
        )
        assertEquals("Alice Liddell", adapter.resolveUser("alice"))
        assertEquals("carol", adapter.resolveUser("carol"))
    }

    @Test
    fun participantsNameHistoryRowsQuotedRepliesAndAnswersWithoutSenderProfiles() {
        val context = lightContext()
        val adapter = MessageListAdapter("alice", CardRegistry())
        val request =
            Message(
                id = 1,
                channelId = "c",
                senderId = "bob",
                type = "custom",
                customType = "action_card",
                content = "Refund request",
                metadata =
                    obj(
                        "actions" to listOf(obj("id" to "accept", "label" to "Accept")),
                        "_actions" to listOf(obj("action" to "accept", "user_id" to "alice")),
                    ),
            )
        val reply =
            Message(id = 2, channelId = "c", senderId = "alice", parentId = 1, content = "Approved")
        adapter.submit(listOf(request, reply))
        fun labels(index: Int) =
            texts(bind(adapter, index, context).stack).map { it.text.toString() }
        assertTrue("bob" in labels(0))

        // Participants may load after the history rows are already on screen.
        adapter.updateParticipants(
            listOf(
                Participant("bob", "member", nickname = " Bob "),
                Participant("alice", "member", nickname = "Alice"),
            )
        )
        assertTrue("Bob" in labels(0))
        assertTrue("Answered: Accept · Alice" in labels(0))
        assertTrue(labels(1).any { "Bob — Refund request" in it })

        adapter.updateParticipants(listOf(Participant("bob", "member", nickname = "Robert")))
        assertTrue("Robert" in labels(0))
        assertTrue("Answered: Accept · alice" in labels(0))
    }

    @Test
    fun missingOrPlaceholderNamesAllowFallbackAndCustomResolution() {
        val adapter = MessageListAdapter("alice", CardRegistry())
        adapter.updateParticipants(
            listOf(
                Participant("b", "member", obj("name" to "Bob"), nickname = "b"),
                Participant("c", "member", nickname = "  "),
            )
        )
        val row = Message(id = 1, channelId = "c", senderId = "b", sender = obj("nickname" to "b"))
        adapter.submit(listOf(row))
        assertEquals("Bob", adapter.resolveUser("b"))
        assertEquals("c", adapter.resolveUser("c"))
        val live = row.copy(sender = obj("nickname" to "Bobby"))
        adapter.submit(listOf(live))
        assertEquals("Bobby", adapter.resolveUser("b"))

        val custom =
            object : MessageListAdapter("alice", CardRegistry()) {
                override fun resolveUser(userId: String) = "Host label"
            }
        custom.submit(listOf(live))
        assertTrue(texts(bind(custom, 0, lightContext()).stack).any { it.text == "Host label" })
    }

    @Test
    fun completedActivityCollapsesAndKeepsExpansionAcrossRebinds() {
        val context = lightContext()
        val message =
            Message(
                channelId = "c",
                senderId = "agent",
                clientMsgId = "stream-1",
                content = "Done",
                metadata =
                    obj(
                        "activity" to
                            listOf(
                                obj("id" to "a", "label" to "Search", "status" to "done"),
                                obj("id" to "b", "label" to "Read", "status" to "done"),
                            )
                    ),
            )
        val adapter = MessageListAdapter("bob", CardRegistry()).apply { agentIds = setOf("agent") }
        adapter.submit(listOf(message))
        fun toggle(holder: MessageViewHolder) =
            texts(holder.stack).first { it.text.toString() == "2 steps completed" }
        fun rows(toggle: TextView) = (toggle.parent as ViewGroup).getChildAt(1)
        val collapsed = toggle(bind(adapter, 0, context))
        assertEquals(View.GONE, rows(collapsed).visibility)
        assertEquals("Collapsed", ViewCompat.getStateDescription(collapsed)?.toString())
        collapsed.performClick()
        assertEquals(View.VISIBLE, rows(collapsed).visibility)
        assertEquals("Expanded", ViewCompat.getStateDescription(collapsed)?.toString())
        adapter.notifyDataSetChanged()
        val rebound = toggle(bind(adapter, 0, context))
        assertEquals(View.VISIBLE, rows(rebound).visibility)
        assertEquals("Expanded", ViewCompat.getStateDescription(rebound)?.toString())
    }

    @Test
    fun documentRowIsOneTapTarget() {
        var opened = 0
        val row =
            AttachmentView(
                lightContext(),
                Attachment(
                    storageKey = "k",
                    fileName = "report.pdf",
                    mimeType = "application/pdf",
                    fileSize = 2048,
                ),
                { "" },
            ) {
                opened++
            }
        assertTrue(row.contentDescription.toString().startsWith("Open file: report.pdf, PDF, "))
        assertEquals(View.IMPORTANT_FOR_ACCESSIBILITY_NO, row.openButton.importantForAccessibility)
        row.performClick()
        assertEquals(1, opened)
    }

    /** Every view under [view], [view] included. */
    private fun descendants(view: View): List<View> =
        listOf(view) +
            if (view is ViewGroup)
                (0 until view.childCount).flatMap { descendants(view.getChildAt(it)) }
            else emptyList()

    @Test
    fun aCustomMessageNamedLikeAnAgentRendererIsNotRenderedByIt() {
        val context = lightContext()
        val cards =
            CardRegistry().apply {
                for (key in listOf("agent.reasoning", "agent.activity")) register(key) { c, _, _ ->
                    TextView(c).apply { text = "renderer $key" }
                }
            }
        for (key in listOf("agent.reasoning", "agent.activity")) {
            val adapter = MessageListAdapter("bob", cards).apply { agentIds = setOf("agent") }
            adapter.submit(
                listOf(
                    Message(
                        id = 1,
                        channelId = "c",
                        senderId = "mallory",
                        type = "custom",
                        customType = key,
                        content = "Fallback",
                        metadata = obj("reasoning" to "forged"),
                    )
                )
            )
            val shown = descendants(bind(adapter, 0, context).stack)
            assertTrue(
                key,
                shown.filterIsInstance<TextView>().none { it.text.startsWith("renderer") },
            )
        }
    }

    @Test
    fun aMembersOwnAgentMetadataDoesNotPresentThemAsAnAgent() {
        val context = lightContext()
        val activity = listOf(obj("id" to "a", "label" to "Search", "status" to "running"))
        fun persisted(sender: String) =
            Message(
                id = 1,
                channelId = "c",
                senderId = sender,
                content = "Trust me",
                metadata = obj("agent" to true, "reasoning" to "thinking", "activity" to activity),
            )
        fun placeholder(sender: String) =
            Message(
                channelId = "c",
                senderId = sender,
                clientMsgId = "stream-$sender",
                metadata =
                    obj(
                        "agent" to true,
                        "stream" to obj("reasoning" to "thinking", "activity" to activity),
                    ),
            )
        fun shown(message: Message): List<View> {
            val adapter =
                MessageListAdapter("bob", CardRegistry()).apply { agentIds = setOf("agent") }
            adapter.submit(listOf(message))
            return descendants(bind(adapter, 0, context).stack)
        }
        fun texts(views: List<View>) = views.filterIsInstance<TextView>().map { it.text.toString() }
        for (message in listOf(persisted("mallory"), placeholder("mallory"))) {
            val views = shown(message)
            assertTrue(views.none { it is ReasoningView })
            assertTrue(texts(views).none { "Agent" in it || "Search" in it || "Working" in it })
        }
        // The same messages from the channel's Agent participant are presented as an Agent's.
        val agentMessage = shown(persisted("agent"))
        assertTrue(agentMessage.any { it is ReasoningView })
        assertTrue(texts(agentMessage).any { "Search" in it })
        assertTrue(texts(agentMessage).any { "Agent" in it })
        assertTrue(texts(shown(placeholder("agent"))).any { "Working" in it })
    }

    @Test
    fun incomingGutterFollowsLayoutDirection() {
        // Hosts opt in to RTL with android:supportsRtl; the library manifest does not declare it.
        RuntimeEnvironment.getApplication().applicationInfo.flags =
            RuntimeEnvironment.getApplication().applicationInfo.flags or
                android.content.pm.ApplicationInfo.FLAG_SUPPORTS_RTL
        val context = lightContext()
        val width = context.resources.displayMetrics.widthPixels
        val adapter = MessageListAdapter("bob", CardRegistry())
        adapter.submit(listOf(Message(channelId = "c", senderId = "alice", content = "Hola")))
        val holder = adapter.onCreateViewHolder(LinearLayout(context), 0)
        holder.stack.layoutDirection = View.LAYOUT_DIRECTION_RTL
        adapter.onBindViewHolder(holder, 0)
        holder.stack.measure(
            View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED),
        )
        holder.stack.layout(0, 0, width, holder.stack.measuredHeight)
        assertEquals(context.dp(56), holder.stack.paddingRight)
        assertEquals(context.dp(16), holder.stack.paddingLeft)
        val bubble = texts(holder.stack).first { it.text.toString() == "Hola" }
        assertEquals(width - holder.stack.paddingRight, bubble.right)
        assertTrue(holder.showsAvatar)
    }

    @Test
    fun talkBackUsesHumanReadableLabelsAndTagsHoldTestSelectors() {
        val context = lightContext()
        val input = io.github.kithwire.uikit.modules.MessageInputComponent(context)
        assertEquals("kithwire.messageInput", input.text.tag)
        assertNull(input.text.contentDescription)
        assertEquals("kithwire.send", input.send.tag)
        assertEquals(context.getString(R.string.kithwire_send), input.send.contentDescription)

        val header = io.github.kithwire.uikit.modules.HeaderComponent(context)
        assertEquals(View.IMPORTANT_FOR_ACCESSIBILITY_NO, header.avatar.importantForAccessibility)

        val reasoning = ReasoningView(context, "Thinking")
        val toggle = descendants(reasoning).first { it.tag == "kithwire.reasoning" }
        assertEquals(context.getString(R.string.kithwire_reasoning), toggle.contentDescription)

        val card =
            BuiltInCardView(
                context,
                Message(
                    id = 42,
                    channelId = "c",
                    senderId = "alice",
                    type = "custom",
                    customType = "action_card",
                    metadata =
                        obj(
                            "title" to "Review",
                            "actions" to listOf(obj("id" to "approve", "label" to "Approve")),
                        ),
                ),
                onAction = { _, _ -> },
                onOpen = {},
            )
        assertEquals("kithwire.action.approve", card.actionButtons.single().tag)
        assertNull(card.actionButtons.single().contentDescription)
    }

    @Test
    fun unstyledHostUsesGeneratedDayNightColors() {
        val host = RuntimeEnvironment.getApplication()
        val themed = ContextThemeWrapper(host, R.style.Theme_Kithwire_DayNight)
        for (role in
            listOf(
                R.attr.kithwire_text,
                R.attr.kithwire_primary,
                R.attr.kithwire_background,
                R.attr.kithwire_bubbleOutgoing,
            )) {
            assertEquals(themed.kithwireColor(role), host.kithwireColor(role))
        }
    }

    @Test
    fun kithwireColorFallsBackWithoutKithwireThemeAndResolvesWordInitialsAndReplyQuote() {
        val unstyled = RuntimeEnvironment.getApplication()
        assertNotEquals(0, unstyled.kithwireColor(R.attr.kithwire_background))
        assertNotEquals(0, unstyled.kithwireColor(R.attr.kithwire_text))
        assertEquals("BS", kithwireInitials("Bob Smith"))
        assertEquals("A", kithwireInitials("Alice"))

        val context = lightContext()
        val parent =
            Message(
                id = 10,
                channelId = "c",
                senderId = "alice",
                content = "Original note",
                sender = obj("nickname" to "Alice"),
            )
        val reply =
            Message(
                id = 11,
                channelId = "c",
                senderId = "bob",
                parentId = 10,
                content = "Sounds good",
            )
        val adapter = MessageListAdapter("bob", CardRegistry())
        adapter.submit(listOf(parent, reply))
        val holder = bind(adapter, 1, context)
        val allTexts = texts(holder.stack).map { it.text.toString() }
        assertTrue(allTexts.any { "Alice" in it && "Original note" in it })
        assertTrue(allTexts.none { "#10" in it })
    }

    @Test
    @Config(sdk = [24])
    fun channelModuleAndMessageListConstructSafelyOnApi24() {
        val context = lightContext()
        val list = io.github.kithwire.uikit.modules.MessageListComponent(context)
        val module = io.github.kithwire.uikit.modules.ChannelModule(context)
        assertNotNull(list)
        assertNotNull(module.list)
        assertNotNull(module.header)
        assertNotNull(module.input)
    }

    @Test
    fun replyQuoteDiffsWhenParentIsEditedOrDeletedAndUpdatesOnlyAffectedRows() {
        val context = lightContext()
        val parent =
            Message(
                id = 10,
                channelId = "c",
                senderId = "alice",
                content = "Original",
                sender = obj("nickname" to "Alice"),
            )
        val reply =
            Message(
                id = 11,
                channelId = "c",
                senderId = "bob",
                parentId = 10,
                content = "Reply body",
            )
        val unrelated = Message(id = 12, channelId = "c", senderId = "carol", content = "Unrelated")
        val adapter = MessageListAdapter("bob", CardRegistry())
        adapter.submit(listOf(parent, reply, unrelated))

        val changedPositions = mutableListOf<Int>()
        adapter.registerAdapterDataObserver(
            object : androidx.recyclerview.widget.RecyclerView.AdapterDataObserver() {
                override fun onItemRangeChanged(positionStart: Int, itemCount: Int) {
                    for (i in positionStart until positionStart + itemCount) {
                        changedPositions.add(i)
                    }
                }

                override fun onItemRangeChanged(positionStart: Int, itemCount: Int, payload: Any?) {
                    for (i in positionStart until positionStart + itemCount) {
                        changedPositions.add(i)
                    }
                }
            }
        )

        // Editing the parent must rebind BOTH the parent (0) and its reply (1), not unrelated (2).
        adapter.submit(listOf(parent.copy(content = "Edited parent"), reply, unrelated))
        assertTrue(0 in changedPositions)
        assertTrue(1 in changedPositions)
        assertFalse(2 in changedPositions)
        val editedReplyTexts = texts(bind(adapter, 1, context).stack).map { it.text.toString() }
        assertTrue(editedReplyTexts.any { "Edited parent" in it })

        // Deleting the parent must update the reply quote to the deleted placeholder.
        changedPositions.clear()
        adapter.submit(listOf(parent.copy(isDeleted = true, content = ""), reply, unrelated))
        assertTrue(1 in changedPositions)
        val deletedReplyTexts = texts(bind(adapter, 1, context).stack).map { it.text.toString() }
        assertTrue(deletedReplyTexts.any { context.getString(R.string.kithwire_deleted) in it })

        // Targeted receipt update only notifies Bob's own message (position 1).
        changedPositions.clear()
        adapter.updateReceipts(mapOf("alice" to 11L))
        assertEquals(listOf(1), changedPositions)
    }
}
