package io.github.kithwire.chat

import kotlinx.serialization.json.JsonPrimitive

/**
 * The short answers an Agent offers with its Message, from `metadata.suggested_replies` (a list of
 * strings). Choosing one sends it as an ordinary text Message of the User who chose it.
 */
object SuggestedReplies {
    const val METADATA_KEY = "suggested_replies"
    const val MAX_REPLIES = 10

    /**
     * The replies to offer below a timeline. Only the newest of [messages] offers any, so an answer
     * (even one still being sent) takes them away. Its sender must be in [agentIds], the channel's
     * Agent participants: any member can write metadata. Entries that are not text, blank entries,
     * and repeats are left out.
     */
    fun of(messages: List<Message>, agentIds: Set<String>): List<String> {
        val newest = messages.lastOrNull() ?: return emptyList()
        if (newest.id <= 0 || newest.isDeleted || newest.senderId !in agentIds) return emptyList()
        return newest.metadata
            .array(METADATA_KEY)
            .mapNotNull { (it as? JsonPrimitive)?.takeIf { value -> value.isString }?.content }
            .map(String::trim)
            .filter(String::isNotEmpty)
            .distinct()
            .take(MAX_REPLIES)
    }
}
