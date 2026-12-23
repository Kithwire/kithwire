package io.github.kithwire.uikit

import android.content.Context
import io.github.kithwire.chat.CHANNEL_UNREAD_CAP
import io.github.kithwire.chat.ChannelSummary
import io.github.kithwire.chat.KithwireException
import io.github.kithwire.chat.formatChannelUnreadBadge
import io.github.kithwire.chat.isVisibleTo
import io.github.kithwire.chat.resolveChannelTitle
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/**
 * Resolves the display title for a channel row using the canonical cross-SDK rule: explicit
 * `metadata.name` / `metadata.title`, then peer display names (up to 3 + overflow), then
 * [fallback].
 */
fun channelDisplayTitle(channel: ChannelSummary, currentUserId: String, fallback: String): String =
    resolveChannelTitle(channel = channel, currentUserId = currentUserId, fallback = fallback)

/** Up to two initials derived from the channel's display title. */
fun channelAvatarInitials(title: String): String = kithwireInitials(title).ifEmpty { "#" }

/**
 * Whether this channel is a direct (1:1) conversation with an Agent participant, used to render the
 * inverted Agent avatar (`kithwire_text` fill + `kithwire_surface` initials).
 */
fun isDirectAgentChannel(channel: ChannelSummary, currentUserId: String): Boolean {
    val others = channel.participants.filter { it.userId != currentUserId }
    return others.size == 1 && channel.participantCount <= 2 && others[0].isAgent
}

/**
 * Single-line preview text for the channel's most recent message. Respects `metadata.visible_to`
 * privacy hints so messages hidden from [currentUserId] are never leaked into previews or TalkBack.
 */
fun channelLastMessagePreview(
    channel: ChannelSummary,
    context: Context,
    currentUserId: String? = null,
): String {
    val last = channel.lastMessage ?: return context.getString(R.string.kithwire_empty)
    if (!isVisibleTo(last, currentUserId)) return ""
    if (last.isDeleted) return context.getString(R.string.kithwire_deleted)
    val fromAgent = channel.participants.any { it.userId == last.senderId && it.isAgent }
    val written =
        if (fromAgent) AgentMarkdown.render(context, last.content) {}.toString() else last.content
    val text = written.replace(lineBreaks, " ").trim()
    if (text.isNotEmpty()) return text
    if (last.attachments.isNotEmpty()) {
        return last.attachments.first().fileName.ifBlank {
            context.getString(R.string.kithwire_attachment)
        }
    }
    if (last.type == "custom") return context.getString(R.string.kithwire_card)
    return ""
}

private val lineBreaks = Regex("\\n+")

/** Formats a per-channel unread counter for badges: null for 0, `1..99`, or `99+` when capped. */
fun formatUnreadBadge(unreadCount: Int, capped: Boolean): String? =
    formatChannelUnreadBadge(unreadCount, capped)

/** Honest TalkBack description for the header aggregate unread badge. */
fun channelUnreadTotalContentDescription(
    context: Context,
    unreadMessages: Int,
    capped: Boolean,
): String =
    when {
        unreadMessages > CHANNEL_UNREAD_CAP ->
            context.getString(R.string.kithwire_unread_capped_a11y)
        capped ->
            context.resources.getQuantityString(
                R.plurals.kithwire_unread_count_at_least,
                unreadMessages,
                unreadMessages,
            )
        else ->
            context.resources.getQuantityString(
                R.plurals.kithwire_unread_count,
                unreadMessages,
                unreadMessages,
            )
    }

/** Formats an ISO-8601 channel activity timestamp concisely relative to [now]. */
fun formatChannelTimestamp(
    isoTimestamp: String,
    context: Context,
    now: Instant = Instant.now(),
    zone: ZoneId = ZoneId.systemDefault(),
): String {
    val instant = parseInstant(isoTimestamp) ?: return ""
    val zoned = instant.atZone(zone)
    val today = now.atZone(zone).toLocalDate()
    val date = zoned.toLocalDate()
    return when {
        date == today -> zoned.format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT))
        date == today.minusDays(1) -> context.getString(R.string.kithwire_yesterday)
        date.year == today.year ->
            zoned.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
        else -> zoned.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.SHORT))
    }
}

/** Accessible TalkBack summary for a single channel list row. */
fun channelRowContentDescription(
    context: Context,
    title: String,
    preview: String,
    timestamp: String,
    unreadCount: Int,
    unreadCapped: Boolean,
): String {
    val parts = mutableListOf(title)
    if (preview.isNotBlank()) parts += preview
    if (timestamp.isNotBlank()) parts += timestamp
    if (unreadCount > 0 || unreadCapped) {
        parts +=
            if (unreadCapped || unreadCount > CHANNEL_UNREAD_CAP) {
                context.getString(R.string.kithwire_unread_capped_a11y)
            } else {
                context.resources.getQuantityString(
                    R.plurals.kithwire_unread_count,
                    unreadCount,
                    unreadCount,
                )
            }
    }
    return parts.joinToString(". ")
}

/** Formats a channel list error into user-facing copy. */
fun channelListErrorText(context: Context, error: Throwable?, connected: Boolean): String {
    if (error is KithwireException && error.code == 4001) {
        return context.getString(R.string.kithwire_session_ended)
    }
    return context.sanitizeErrorMessage(error?.message.orEmpty(), connected)
}
