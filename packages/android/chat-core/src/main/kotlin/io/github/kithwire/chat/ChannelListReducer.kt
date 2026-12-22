package io.github.kithwire.chat

import java.time.Instant
import java.time.OffsetDateTime
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Highest exact per-channel unread count returned before capping (`99+`). */
const val CHANNEL_UNREAD_CAP = 99

/** Default page size `GET /chat/v1/channels` returns. */
const val CHANNEL_LIST_PAGE_DEFAULT = 25

/** Largest page `GET /chat/v1/channels` returns. */
const val CHANNEL_LIST_PAGE_MAX = 50

private const val MAX_PREVIEW_PARTICIPANTS = 10
private const val MAX_TITLE_PEERS = 3

sealed interface ChannelListAction {
    data class Replace(val channels: List<ChannelSummary>) : ChannelListAction

    data class ReconcilePage(val channels: List<ChannelSummary>) : ChannelListAction

    data class AppendPage(val channels: List<ChannelSummary>) : ChannelListAction

    data class Upsert(val channel: ChannelSummary) : ChannelListAction

    data class MessageNew(val message: Message, val currentUserId: String) : ChannelListAction

    data class MessageUpdated(
        val channelId: String,
        val messageId: Long,
        val content: String,
        val metadata: JsonObject,
        val updatedAt: String,
    ) : ChannelListAction

    data class MessageDeleted(val channelId: String, val messageId: Long) : ChannelListAction

    data class ReadUpdated(
        val channelId: String,
        val userId: String,
        val lastReadMsgId: Long,
        val currentUserId: String,
    ) : ChannelListAction

    data class Capabilities(val channelId: String, val capabilities: List<String>) :
        ChannelListAction

    data class ParticipantJoined(val channelId: String, val participant: Participant) :
        ChannelListAction

    data class ParticipantUpdated(val channelId: String, val participant: Participant) :
        ChannelListAction

    data class ParticipantLeft(
        val channelId: String,
        val userId: String,
        val currentUserId: String,
    ) : ChannelListAction

    data class Remove(val channelId: String) : ChannelListAction

    data object Reset : ChannelListAction
}

private fun trimmedNonEmpty(value: String?): String? = value?.trim()?.takeIf { it.isNotEmpty() }

/**
 * Canonical cross-SDK display title for a channel row:
 * 1. `metadata.name` (trimmed non-empty)
 * 2. `metadata.title` (trimmed non-empty)
 * 3. Comma-joined display names of active participants other than [currentUserId] (up to 3, with `
 *    +N` suffix for additional peers)
 * 4. [fallback] (default `"Channel"`). Never interprets opaque `channel.type`.
 */
fun resolveChannelTitle(
    metadata: JsonObject,
    participants: List<Participant>,
    participantCount: Int = participants.size,
    currentUserId: String? = null,
    resolveName: ((String) -> String?)? = null,
    fallback: String = "Channel",
): String {
    val fromName =
        (metadata["name"] as? JsonPrimitive)
            ?.takeIf { it.isString }
            ?.content
            ?.let(::trimmedNonEmpty)
    if (fromName != null) return fromName
    val fromTitle =
        (metadata["title"] as? JsonPrimitive)
            ?.takeIf { it.isString }
            ?.content
            ?.let(::trimmedNonEmpty)
    if (fromTitle != null) return fromTitle

    val peers = participants.filter { it.userId != currentUserId }
    if (peers.isEmpty()) return fallback

    val shown =
        peers.take(MAX_TITLE_PEERS).map { p ->
            trimmedNonEmpty(resolveName?.invoke(p.userId))
                ?: trimmedNonEmpty(p.nickname)
                ?: p.userId
        }
    val totalPeers =
        maxOf(
            peers.size,
            maxOf(participantCount, participants.size) - if (currentUserId != null) 1 else 0,
        )
    val overflow = totalPeers - shown.size
    val joined = shown.joinToString(", ")
    return if (overflow > 0) "$joined +$overflow" else joined
}

/** Overload accepting a [ChannelSummary]. */
fun resolveChannelTitle(
    channel: ChannelSummary,
    currentUserId: String? = null,
    resolveName: ((String) -> String?)? = null,
    fallback: String = "Channel",
): String =
    resolveChannelTitle(
        metadata = channel.metadata,
        participants = channel.participants,
        participantCount = channel.participantCount,
        currentUserId = currentUserId,
        resolveName = resolveName,
        fallback = fallback,
    )

/**
 * Honest total-unread badge text for `GET /chat/v1/channels/unread`. Never shows `99+` when
 * [capped] is caused only by >1,000 channels with low observed unread counts: shows `"<n>+"` as a
 * truthful lower bound instead.
 */
fun formatUnreadTotalBadge(unreadMessages: Int, capped: Boolean): String? =
    when {
        unreadMessages <= 0 -> null
        unreadMessages > CHANNEL_UNREAD_CAP -> "${CHANNEL_UNREAD_CAP}+"
        capped -> "${unreadMessages}+"
        else -> unreadMessages.toString()
    }

/** Per-channel unread badge text (`1..99` or `99+`). */
fun formatChannelUnreadBadge(unreadCount: Int, unreadCountCapped: Boolean): String? =
    when {
        unreadCount <= 0 && !unreadCountCapped -> null
        unreadCountCapped || unreadCount > CHANNEL_UNREAD_CAP -> "${CHANNEL_UNREAD_CAP}+"
        else -> unreadCount.toString()
    }

private fun timestampMs(iso: String): Long {
    if (iso.isEmpty()) return Long.MIN_VALUE
    return runCatching { OffsetDateTime.parse(iso).toInstant().toEpochMilli() }
        .recoverCatching { Instant.parse(iso).toEpochMilli() }
        .getOrDefault(Long.MIN_VALUE)
}

/**
 * Descending inbox order matching `GET /chat/v1/channels`: parsed `lastActivityAt` instant DESC
 * (never textual offset), then `id DESC`.
 */
fun compareChannelSummaries(a: ChannelSummary, b: ChannelSummary): Int {
    if (a.lastActivityAt != b.lastActivityAt) {
        val msA = timestampMs(a.lastActivityAt)
        val msB = timestampMs(b.lastActivityAt)
        if (msA != msB) return if (msA > msB) -1 else 1
        // Equal instants (e.g. "+00:00" vs "Z") break ties strictly by id DESC, matching SQL.
    }
    if (a.id != b.id) {
        return if (a.id > b.id) -1 else 1
    }
    return 0
}

private fun sortChannels(channels: List<ChannelSummary>): List<ChannelSummary> =
    channels.sortedWith(::compareChannelSummaries)

/** Enforces monotonic `lastReadMsgId` when applying an authoritative server row. */
private fun withMonotonicRead(existing: ChannelSummary?, incoming: ChannelSummary): ChannelSummary {
    val existingRead = existing?.lastReadMsgId
    if (existingRead == null || existingRead == 0L) return incoming
    if (incoming.lastReadMsgId != null && incoming.lastReadMsgId >= existingRead) {
        return incoming
    }
    val caughtUp = incoming.lastMessage == null || existingRead >= incoming.lastMessage.id
    return incoming.copy(
        lastReadMsgId = existingRead,
        unreadCount = if (caughtUp) 0 else incoming.unreadCount,
        unreadCountCapped = if (caughtUp) false else incoming.unreadCountCapped,
    )
}

private fun mergeAppendedPageEntry(
    existing: ChannelSummary,
    incoming: ChannelSummary,
): ChannelSummary {
    val existingMsgId = existing.lastMessage?.id ?: 0L
    val incomingMsgId = incoming.lastMessage?.id ?: 0L
    if (compareChannelSummaries(existing, incoming) < 0 || existingMsgId > incomingMsgId) {
        return existing
    }
    return withMonotonicRead(existing, incoming)
}

private fun applyMessageNew(
    channels: List<ChannelSummary>,
    message: Message,
    currentUserId: String,
): List<ChannelSummary> {
    if (message.id <= 0L || message.isDeleted) return channels
    if (!isVisibleTo(message, currentUserId)) return channels
    val idx = channels.indexOfFirst { it.id == message.channelId }
    if (idx == -1) return channels
    val current = channels[idx]
    if (current.lastMessage?.id == message.id) return channels

    val isNewerLast = current.lastMessage == null || message.id > current.lastMessage.id
    val countsAsUnread =
        message.senderId != currentUserId &&
            message.type != "system" &&
            (current.lastReadMsgId == null || message.id > current.lastReadMsgId)

    if (!isNewerLast && !countsAsUnread) return channels

    var unreadCount = current.unreadCount
    var unreadCountCapped = current.unreadCountCapped
    if (countsAsUnread) {
        if (unreadCount >= CHANNEL_UNREAD_CAP) {
            unreadCount = CHANNEL_UNREAD_CAP
            unreadCountCapped = true
        } else {
            unreadCount += 1
        }
    }

    // Match SQL's COALESCE(lm.created_at, c.created_at) where lm is the highest-ID
    // non-deleted message.
    val lastActivityAt = if (isNewerLast) message.createdAt else current.lastActivityAt

    val updated =
        current.copy(
            lastMessage = if (isNewerLast) message else current.lastMessage,
            lastActivityAt = lastActivityAt,
            unreadCount = unreadCount,
            unreadCountCapped = unreadCountCapped,
        )
    val next = channels.toMutableList()
    next[idx] = updated
    return if (isNewerLast) sortChannels(next) else next
}

private fun applyParticipantUpsert(
    channels: List<ChannelSummary>,
    channelId: String,
    participant: Participant,
    allowInsert: Boolean,
): List<ChannelSummary> {
    val idx = channels.indexOfFirst { it.id == channelId }
    if (idx == -1) return channels
    val current = channels[idx]
    val existingIdx = current.participants.indexOfFirst { it.userId == participant.userId }
    if (existingIdx != -1) {
        val prev = current.participants[existingIdx]
        val merged =
            participant.copy(
                nickname = participant.nickname ?: prev.nickname,
                profileUrl = participant.profileUrl ?: prev.profileUrl,
            )
        val participants = current.participants.toMutableList()
        participants[existingIdx] = merged
        val next = channels.toMutableList()
        next[idx] = current.copy(participants = participants)
        return next
    }
    if (!allowInsert) return channels
    val previewComplete = current.participants.size == current.participantCount
    val participants =
        if (current.participants.size < MAX_PREVIEW_PARTICIPANTS) {
            current.participants + participant
        } else {
            current.participants
        }
    val next = channels.toMutableList()
    next[idx] =
        current.copy(
            participants = participants,
            participantCount =
                if (previewComplete) current.participantCount + 1 else current.participantCount,
        )
    return next
}

/**
 * Pure, cross-SDK state transition for an end-user channel list. Verified by shared conformance
 * fixtures across TypeScript, Swift, and Kotlin.
 */
fun channelListReducer(
    channels: List<ChannelSummary>,
    action: ChannelListAction,
): List<ChannelSummary> =
    when (action) {
        ChannelListAction.Reset -> if (channels.isEmpty()) channels else emptyList()

        is ChannelListAction.Replace -> {
            val seen = LinkedHashMap<String, ChannelSummary>(action.channels.size)
            for (ch in action.channels) {
                if (!seen.containsKey(ch.id)) seen[ch.id] = ch
            }
            sortChannels(seen.values.toList())
        }

        is ChannelListAction.ReconcilePage -> {
            val byId = LinkedHashMap<String, ChannelSummary>(channels.size + action.channels.size)
            for (ch in channels) byId[ch.id] = ch
            for (incoming in action.channels) {
                byId[incoming.id] = withMonotonicRead(byId[incoming.id], incoming)
            }
            sortChannels(byId.values.toList())
        }

        is ChannelListAction.AppendPage -> {
            if (action.channels.isEmpty()) {
                channels
            } else {
                val byId =
                    LinkedHashMap<String, ChannelSummary>(channels.size + action.channels.size)
                for (ch in channels) byId[ch.id] = ch
                for (ch in action.channels) {
                    val prev = byId[ch.id]
                    byId[ch.id] = if (prev != null) mergeAppendedPageEntry(prev, ch) else ch
                }
                sortChannels(byId.values.toList())
            }
        }

        is ChannelListAction.Upsert -> {
            val next =
                channels.filterTo(ArrayList(channels.size + 1)) { it.id != action.channel.id }
            next.add(action.channel)
            sortChannels(next)
        }

        is ChannelListAction.Remove -> {
            if (channels.none { it.id == action.channelId }) channels
            else channels.filter { it.id != action.channelId }
        }

        is ChannelListAction.MessageNew ->
            applyMessageNew(channels, action.message, action.currentUserId)

        is ChannelListAction.MessageUpdated -> {
            val idx = channels.indexOfFirst { it.id == action.channelId }
            if (idx == -1) {
                channels
            } else {
                val current = channels[idx]
                val last = current.lastMessage
                if (
                    last == null ||
                        last.id != action.messageId ||
                        timestampMs(action.updatedAt) < timestampMs(last.updatedAt)
                ) {
                    channels
                } else {
                    val next = channels.toMutableList()
                    next[idx] =
                        current.copy(
                            lastMessage =
                                last.copy(
                                    content = action.content,
                                    metadata = action.metadata,
                                    updatedAt = action.updatedAt,
                                )
                        )
                    next
                }
            }
        }

        is ChannelListAction.MessageDeleted -> {
            val idx = channels.indexOfFirst { it.id == action.channelId }
            if (idx == -1) {
                channels
            } else {
                val current = channels[idx]
                val last = current.lastMessage
                if (last == null || last.id != action.messageId || last.isDeleted) {
                    channels
                } else {
                    val next = channels.toMutableList()
                    next[idx] =
                        current.copy(lastMessage = last.copy(isDeleted = true, content = ""))
                    next
                }
            }
        }

        is ChannelListAction.ReadUpdated -> {
            if (action.userId != action.currentUserId) {
                channels
            } else {
                val idx = channels.indexOfFirst { it.id == action.channelId }
                if (idx == -1) {
                    channels
                } else {
                    val current = channels[idx]
                    if (
                        current.lastReadMsgId != null &&
                            action.lastReadMsgId <= current.lastReadMsgId
                    ) {
                        channels
                    } else {
                        val caughtUp =
                            current.lastMessage == null ||
                                action.lastReadMsgId >= current.lastMessage.id
                        val next = channels.toMutableList()
                        next[idx] =
                            current.copy(
                                lastReadMsgId = action.lastReadMsgId,
                                unreadCount = if (caughtUp) 0 else current.unreadCount,
                                unreadCountCapped =
                                    if (caughtUp) false else current.unreadCountCapped,
                            )
                        next
                    }
                }
            }
        }

        is ChannelListAction.Capabilities -> {
            val idx = channels.indexOfFirst { it.id == action.channelId }
            if (idx == -1) {
                channels
            } else if ("channel.read" !in action.capabilities) {
                channels.filter { it.id != action.channelId }
            } else {
                val next = channels.toMutableList()
                next[idx] = channels[idx].copy(myCapabilities = action.capabilities.toList())
                next
            }
        }

        is ChannelListAction.ParticipantJoined ->
            applyParticipantUpsert(
                channels,
                action.channelId,
                action.participant,
                allowInsert = true,
            )

        is ChannelListAction.ParticipantUpdated ->
            applyParticipantUpsert(
                channels,
                action.channelId,
                action.participant,
                allowInsert = false,
            )

        is ChannelListAction.ParticipantLeft -> {
            if (action.userId == action.currentUserId) {
                if (channels.none { it.id == action.channelId }) channels
                else channels.filter { it.id != action.channelId }
            } else {
                val idx = channels.indexOfFirst { it.id == action.channelId }
                if (idx == -1) {
                    channels
                } else {
                    val current = channels[idx]
                    if (current.participants.none { it.userId == action.userId }) {
                        channels
                    } else {
                        val next = channels.toMutableList()
                        next[idx] =
                            current.copy(
                                participants =
                                    current.participants.filter { it.userId != action.userId },
                                participantCount = maxOf(0, current.participantCount - 1),
                            )
                        next
                    }
                }
            }
        }
    }
