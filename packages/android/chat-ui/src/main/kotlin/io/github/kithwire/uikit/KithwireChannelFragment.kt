package io.github.kithwire.uikit

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.view.*
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.InputMethodManager
import android.widget.*
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.widget.doAfterTextChanged
import androidx.fragment.app.Fragment
import androidx.lifecycle.*
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import io.github.kithwire.chat.*
import io.github.kithwire.uikit.modules.*
import kotlinx.coroutines.*

open class KithwireChannelFragment : Fragment() {
    var cards = CardRegistry()
        set(value) {
            field = value
            hasCustomCards = true
        }

    private var hasCustomCards = false
    private lateinit var model: ChannelViewModel
    private lateinit var module: ChannelModule
    private lateinit var adapter: MessageListAdapter
    private var reply: Message? = null
    private var edit: Message? = null
    /**
     * A send or New messages asked for the newest message: until the list has been laid out there,
     * updates show the newest message whatever the rows still on screen say.
     */
    private var showNewest = false
    /**
     * Stays true from cold open (and after jumping to bottom or sending) until the reader scrolls
     * up away from the bottom, so late layout/inset passes (such as Compose AndroidView cold open)
     * keep the newest message in view.
     */
    private var pinnedToBottom = true
    /** Polite accessibility announcements emitted by this screen (observable in unit tests). */
    internal val announcements = mutableListOf<String>()

    /** The message a row of the list shows, as it was last laid out. */
    private fun View.message() =
        (module.list.getChildViewHolder(this) as? MessageViewHolder)?.message

    private val picker =
        registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            uri?.let(::onSelected)
        }
    private val photoPicker =
        registerForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
            uri?.let(::onSelected)
        }

    /** Reads a chosen file: its name, type and bytes. Replaceable in tests. */
    internal var readSelection: suspend (Uri) -> Triple<String, String, ByteArray> = ::readFile

    /**
     * The identity a file is being chosen as: its epoch and user. Kept in the saved state, so the
     * picker's answer still counts after the activity is recreated; an identity reset forgets it.
     */
    private var selection: Pair<Long, String>? = null
    /** A chosen file being read; an identity reset cancels it. */
    private var reading: Job? = null

    /** The person starts choosing a file, as the identity signed in now. */
    internal fun beginSelection() {
        selection = model.client.identityEpoch to model.client.currentUserId
    }

    /** The picker answered with [uri]: uploaded only as the identity that started choosing. */
    internal fun onSelected(uri: Uri) {
        val (epoch, userId) = selection ?: return
        selection = null
        if (epoch == model.client.identityEpoch && userId == model.client.currentUserId)
            upload(uri, epoch)
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val userId = state?.getString(SELECTION_USER) ?: return
        selection = state.getLong(SELECTION_EPOCH) to userId
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        selection?.let { (epoch, userId) ->
            outState.putLong(SELECTION_EPOCH, epoch)
            outState.putString(SELECTION_USER, userId)
        }
    }

    class Builder(private val channelId: String) {
        private var header = true
        private var input = true
        private var registry = CardRegistry()

        fun showHeader(value: Boolean) = apply { header = value }

        fun showInput(value: Boolean) = apply { input = value }

        fun cards(value: CardRegistry) = apply { registry = value }

        fun build() =
            KithwireChannelFragment().apply {
                arguments =
                    Bundle().apply {
                        putString("channelId", channelId)
                        putBoolean("header", header)
                        putBoolean("input", input)
                    }
                cards = registry
            }
    }

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        state: Bundle?,
    ): View {
        val context = requireContext()
        val channelId = requireArguments().getString("channelId")!!
        model =
            ViewModelProvider(
                this,
                object : ViewModelProvider.Factory {
                    override fun <T : ViewModel> create(modelClass: Class<T>): T {
                        @Suppress("UNCHECKED_CAST")
                        return KithwireViewModelProviders.channel(KithwireChat.client, channelId)
                            as T
                    }
                },
            )[ChannelViewModel::class.java]
        if (hasCustomCards || model.retainedCards == null) {
            model.retainedCards = cards
        } else {
            model.retainedCards?.let { cards = it }
        }
        module = ChannelModule(context)
        adapter = KithwireAdapterProviders.messages(KithwireChat.client.currentUserId, cards)
        module.list.adapter = adapter
        val showHeader = requireArguments().getBoolean("header", true)
        val showInput = requireArguments().getBoolean("input", true)
        val root = LinearLayout(context)
        root.orientation = LinearLayout.VERTICAL
        root.setBackgroundColor(context.kithwireColor(R.attr.kithwire_background))
        fun divider() =
            View(context).apply {
                setBackgroundColor(context.kithwireColor(R.attr.kithwire_border))
                layoutParams = LinearLayout.LayoutParams(-1, context.dp(1))
            }
        if (showHeader) {
            root.addView(module.header)
            root.addView(divider())
        }
        val notice =
            LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(context.dp(20), context.dp(10), context.dp(20), context.dp(10))
                ViewCompat.setAccessibilityLiveRegion(
                    this,
                    ViewCompat.ACCESSIBILITY_LIVE_REGION_POLITE,
                )
                visibility = View.GONE
            }
        root.addView(notice)
        fun announce(message: String) {
            if (message.isBlank()) return
            announcements.add(message)
            @Suppress("DEPRECATION") root.announceForAccessibility(message)
        }
        fun renderNotice() {
            notice.removeAllViews()
            if (model.connectionState.value == ConnectionState.unauthorized) {
                notice.visibility = View.GONE
                return
            }
            val uploading = model.uploadName.value
            val uploadError = model.uploadError.value
            val uploadKind = model.uploadFailureKind.value
            val uploadRetryable =
                uploadError != null &&
                    (uploadKind == null ||
                        uploadKind == ChannelViewModel.UploadFailureKind.TRANSIENT)
            val error = model.error.value
            val interrupted = model.interruptedRead.value
            val connected = model.connectionState.value == ConnectionState.connected
            val failure =
                uploadError?.let {
                    when (uploadKind) {
                        ChannelViewModel.UploadFailureKind.UNSUPPORTED_TYPE ->
                            getString(R.string.kithwire_upload_unsupported_type)
                        ChannelViewModel.UploadFailureKind.FILE_TOO_LARGE ->
                            getString(R.string.kithwire_upload_too_large)
                        ChannelViewModel.UploadFailureKind.INVALID_FILE ->
                            getString(R.string.kithwire_upload_invalid)
                        ChannelViewModel.UploadFailureKind.TRANSIENT,
                        null -> getString(R.string.kithwire_upload_failed)
                    }
                }
                    ?: error?.let { context.sanitizeErrorMessage(it, connected) }
                    ?: interrupted?.let { getString(R.string.kithwire_load_interrupted) }
                    ?: model.sendFailure.value?.reason?.let {
                        context.sanitizeErrorMessage(it, connected)
                    }
            notice.visibility =
                if (uploading != null || failure != null) View.VISIBLE else View.GONE
            module.input.attach.isEnabled = uploading == null
            if (uploading != null) {
                notice.addSpaced(
                    context.richLabel(
                        getString(R.string.kithwire_uploading) + " · " + uploading,
                        true,
                    )
                )
                notice.addSpaced(
                    ProgressBar(context, null, android.R.attr.progressBarStyleHorizontal).apply {
                        isIndeterminate = true
                    }
                )
            } else if (failure != null) {
                notice.addSpaced(
                    context.richLabel(failure, true).apply {
                        setTextColor(context.kithwireColor(R.attr.kithwire_error))
                    }
                )
                if (
                    uploadRetryable ||
                        (error == null && interrupted != null) ||
                        (error != null && adapter.itemCount == 0)
                )
                    notice.addSpaced(
                        context
                            .richButton(getString(R.string.kithwire_retry)) {
                                when {
                                    uploadRetryable -> model.retryUpload()
                                    error != null -> model.reload()
                                    else -> model.retryInterruptedRead()
                                }
                            }
                            .withStartIcon(R.drawable.kithwire_retry)
                    )
                notice.addSpaced(
                    context
                        .richButton(getString(R.string.kithwire_dismiss)) {
                            when {
                                uploadError != null -> model.dismissUploadError()
                                error != null -> model.error.value = null
                                interrupted != null -> model.interruptedRead.value = null
                                else -> model.sendFailure.value = null
                            }
                        }
                        .withStartIcon(R.drawable.kithwire_close)
                )
            }
        }
        val body = FrameLayout(context)
        body.addView(module.list, FrameLayout.LayoutParams(-1, -1))
        body.addView(module.status, FrameLayout.LayoutParams(-1, -1))
        fun renderHistoryStatus() {
            when {
                model.connectionState.value == ConnectionState.unauthorized -> {
                    module.status.showEmpty()
                    module.status.label.setText(R.string.kithwire_session_ended)
                }
                adapter.itemCount > 0 -> module.status.visibility = View.GONE
                model.loading.value -> module.status.showLoading()
                model.historyLoaded -> module.status.showEmpty()
                else -> module.status.visibility = View.GONE
            }
        }
        val bottom = Button(context)
        val touchMin = context.minTouchTargetPx()
        bottom.setText(R.string.kithwire_newMessages)
        bottom.isAllCaps = false
        bottom.stateListAnimator = null
        bottom.minHeight = touchMin
        bottom.minimumHeight = touchMin
        bottom.minWidth = touchMin
        bottom.minimumWidth = touchMin
        bottom.setPadding(
            context.dimenPx(R.dimen.kithwire_space_lg),
            0,
            context.dimenPx(R.dimen.kithwire_space_lg),
            0,
        )
        bottom.setTextColor(context.kithwireColor(R.attr.kithwire_primary))
        bottom.background =
            context.kithwireControl(
                context.kithwireColor(R.attr.kithwire_surface),
                context.dimenDp(R.dimen.kithwire_radius_pill),
            )
        bottom.visibility = View.GONE
        body.addView(
            bottom,
            FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.WRAP_CONTENT,
                    FrameLayout.LayoutParams.WRAP_CONTENT,
                    Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL,
                )
                .apply { bottomMargin = context.dimenPx(R.dimen.kithwire_space_md) },
        )
        root.addView(body, LinearLayout.LayoutParams(-1, 0, 1f))
        if (showInput) {
            root.addView(divider())
            root.addView(module.input)
        }
        val baseHeaderTop = module.header.paddingTop
        val baseInputBottom = module.input.paddingBottom
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val bottomInset = maxOf(bars.bottom, ime.bottom)
            view.setPadding(
                bars.left,
                if (showHeader) 0 else bars.top,
                bars.right,
                if (showInput) 0 else bottomInset,
            )
            if (showHeader) {
                module.header.setPadding(
                    module.header.paddingLeft,
                    baseHeaderTop + bars.top,
                    module.header.paddingRight,
                    module.header.paddingBottom,
                )
            }
            if (showInput) {
                module.input.setPadding(
                    module.input.paddingLeft,
                    module.input.paddingTop,
                    module.input.paddingRight,
                    baseInputBottom + bottomInset,
                )
            }
            insets
        }
        fun scrollToNewest() {
            val count = adapter.itemCount
            if (count <= 0) return
            module.list.scrollToPosition(count - 1)
            if (module.list.height > 0 && module.list.canScrollVertically(1)) {
                val remaining =
                    (module.list.computeVerticalScrollRange() -
                            module.list.computeVerticalScrollOffset() -
                            module.list.computeVerticalScrollExtent())
                        .coerceAtLeast(0)
                if (remaining > 0) module.list.scrollBy(0, remaining)
            }
        }
        bottom.setOnClickListener {
            showNewest = true
            pinnedToBottom = true
            scrollToNewest()
            bottom.visibility = View.GONE
            model.markRead()
        }
        // Re-pin to bottom when the viewport settles after cold open (e.g. Compose AndroidView
        // 0 -> measured height or late WindowInsets/IME adjustments) while still pinned at bottom.
        module.list.addOnLayoutChangeListener {
            _,
            left,
            top,
            right,
            bottomPos,
            oldLeft,
            oldTop,
            oldRight,
            oldBottom ->
            val width = right - left
            val height = bottomPos - top
            val sizeChanged = height != (oldBottom - oldTop) || width != (oldRight - oldLeft)
            if (height > 0 && adapter.itemCount > 0) {
                if (
                    showNewest ||
                        (pinnedToBottom && (sizeChanged || module.list.canScrollVertically(1)))
                ) {
                    module.list.post {
                        if (pinnedToBottom && adapter.itemCount > 0 && module.list.height > 0) {
                            scrollToNewest()
                            if (!module.list.canScrollVertically(1)) {
                                showNewest = false
                            }
                        }
                    }
                } else if (!module.list.canScrollVertically(1)) {
                    showNewest = false
                }
            }
        }
        adapter.onAction = model::action
        adapter.onClick = { message ->
            if (message.sendingStatus == SendingStatus.failed) model.retry(message)
        }
        adapter.attachmentSource = { message, attachment ->
            val page = model.client.getMessages(channelId, before = message.id + 1, limit = 1)
            requireNotNull(
                page.messages
                    .firstOrNull { it.id == message.id }
                    ?.attachments
                    ?.firstOrNull { it.storageKey == attachment.storageKey }
                    ?.url
            ) {
                getString(R.string.kithwire_previewUnavailable)
            }
        }
        adapter.onAttachment = { message, attachment ->
            viewLifecycleOwner.lifecycleScope.launch {
                try {
                    val url = adapter.attachmentSource(message, attachment)
                    startActivity(
                        Intent(context, KithwireAttachmentActivity::class.java)
                            .putExtra("url", url)
                            .putExtra("name", attachment.fileName)
                            .putExtra("storageKey", attachment.storageKey)
                            .putExtra("mime", attachment.mimeType)
                            .putExtra(
                                "dark",
                                androidx.core.graphics.ColorUtils.calculateLuminance(
                                    context.kithwireColor(R.attr.kithwire_background)
                                ) < 0.5,
                            )
                    )
                } catch (e: Exception) {
                    model.error.value = e.message
                }
            }
        }
        adapter.onOpenLink = { url ->
            try {
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
            } catch (e: Exception) {
                model.error.value = e.message
            }
        }
        var suppressTyping = false
        fun focusComposer() {
            module.input.text.requestFocus()
            module.input.text.setSelection(module.input.text.text?.length ?: 0)
            val imm = context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
            imm?.showSoftInput(module.input.text, InputMethodManager.SHOW_IMPLICIT)
        }
        adapter.onLongClick = { view, message ->
            if (message.id > 0)
                PopupMenu(context, view).apply {
                    menu.add(R.string.kithwire_reply).setOnMenuItemClickListener {
                        reply = message
                        edit = null
                        module.input.mode.text =
                            getString(R.string.kithwire_reply) + ": " + message.content
                        module.input.cancel.visibility = View.VISIBLE
                        module.input.modes.visibility = View.VISIBLE
                        focusComposer()
                        true
                    }
                    if (message.senderId == model.client.currentUserId) {
                        menu.add(R.string.kithwire_edit).setOnMenuItemClickListener {
                            edit = message
                            reply = null
                            suppressTyping = true
                            module.input.text.setText(message.content)
                            suppressTyping = false
                            module.input.mode.setText(R.string.kithwire_edit)
                            module.input.cancel.visibility = View.VISIBLE
                            module.input.modes.visibility = View.VISIBLE
                            focusComposer()
                            true
                        }
                        menu.add(R.string.kithwire_delete).setOnMenuItemClickListener {
                            model.delete(message)
                            true
                        }
                    }
                    show()
                }
        }
        fun cancelMode() {
            reply = null
            edit = null
            module.input.mode.text = ""
            module.input.cancel.visibility = View.GONE
            module.input.modes.visibility = View.GONE
        }
        module.input.cancel.setOnClickListener { cancelMode() }
        // What the screen holds for an identity that ended goes with it: the draft, a reply or
        // edit, a file being chosen or read.
        var shownEpoch = model.identityEpoch.value
        fun identityReset() {
            shownEpoch = model.identityEpoch.value
            selection = null
            reading?.cancel()
            reading = null
            suppressTyping = true
            module.input.text.setText("")
            suppressTyping = false
            cancelMode()
            adapter.userId = model.viewer.value
        }
        // The fragment owns the Send guard and enabled state. Blank drafts and a host's hold
        // (ChannelViewModel.sendsHeld) disable it, a lost connection does not:
        // sends made while disconnected are queued and replayed on reconnect.
        fun canSend() = module.input.text.text.toString().isNotBlank() && !model.sendsHeld.value
        fun updateSendState() {
            val send = module.input.send
            send.isEnabled = canSend()
            // Disabled stays opaque: the incoming fill with a muted icon, never a faded control.
            val fill =
                if (send.isEnabled) R.attr.kithwire_bubbleOutgoing
                else R.attr.kithwire_bubbleIncoming
            val ink =
                if (send.isEnabled) R.attr.kithwire_bubbleOutgoingText
                else R.attr.kithwire_textMuted
            send.background =
                context.kithwireControl(
                    context.kithwireColor(fill),
                    context.dimenDp(R.dimen.kithwire_radius_pill),
                    stroke = null,
                    pressedStroke = context.kithwireColor(ink),
                )
            send.setCompoundDrawablesRelative(
                context.kithwireIcon(R.drawable.kithwire_send, ink),
                null,
                null,
                null,
            )
        }
        fun showSentMessage() {
            showNewest = true
            pinnedToBottom = true
            scrollToNewest()
            bottom.visibility = View.GONE
        }
        // A suggested reply is a Message of its own: the draft, reply or edit under way stays.
        adapter.onSuggestedReply = { reply ->
            if (!model.sendsHeld.value) {
                showSentMessage()
                model.send(reply)
            }
        }
        module.input.send.setOnClickListener {
            if (canSend()) {
                val isEdit = edit != null
                // The sender sees their message wherever they were reading: the pending message
                // arrives as the next update of the list, which then shows its newest message. An
                // edit changes a message in place and leaves the reader where they are.
                if (!isEdit) showSentMessage()
                // Move input and accessibility focus onto the composer before clearing text
                // disables the Send button, so TalkBack neither speaks "disabled" nor jumps to an
                // unrelated older row.
                module.input.text.requestFocus()
                module.input.text.performAccessibilityAction(
                    AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS,
                    null,
                )
                model.send(module.input.text.text.toString(), reply?.id, edit)
                suppressTyping = true
                module.input.text.setText("")
                suppressTyping = false
                cancelMode()
                module.input.text.requestFocus()
            }
        }
        module.input.text.doAfterTextChanged {
            updateSendState()
            if (!suppressTyping && it?.isNotEmpty() == true) {
                model.startTyping()
            }
        }
        updateSendState()
        // Reconnecting > typing > participant names > the localized "Conversation" fallback.
        fun renderStatus() {
            val typing = model.typing.value
            val state = model.connectionState.value
            val connected = state == ConnectionState.connected
            module.header.status.setTextColor(
                context.kithwireColor(
                    if (connected || state == ConnectionState.unauthorized)
                        R.attr.kithwire_textMuted
                    else R.attr.kithwire_warning
                )
            )
            val nextStatus =
                when {
                    state == ConnectionState.unauthorized ->
                        getString(R.string.kithwire_conversation)
                    !connected -> getString(R.string.kithwire_reconnecting)
                    typing.isNotEmpty() ->
                        typing.joinToString(", ") { adapter.resolveUser(it) } +
                            " " +
                            getString(R.string.kithwire_typing)
                    else ->
                        model.participants.value
                            .filter { it.userId != model.client.currentUserId }
                            .joinToString(", ") { adapter.resolveUser(it.userId) }
                            .ifEmpty { getString(R.string.kithwire_conversation) }
                }
            if (module.header.status.text?.toString() != nextStatus) {
                module.header.status.text = nextStatus
            }
        }
        module.input.attach.setOnClickListener {
            PopupMenu(context, it).apply {
                menu.add(R.string.kithwire_photos).setOnMenuItemClickListener {
                    beginSelection()
                    photoPicker.launch(
                        androidx.activity.result.PickVisualMediaRequest(
                            ActivityResultContracts.PickVisualMedia.ImageAndVideo
                        )
                    )
                    true
                }
                menu.add(R.string.kithwire_files).setOnMenuItemClickListener {
                    beginSelection()
                    picker.launch(arrayOf("*/*"))
                    true
                }
                show()
            }
        }
        module.list.addOnScrollListener(
            object : RecyclerView.OnScrollListener() {
                override fun onScrolled(view: RecyclerView, dx: Int, dy: Int) {
                    val manager = view.layoutManager as LinearLayoutManager
                    if (manager.findFirstVisibleItemPosition() < 3) model.loadEarlier()
                    if (dy < 0 && view.canScrollVertically(1)) {
                        pinnedToBottom = false
                        showNewest = false
                    } else if (!view.canScrollVertically(1)) {
                        pinnedToBottom = true
                        bottom.visibility = View.GONE
                        model.markRead()
                    }
                }
            }
        )
        // View lifecycle is available after onCreateView returns.
        root.post {
            if (view != null)
                viewLifecycleOwner.lifecycleScope.launch {
                    viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                        launch {
                            model.messages.collect { values ->
                                val manager = module.list.layoutManager as LinearLayoutManager
                                val listed = adapter.messages
                                // The rows on screen are those of the last layout. The adapter may
                                // have moved on since (two updates in one frame), so each row says
                                // which message it shows; its position would name another.
                                val onScreen =
                                    (manager.findFirstVisibleItemPosition()..manager
                                                .findLastVisibleItemPosition())
                                        .mapNotNull(manager::findViewByPosition)
                                val firstPosition = manager.findFirstVisibleItemPosition()
                                val places =
                                    onScreen.mapNotNull { row ->
                                        // Offsets are measured from the padded start.
                                        row.message()?.let {
                                            it to
                                                manager.getDecoratedTop(row) -
                                                    module.list.paddingTop
                                        }
                                    }
                                val atNewest =
                                    showNewest ||
                                        pinnedToBottom ||
                                        !module.list.canScrollVertically(1)
                                // The viewer changes with the timeline: visible_to and own-message
                                // styling follow the identity the timeline belongs to.
                                adapter.userId = model.viewer.value
                                adapter.submit(values)
                                // List positions are the adapter's, which leaves out the messages
                                // hidden from this user; `values` still counts them.
                                val shown = adapter.messages
                                if (atNewest) {
                                    pinnedToBottom = true
                                    bottom.visibility = View.GONE
                                    if (shown.isNotEmpty()) {
                                        scrollToNewest()
                                        model.markRead()
                                    }
                                } else {
                                    val first = places.firstOrNull()
                                    val index = first?.let { shown.indexOfSame(it.first) } ?: -1
                                    // Prepending can remove the leading date or sender label.
                                    // Anchor the next visible row, whose predecessor is unchanged.
                                    val next = places.getOrNull(1)
                                    if (
                                        firstPosition == 0 &&
                                            index > 0 &&
                                            next != null &&
                                            shown.indexOfSame(next.first) == index + 1
                                    ) {
                                        manager.scrollToPositionWithOffset(index + 1, next.second)
                                    } else if (index >= 0 && first != null) {
                                        manager.scrollToPositionWithOffset(index, first.second)
                                    }
                                    // News is a message that was not listed and lies below the
                                    // reader. It need not be the last row (unsent messages stay
                                    // below confirmed ones); edits and earlier pages are not news.
                                    val lowest =
                                        onScreen.asReversed().firstNotNullOfOrNull { row ->
                                            row.message()?.let(shown::indexOfSame)?.takeIf {
                                                it >= 0
                                            }
                                        } ?: -1
                                    if (shown.hasNewsAfter(lowest, listed))
                                        bottom.visibility = View.VISIBLE
                                }
                                renderHistoryStatus()
                                // Newly loaded sender profiles can resolve participant names.
                                renderStatus()
                            }
                        }
                        launch {
                            // The first sign-in binds the viewer of a screen made before it.
                            model.viewer.collect {
                                if (adapter.userId != it) {
                                    adapter.userId = it
                                    adapter.submit(model.messages.value)
                                }
                            }
                        }
                        launch {
                            // Compared on every start too: a reset can happen while hidden.
                            model.identityEpoch.collect { if (it != shownEpoch) identityReset() }
                        }
                        launch { model.pendingActions.collect { adapter.updatePendingActions(it) } }
                        launch { model.actionErrors.collect { adapter.updateActionErrors(it) } }
                        launch { model.agentIds.collect { adapter.updateAgentIds(it) } }
                        launch { model.sendsHeld.collect { updateSendState() } }
                        launch {
                            model.title.collect {
                                module.header.title.text = it
                                module.header.avatar.text = it.take(1).uppercase()
                            }
                        }
                        launch { model.typing.collect { renderStatus() } }
                        launch {
                            var lastConnectionState: ConnectionState? = null
                            model.connectionState.collect { state ->
                                val previous = lastConnectionState
                                lastConnectionState = state
                                val expired = state == ConnectionState.unauthorized
                                if (expired) {
                                    ViewCompat.getWindowInsetsController(root)
                                        ?.hide(WindowInsetsCompat.Type.ime())
                                    module.input.text.clearFocus()
                                    bottom.visibility = View.GONE
                                }
                                module.input.visibility = if (expired) View.GONE else View.VISIBLE
                                module.list.visibility = if (expired) View.GONE else View.VISIBLE
                                renderHistoryStatus()
                                renderNotice()
                                renderStatus()
                                if (previous != null && previous != state) {
                                    when {
                                        state == ConnectionState.reconnecting ||
                                            (state == ConnectionState.disconnected &&
                                                (previous == ConnectionState.connected ||
                                                    previous == ConnectionState.connecting)) ->
                                            announce(getString(R.string.kithwire_a11y_reconnecting))
                                        state == ConnectionState.connected &&
                                            (previous == ConnectionState.reconnecting ||
                                                previous == ConnectionState.disconnected) ->
                                            announce(getString(R.string.kithwire_a11y_reconnected))
                                        state == ConnectionState.unauthorized ->
                                            announce(getString(R.string.kithwire_session_ended))
                                    }
                                }
                            }
                        }
                        launch {
                            model.participants.collect {
                                adapter.updateParticipants(it)
                                renderStatus()
                            }
                        }
                        launch { model.error.collect { renderNotice() } }
                        launch {
                            var lastSendFailureId: String? = null
                            model.sendFailure.collect { failure ->
                                renderNotice()
                                val id = failure?.clientMsgId
                                if (id != null && id != lastSendFailureId) {
                                    announce(getString(R.string.kithwire_a11y_send_failed))
                                }
                                lastSendFailureId = id
                            }
                        }
                        launch {
                            model.sendRecovered.collect {
                                announce(getString(R.string.kithwire_a11y_message_sent))
                            }
                        }
                        launch {
                            model.editConfirmed.collect {
                                announce(getString(R.string.kithwire_a11y_message_updated))
                            }
                        }
                        launch { model.interruptedRead.collect { renderNotice() } }
                        launch { model.uploadName.collect { renderNotice() } }
                        launch { model.uploadFailureKind.collect { renderNotice() } }
                        launch { model.uploadError.collect { renderNotice() } }
                        launch { model.receipts.collect { adapter.updateReceipts(it) } }
                        launch { model.loading.collect { renderHistoryStatus() } }
                    }
                }
        }
        return root
    }

    private fun upload(uri: Uri, epoch: Long) {
        reading?.cancel()
        reading =
            viewLifecycleOwner.lifecycleScope.launch {
                try {
                    val file = readSelection(uri)
                    // Another identity signed in while the file was read: it is not theirs to send.
                    if (epoch != model.client.identityEpoch) return@launch
                    model.upload(file.first, file.second, file.third, epoch)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    model.error.value = e.message
                }
            }
    }

    private suspend fun readFile(uri: Uri): Triple<String, String, ByteArray> {
        val resolver = requireContext().contentResolver
        return withContext(Dispatchers.IO) {
            val name =
                resolver.query(uri, null, null, null, null)?.use {
                    if (it.moveToFirst())
                        it.getString(it.getColumnIndexOrThrow(OpenableColumns.DISPLAY_NAME))
                    else null
                } ?: "attachment.pdf"
            val mime = resolver.getType(uri) ?: "application/octet-stream"
            val bytes =
                resolver.openInputStream(uri)?.use { it.readBytes() }
                    ?: error("Cannot open attachment")
            Triple(name, mime, bytes)
        }
    }
}

/** Saved-state keys of the identity a file is being chosen as. */
private const val SELECTION_EPOCH = "kithwire.selection.epoch"
private const val SELECTION_USER = "kithwire.selection.user"

private val RAW_IP_PORT = Regex("/?\\d{1,3}(?:\\.\\d{1,3}){3}(?::\\d+)?")
private val RAW_HTTP_5XX = Regex("^HTTP 5\\d\\d$", RegexOption.IGNORE_CASE)

/**
 * Replaces raw OkHttp / Java networking exception strings with clean user-facing copy while
 * preserving intentional server/SDK error messages (such as "Not connected").
 */
internal fun Context.sanitizeErrorMessage(raw: String, connected: Boolean = true): String {
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) return getString(R.string.kithwire_error_generic)
    val lower = trimmed.lowercase()
    val interrupted =
        "unexpected end of stream" in lower ||
            "connection reset" in lower ||
            "broken pipe" in lower ||
            "socket closed" in lower ||
            "software caused connection abort" in lower ||
            "stream was reset" in lower ||
            "eofexception" in lower
    if (interrupted) {
        return getString(R.string.kithwire_error_connection_interrupted)
    }
    val unreachable =
        "expected http 101" in lower ||
            "failed to connect" in lower ||
            "unable to resolve host" in lower ||
            "connection refused" in lower ||
            "timed out" in lower ||
            "timeout" in lower ||
            "ssl" in lower ||
            "certpath" in lower ||
            "http://" in lower ||
            "https://" in lower ||
            "ws://" in lower ||
            "wss://" in lower ||
            "java.io." in lower ||
            "java.net." in lower ||
            "okhttp3." in lower ||
            "okio." in lower ||
            RAW_HTTP_5XX.matches(trimmed) ||
            RAW_IP_PORT.containsMatchIn(trimmed)
    if (unreachable) {
        return if (!connected) getString(R.string.kithwire_error_connection_interrupted)
        else getString(R.string.kithwire_error_server_unreachable)
    }
    return trimmed
}

/**
 * Where [message] is in this list, or -1: by its id once the gateway gave it one, else as the send
 * of its sender it still is. A `clientMsgId` alone is not enough: it is unique per sender only.
 */
private fun List<Message>.indexOfSame(message: Message): Int {
    val confirmed = if (message.id > 0) indexOfFirst { it.id == message.id } else -1
    if (confirmed >= 0 || message.clientMsgId.isEmpty()) return confirmed
    return indexOfFirst { it.senderId == message.senderId && it.clientMsgId == message.clientMsgId }
}

/** Whether a message after [index] is in none of [listed], by the rule of [indexOfSame]. */
private fun List<Message>.hasNewsAfter(index: Int, listed: List<Message>): Boolean {
    val ids = listed.mapNotNullTo(HashSet()) { it.id.takeIf { id -> id > 0 } }
    val sends =
        listed.mapNotNullTo(HashSet()) {
            if (it.clientMsgId.isEmpty()) null else it.senderId to it.clientMsgId
        }
    return drop(index + 1).any {
        it.id !in ids && (it.clientMsgId.isEmpty() || (it.senderId to it.clientMsgId) !in sends)
    }
}

open class KithwireChannelActivity : AppCompatActivity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val container = FrameLayout(this)
        container.id = R.id.kithwire_channel_container
        setContentView(container)
        ViewCompat.setOnApplyWindowInsetsListener(container) { _, insets -> insets }
        if (state == null)
            supportFragmentManager
                .beginTransaction()
                .replace(
                    container.id,
                    KithwireFragmentProviders.channel(
                        requireNotNull(intent.getStringExtra("channelId"))
                    ),
                )
                .commit()
    }
}
