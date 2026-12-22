package io.github.kithwire.uikit.modules

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.os.Build
import android.provider.Settings
import android.text.InputType
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.widget.*
import androidx.core.view.ViewCompat
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.recyclerview.widget.SimpleItemAnimator
import io.github.kithwire.uikit.*

open class HeaderComponent(context: Context) : LinearLayout(context) {
    val title = TextView(context)
    val status = TextView(context)

    val avatar = TextView(context)

    init {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        val padH = context.dimenPx(R.dimen.kithwire_space_lg)
        setPadding(padH, context.dp(10), padH, context.dp(10))
        setBackgroundColor(context.kithwireColor(R.attr.kithwire_surface))
        avatar.textSize = 19f
        avatar.gravity = Gravity.CENTER
        avatar.setTypeface(null, Typeface.BOLD)
        avatar.setTextColor(context.kithwireColor(R.attr.kithwire_bubbleOutgoingText))
        avatar.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        avatar.background =
            context.kithwireSurface(context.kithwireColor(R.attr.kithwire_bubbleOutgoing), 22)
        addView(
            avatar,
            LayoutParams(context.dp(36), context.dp(36)).apply {
                marginEnd = context.dimenPx(R.dimen.kithwire_space_md)
            },
        )
        val labels = LinearLayout(context).apply { orientation = VERTICAL }
        title.textSize = 18f
        title.setTypeface(null, Typeface.BOLD)
        title.setTextColor(context.kithwireColor(R.attr.kithwire_text))
        title.maxLines = 1
        title.ellipsize = TextUtils.TruncateAt.END
        status.textSize = 12f
        status.setTextColor(context.kithwireColor(R.attr.kithwire_textMuted))
        status.text = context.getString(R.string.kithwire_conversation)
        status.maxLines = 1
        status.ellipsize = TextUtils.TruncateAt.END
        status.setPadding(0, context.dimenPx(R.dimen.kithwire_space_xs), 0, 0)
        ViewCompat.setAccessibilityLiveRegion(status, ViewCompat.ACCESSIBILITY_LIVE_REGION_POLITE)
        labels.addView(title)
        labels.addView(status)
        addView(labels, LayoutParams(0, -2, 1f))
    }
}

open class MessageListComponent(context: Context) : RecyclerView(context) {
    init {
        layoutManager = LinearLayoutManager(context).apply { stackFromEnd = true }
        clipToPadding = false
        setPadding(
            0,
            context.dimenPx(R.dimen.kithwire_space_md),
            0,
            context.dimenPx(R.dimen.kithwire_space_lg),
        )
        val animatorsEnabled =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ValueAnimator.areAnimatorsEnabled()
            } else {
                runCatching {
                        Settings.Global.getFloat(
                            context.contentResolver,
                            Settings.Global.ANIMATOR_DURATION_SCALE,
                            1f,
                        ) != 0f
                    }
                    .getOrDefault(true)
            }
        if (!animatorsEnabled) {
            itemAnimator = null
        } else {
            // Avoid crossfading a ghost old ViewHolder (e.g. a removed day header) on prepend.
            (itemAnimator as? SimpleItemAnimator)?.supportsChangeAnimations = false
        }
    }
}

open class MessageInputComponent(context: Context) : LinearLayout(context) {
    val text = EditText(context)
    val send = Button(context)
    val attach = Button(context)
    val mode = TextView(context)
    val cancel = Button(context)
    val modes = LinearLayout(context)

    init {
        orientation = VERTICAL
        val padH = context.dimenPx(R.dimen.kithwire_space_md)
        setPadding(padH, context.dp(10), padH, context.dp(10))
        setBackgroundColor(context.kithwireColor(R.attr.kithwire_surface))
        val pillRadius = context.dimenDp(R.dimen.kithwire_radius_pill)
        text.hint = context.getString(R.string.kithwire_placeholder)
        text.tag = "kithwire.messageInput"
        text.inputType =
            InputType.TYPE_CLASS_TEXT or
                InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or
                InputType.TYPE_TEXT_FLAG_MULTI_LINE
        text.maxLines = 5
        text.textSize = 16f
        text.setTextColor(context.kithwireColor(R.attr.kithwire_text))
        text.setHintTextColor(context.kithwireColor(R.attr.kithwire_textMuted))
        text.background =
            context.kithwireControl(context.kithwireColor(R.attr.kithwire_background), pillRadius)
        text.setPadding(
            context.dimenPx(R.dimen.kithwire_space_lg),
            context.dimenPx(R.dimen.kithwire_space_md),
            context.dimenPx(R.dimen.kithwire_space_lg),
            context.dimenPx(R.dimen.kithwire_space_md),
        )
        val buttonSize = context.minTouchTargetPx()
        text.minHeight = buttonSize
        text.minimumHeight = buttonSize
        mode.setTextColor(context.kithwireColor(R.attr.kithwire_textMuted))
        mode.maxLines = 1
        mode.ellipsize = TextUtils.TruncateAt.END
        send.text = ""
        send.textSize = 24f
        send.setTextColor(context.kithwireColor(R.attr.kithwire_bubbleOutgoingText))
        send.background =
            context.kithwireControl(
                context.kithwireColor(R.attr.kithwire_bubbleOutgoing),
                pillRadius,
                stroke = null,
                pressedStroke = context.kithwireColor(R.attr.kithwire_bubbleOutgoingText),
            )
        send.stateListAnimator = null
        send.minWidth = 0
        send.minimumWidth = 0
        send.setPaddingRelative(context.dp(14), 0, 0, 0)
        send.tag = "kithwire.send"
        send.contentDescription = context.getString(R.string.kithwire_send)
        attach.text = ""
        attach.textSize = 28f
        attach.background =
            context.kithwireControl(
                context.kithwireColor(R.attr.kithwire_surface),
                pillRadius,
                stroke = null,
            )
        attach.stateListAnimator = null
        attach.setTextColor(context.kithwireColor(R.attr.kithwire_text))
        attach.contentDescription = context.getString(R.string.kithwire_attach)
        send.setCompoundDrawablesRelative(
            context.kithwireIcon(R.drawable.kithwire_send, R.attr.kithwire_bubbleOutgoingText),
            null,
            null,
            null,
        )
        attach.setCompoundDrawablesRelative(
            context.kithwireIcon(R.drawable.kithwire_attach, R.attr.kithwire_text),
            null,
            null,
            null,
        )
        cancel.text = context.getString(R.string.kithwire_cancel)
        cancel.isAllCaps = false
        cancel.textSize = 14f
        cancel.setTextColor(context.kithwireColor(R.attr.kithwire_primary))
        cancel.background = context.kithwireControl(Color.TRANSPARENT, stroke = null)
        cancel.stateListAnimator = null
        cancel.minHeight = buttonSize
        cancel.minimumHeight = buttonSize
        cancel.minWidth = buttonSize
        cancel.minimumWidth = buttonSize
        cancel.setPadding(
            context.dimenPx(R.dimen.kithwire_space_md),
            0,
            context.dimenPx(R.dimen.kithwire_space_md),
            0,
        )
        cancel.visibility = View.GONE
        modes.gravity = Gravity.CENTER_VERTICAL
        modes.background =
            context.kithwireSurface(
                context.kithwireColor(R.attr.kithwire_bubbleIncoming),
                context.dimenDp(R.dimen.kithwire_radius_control),
            )
        modes.setPaddingRelative(padH, 0, 0, 0)
        modes.visibility = View.GONE
        modes.addView(mode, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
        modes.addView(cancel)
        addView(
            modes,
            LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = context.dimenPx(R.dimen.kithwire_space_sm)
            },
        )
        val row = LinearLayout(context)
        row.gravity = Gravity.BOTTOM
        row.isBaselineAligned = false
        attach.minWidth = 0
        attach.minimumWidth = 0
        attach.setPaddingRelative(context.dp(14), 0, 0, 0)
        row.addView(attach, LayoutParams(buttonSize, buttonSize))
        row.addView(text, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
        row.addView(
            send,
            LayoutParams(buttonSize, buttonSize).apply {
                marginStart = context.dimenPx(R.dimen.kithwire_space_sm)
            },
        )
        addView(row, LayoutParams(-1, -2))
    }
}

open class StatusComponent(context: Context) : FrameLayout(context) {
    val label = TextView(context)
    val progress = ProgressBar(context)

    init {
        addView(
            label,
            LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.CENTER),
        )
        label.setTextColor(context.kithwireColor(R.attr.kithwire_textMuted))
        addView(progress, LayoutParams(context.dp(32), context.dp(32), Gravity.CENTER))
        showLoading()
    }

    fun showLoading() {
        visibility = View.VISIBLE
        progress.visibility = View.VISIBLE
        label.visibility = View.GONE
    }

    fun showEmpty() {
        visibility = View.VISIBLE
        progress.visibility = View.GONE
        label.visibility = View.VISIBLE
        label.setText(R.string.kithwire_empty)
    }
}

class ChannelModule(context: Context) {
    var header = KithwireModuleProviders.header(context)
    var list = KithwireModuleProviders.list(context)
    var input = KithwireModuleProviders.input(context)
    var status = KithwireModuleProviders.status(context)
}

object KithwireModuleProviders {
    var header: (Context) -> HeaderComponent = ::HeaderComponent
    var list: (Context) -> MessageListComponent = ::MessageListComponent
    var input: (Context) -> MessageInputComponent = ::MessageInputComponent
    var status: (Context) -> StatusComponent = ::StatusComponent
}
