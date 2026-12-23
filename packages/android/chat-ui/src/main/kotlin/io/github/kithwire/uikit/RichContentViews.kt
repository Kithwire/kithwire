package io.github.kithwire.uikit

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.graphics.drawable.RotateDrawable
import android.util.LruCache
import android.view.Gravity
import android.view.View
import android.widget.*
import androidx.appcompat.content.res.AppCompatResources
import androidx.core.graphics.ColorUtils
import androidx.core.view.ViewCompat
import io.github.kithwire.chat.*
import io.github.kithwire.chat.await
import java.net.URL
import kotlinx.coroutines.*
import kotlinx.serialization.json.JsonObject
import okhttp3.Request

internal fun Context.richLabel(value: String, small: Boolean = false) =
    TextView(this).apply {
        text = value
        textSize = if (small) 12f else 16f
        setTextColor(kithwireColor(if (small) R.attr.kithwire_textMuted else R.attr.kithwire_text))
        includeFontPadding = false
        setLineSpacing(dp(2).toFloat(), 1f)
    }

internal fun Context.richButton(title: String, action: () -> Unit) =
    Button(this).apply {
        val touchMin = minTouchTargetPx()
        text = title
        isAllCaps = false
        textSize = 14f
        minHeight = touchMin
        minimumHeight = touchMin
        minWidth = touchMin
        minimumWidth = touchMin
        setPadding(dp(12), dp(10), dp(12), dp(10))
        setTextColor(kithwireColor(R.attr.kithwire_primary))
        background = kithwireControl(kithwireColor(R.attr.kithwire_bubbleIncoming))
        stateListAnimator = null
        setOnClickListener { action() }
    }

/** A tinted copy of a Kithwire icon; `mutate()` keeps the tint off the shared drawable state. */
internal fun Context.kithwireIcon(resource: Int, colorAttribute: Int, size: Int = 20): Drawable =
    requireNotNull(AppCompatResources.getDrawable(this, resource)).mutate().apply {
        setTint(kithwireColor(colorAttribute))
        setBounds(0, 0, dp(size), dp(size))
    }

/**
 * Adds an icon on the start side (the right in RTL). Compound drawables sit at the padding edge, so
 * the label is start-aligned to stay next to its icon.
 */
internal fun <T : TextView> T.withStartIcon(
    resource: Int,
    colorAttribute: Int = R.attr.kithwire_primary,
): T = apply {
    setCompoundDrawablesRelative(
        context.kithwireIcon(resource, colorAttribute, 18),
        null,
        null,
        null,
    )
    compoundDrawablePadding = context.dp(6)
    gravity = Gravity.START or Gravity.CENTER_VERTICAL
}

/**
 * Shows a disclosure chevron (along the reading direction when collapsed, down when expanded) and
 * exposes the expanded/collapsed state to screen readers.
 */
internal fun TextView.setDisclosure(expanded: Boolean) {
    val rtl = resources.configuration.layoutDirection == View.LAYOUT_DIRECTION_RTL
    val degrees = if (expanded) 90f else if (rtl) 180f else 0f
    val chevron =
        RotateDrawable().apply {
            setDrawable(
                context.kithwireIcon(R.drawable.kithwire_chevron, R.attr.kithwire_primary, 16)
            )
            setFromDegrees(degrees)
            setToDegrees(degrees)
            // RotateDrawable applies its angle when the level changes.
            setLevel(10000)
            setBounds(0, 0, context.dp(16), context.dp(16))
        }
    setCompoundDrawablesRelative(chevron, null, null, null)
    compoundDrawablePadding = context.dp(6)
    ViewCompat.setStateDescription(
        this,
        context.getString(if (expanded) R.string.kithwire_expanded else R.string.kithwire_collapsed),
    )
}

/** A card; `control` marks a whole-card tap target, which needs a visible boundary and focus. */
internal fun LinearLayout.cardSurface(control: Boolean = false) {
    orientation = LinearLayout.VERTICAL
    val pad = context.dimenPx(R.dimen.kithwire_space_card)
    val radius = context.dimenDp(R.dimen.kithwire_radius_card)
    setPadding(pad, pad, pad, pad)
    val surface = context.kithwireColor(R.attr.kithwire_surface)
    background =
        if (control) context.kithwireControl(surface, radius)
        else context.kithwireSurface(surface, radius, context.kithwireColor(R.attr.kithwire_border))
}

internal fun LinearLayout.addSpaced(view: View) {
    addView(
        view,
        LinearLayout.LayoutParams(-1, -2).apply { if (childCount > 0) topMargin = context.dp(10) },
    )
}

class RemoteImageView(context: Context, private val source: suspend () -> String) :
    LinearLayout(context) {
    internal val frame = FrameLayout(context)
    val preview = ImageView(context)
    val status = context.richLabel(context.getString(R.string.kithwire_loading), true)
    val retry =
        context
            .richButton(context.getString(R.string.kithwire_retry)) { load() }
            .withStartIcon(R.drawable.kithwire_retry)
    private val progress = ProgressBar(context)
    private var scope: CoroutineScope? = null

    init {
        orientation = VERTICAL
        preview.scaleType = ImageView.ScaleType.FIT_CENTER
        preview.contentDescription = context.getString(R.string.kithwire_imagePreview)
        preview.background =
            context.kithwireSurface(
                context.kithwireColor(R.attr.kithwire_bubbleIncoming),
                context.dimenDp(R.dimen.kithwire_radius_control),
            )
        preview.clipToOutline = true
        // Reserve the same row height while decoding and after the image arrives.
        // Loading controls below the image would move readers in earlier history.
        frame.addView(preview, FrameLayout.LayoutParams(-1, -1))
        val loading = LinearLayout(context).apply { orientation = VERTICAL }
        loading.addView(
            progress,
            LayoutParams(context.dp(32), context.dp(32)).apply {
                gravity = Gravity.CENTER_HORIZONTAL
            },
        )
        status.gravity = Gravity.CENTER
        loading.addSpaced(status)
        loading.addSpaced(retry)
        frame.addView(loading, FrameLayout.LayoutParams(-1, -2, Gravity.CENTER))
        addView(frame, LayoutParams(-1, context.dp(160)))
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (preview.drawable == null) load()
    }

    override fun onDetachedFromWindow() {
        scope?.cancel()
        scope = null
        super.onDetachedFromWindow()
    }

    fun load() {
        scope?.cancel()
        val loadScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        scope = loadScope
        preview.visibility = VISIBLE
        retry.visibility = GONE
        progress.visibility = VISIBLE
        status.visibility = VISIBLE
        status.setText(R.string.kithwire_loading)
        loadScope.launch {
            try {
                val address = source()
                val cached = bitmapCache.get(address)
                val bitmap =
                    if (cached != null && !cached.isRecycled) {
                        cached
                    } else {
                        withContext(Dispatchers.IO) {
                                val url = URL(address)
                                require(url.protocol in listOf("http", "https"))
                                val response =
                                    KithwireChat.client.http.client
                                        .newCall(Request.Builder().url(address).build())
                                        .await()
                                val bytes =
                                    try {
                                        check(response.isSuccessful)
                                        requireNotNull(response.body).byteStream().use { input ->
                                            val result = java.io.ByteArrayOutputStream()
                                            val buffer = ByteArray(8192)
                                            while (true) {
                                                ensureActive()
                                                val count = input.read(buffer)
                                                if (count < 0) break
                                                check(result.size() + count <= 25 * 1024 * 1024)
                                                result.write(buffer, 0, count)
                                            }
                                            result.toByteArray()
                                        }
                                    } finally {
                                        response.close()
                                    }
                                val bounds =
                                    BitmapFactory.Options().apply { inJustDecodeBounds = true }
                                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                                val options =
                                    BitmapFactory.Options().apply {
                                        inSampleSize = 1
                                        while (
                                            maxOf(bounds.outWidth, bounds.outHeight) /
                                                inSampleSize > 1200
                                        ) inSampleSize *= 2
                                    }
                                requireNotNull(
                                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
                                )
                            }
                            .also { bitmapCache.put(address, it) }
                    }
                preview.setImageBitmap(bitmap)
                preview.visibility = VISIBLE
                status.visibility = GONE
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                status.setText(R.string.kithwire_previewUnavailable)
                retry.visibility = VISIBLE
            } finally {
                progress.visibility = GONE
            }
        }
    }

    private companion object {
        val bitmapCache: LruCache<String, Bitmap> =
            object :
                LruCache<String, Bitmap>(
                    minOf((Runtime.getRuntime().maxMemory() / 1024 / 8).toInt(), 16 * 1024)
                        .coerceAtLeast(1024)
                ) {
                override fun sizeOf(key: String, value: Bitmap): Int =
                    (value.byteCount / 1024).coerceAtLeast(1)
            }
    }
}

class AttachmentView(
    context: Context,
    val attachment: Attachment,
    source: suspend () -> String,
    onOpen: () -> Unit,
) : LinearLayout(context) {
    val openButton: Button

    init {
        val image = attachment.kind == AttachmentKind.image
        val video = attachment.kind == AttachmentKind.video
        // Older or broken rows can lack a name; the tile still needs one.
        val name = attachment.fileName.ifEmpty { context.getString(R.string.kithwire_attachment) }
        if (!image) cardSurface(control = true)
        orientation = if (image) VERTICAL else HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = context.dp(72)
        tag = "kithwire.attachment.${attachment.storageKey}"
        openButton = context.richButton("") { onOpen() }
        openButton.contentDescription = "${context.getString(R.string.kithwire_openFile)}: $name"
        if (image) {
            val preview = RemoteImageView(context, source)
            openButton.background =
                context.kithwireControl(android.graphics.Color.TRANSPARENT, 12, stroke = null)
            preview.frame.addView(openButton, 1, FrameLayout.LayoutParams(-1, -1))
            addView(preview, LayoutParams(-1, -2))
        } else {
            val details =
                listOf(
                        attachment.fileName.substringAfterLast('.', "").uppercase(),
                        android.text.format.Formatter.formatShortFileSize(
                            context,
                            attachment.fileSize,
                        ),
                    )
                    .filter { it.isNotEmpty() }
            val icon =
                ImageView(context).apply {
                    setImageResource(
                        if (video) R.drawable.kithwire_play else R.drawable.kithwire_file
                    )
                    setColorFilter(context.kithwireColor(R.attr.kithwire_textMuted))
                }
            addView(icon, LayoutParams(context.dp(24), context.dp(24)))
            val labels = LinearLayout(context).apply { orientation = VERTICAL }
            labels.addView(
                context.richLabel(name).apply {
                    textSize = 14f
                    // Wrap long filenames (including complex scripts like Devanagari at 150-200%
                    // font scale) across multiple lines so the trailing extension (e.g. .pdf) stays
                    // visible instead of being clipped by a tight line cap.
                    maxLines = 6
                    ellipsize = android.text.TextUtils.TruncateAt.END
                    breakStrategy = android.graphics.text.LineBreaker.BREAK_STRATEGY_SIMPLE
                    setPaddingRelative(0, 0, context.dp(4), 0)
                }
            )
            labels.addView(context.richLabel(details.joinToString(" · "), true))
            addView(labels, LayoutParams(0, -2, 1f).apply { marginStart = context.dp(12) })
            openButton.setCompoundDrawablesRelative(
                context.kithwireIcon(
                    if (video) R.drawable.kithwire_play else R.drawable.kithwire_download,
                    R.attr.kithwire_textMuted,
                ),
                null,
                null,
                null,
            )
            openButton.background = null
            // The row is the focus target; the trailing button is only its visual cue.
            openButton.isFocusable = false
            openButton.minWidth = 0
            openButton.minimumWidth = 0
            addView(openButton, LayoutParams(context.dp(48), context.dp(48)))
            // The whole row is a single tap target and accessibility element; the trailing
            // affordance stays as a visual cue only.
            contentDescription =
                (listOf("${context.getString(R.string.kithwire_openFile)}: $name") + details)
                    .joinToString(", ")
            openButton.contentDescription = null
            openButton.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            icon.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            labels.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            isClickable = true
            isFocusable = true
            setOnClickListener { onOpen() }
        }
    }
}

class BuiltInCardView(
    context: Context,
    message: Message,
    pending: Boolean = false,
    error: String? = null,
    onAction: (String, JsonObject) -> Unit,
    onOpen: (String) -> Unit,
    resolveUser: (String) -> String = { it },
    hideRedundantLabels: Boolean = false,
) : LinearLayout(context) {
    val actionButtons = mutableListOf<Button>()

    init {
        cardSurface()
        tag = "kithwire.card.${message.clientMsgId}"
        val meta = message.metadata
        val link = message.customType in listOf("link", "link_preview")
        val actionable = message.customType in listOf("action", "action_card")
        val image = WebUrl.parse(meta.str("imageUrl"))
        if (link && image != null) addSpaced(RemoteImageView(context) { image.href })
        val title =
            meta.str("title").ifEmpty {
                context.getString(
                    if (link) R.string.kithwire_link
                    else if (actionable) R.string.kithwire_actionRequired
                    else R.string.kithwire_card
                )
            }
        val titleView =
            context.richLabel(title).apply {
                if (actionable) textSize = 18f
                setTypeface(null, Typeface.BOLD)
                if (hideRedundantLabels) importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            }
        addSpaced(titleView)
        val body = meta.str(if (link) "description" else "body").ifEmpty { message.content }
        val bodyView =
            if (body.isNotEmpty())
                context.richLabel(body).also {
                    if (hideRedundantLabels) {
                        it.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
                    }
                    addSpaced(it)
                }
            else null
        if (link) {
            val url = WebUrl.parse(meta.str("url"))
            if (url != null) {
                val hostView = context.richLabel(url.host, true)
                addSpaced(hostView)
                isFocusable = true
                minimumHeight = context.minTouchTargetPx()
                background =
                    context.kithwireControl(context.kithwireColor(R.attr.kithwire_surface), 14)
                setOnClickListener { onOpen(url.href) }
                // The card is one accessibility element: its description carries the text, so
                // the labels are hidden instead of being read a second time.
                contentDescription =
                    listOf(title, body, url.host, context.getString(R.string.kithwire_openLink))
                        .filter { it.isNotEmpty() }
                        .joinToString(", ")
                listOfNotNull(titleView, bodyView, hostView).forEach {
                    it.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
                }
            } else
                addSpaced(context.richLabel(context.getString(R.string.kithwire_invalidLink), true))
        }
        if (actionable) {
            val actions = meta.array("actions")
            val last = meta.array("_actions").lastOrNull()
            (if (last == null) actions else emptyList())
                .filter { it.str("id").isNotEmpty() }
                // An id names the answer recorded: a repeated id offers its first option only.
                .distinctBy { it.str("id") }
                .forEach { option ->
                    val id = option.str("id")
                    val button =
                        context.richButton(option.str("label").ifEmpty { id }) {
                            onAction(id, obj())
                        }
                    button.tag = "kithwire.action.$id"
                    button.isEnabled = last == null && !pending && message.id > 0
                    val primary = actionButtons.isEmpty() && button.isEnabled
                    val ink =
                        when {
                            !button.isEnabled -> R.attr.kithwire_textMuted
                            primary -> R.attr.kithwire_actionText
                            else -> R.attr.kithwire_text
                        }
                    button.setTextColor(context.kithwireColor(ink))
                    button.background =
                        context.kithwireControl(
                            context.kithwireColor(
                                if (primary) R.attr.kithwire_action
                                else R.attr.kithwire_bubbleIncoming
                            ),
                            context.dimenDp(R.dimen.kithwire_radius_pill),
                            stroke =
                                if (button.isEnabled) null
                                else context.kithwireColor(R.attr.kithwire_controlBorder),
                            pressedStroke = if (primary) context.kithwireColor(ink) else null,
                        )
                    if (pending)
                        ViewCompat.setStateDescription(
                            button,
                            context.getString(R.string.kithwire_pending),
                        )
                    actionButtons.add(button)
                    addSpaced(button)
                }
            if (last != null) {
                val label =
                    actions.firstOrNull { it.str("id") == last.str("action") }?.str("label")
                        ?: last.str("action")
                addSpaced(
                    context
                        .richLabel(
                            "${context.getString(R.string.kithwire_answered)}: $label · ${resolveUser(last.str("user_id"))}",
                            true,
                        )
                        .apply {
                            setTextColor(context.kithwireColor(R.attr.kithwire_success))
                            if (hideRedundantLabels) {
                                importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
                            }
                        }
                )
            } else if (pending)
                addSpaced(
                    context.richLabel(context.getString(R.string.kithwire_pending), true).apply {
                        if (hideRedundantLabels) {
                            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
                        }
                    }
                )
            else if (error != null)
                addSpaced(
                    context
                        .richLabel(
                            context.sanitizeErrorMessage(error) +
                                "\n" +
                                context.getString(R.string.kithwire_tryAgain),
                            true,
                        )
                        .apply {
                            setTextColor(context.kithwireColor(R.attr.kithwire_error))
                            if (hideRedundantLabels) {
                                importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
                            }
                        }
                )
            else if (actions.isEmpty())
                addSpaced(
                    context.richLabel(context.getString(R.string.kithwire_noActions), true).apply {
                        if (hideRedundantLabels) {
                            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
                        }
                    }
                )
        }
    }
}

class ReasoningView(context: Context, text: String) : LinearLayout(context) {
    init {
        orientation = VERTICAL
        val label = context.richLabel(text, true).apply { visibility = GONE }
        val toggle = context.richButton(context.getString(R.string.kithwire_reasoning)) {}
        toggle.background =
            context.kithwireControl(android.graphics.Color.TRANSPARENT, stroke = null)
        toggle.gravity = Gravity.START or Gravity.CENTER_VERTICAL
        toggle.tag = "kithwire.reasoning"
        toggle.contentDescription = context.getString(R.string.kithwire_reasoning)
        toggle.setDisclosure(false)
        toggle.setOnClickListener {
            label.visibility = if (label.visibility == GONE) VISIBLE else GONE
            toggle.setDisclosure(label.visibility == VISIBLE)
        }
        addSpaced(toggle)
        addSpaced(label)
    }
}

/** 40 percent, for the outline of a suggested reply. */
private const val SUGGESTION_STROKE_ALPHA = 102

/** The replies an Agent suggests, one button per line on the side of the User's own messages. */
class SuggestedRepliesView(context: Context, replies: List<String>, onReply: (String) -> Unit) :
    LinearLayout(context) {
    init {
        orientation = VERTICAL
        gravity = Gravity.END
        replies.forEach { reply ->
            val button = context.richButton(reply) { onReply(reply) }
            button.background =
                context.kithwireControl(
                    context.kithwireColor(R.attr.kithwire_surface),
                    context.dimenDp(R.dimen.kithwire_radius_pill),
                    // Lighter than the messages around it, as on iOS.
                    ColorUtils.setAlphaComponent(
                        context.kithwireColor(R.attr.kithwire_primary),
                        SUGGESTION_STROKE_ALPHA,
                    ),
                )
            addView(
                button,
                LayoutParams(-2, -2).apply {
                    if (childCount > 0) topMargin = context.dimenPx(R.dimen.kithwire_space_sm)
                },
            )
        }
    }
}
