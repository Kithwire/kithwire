package io.github.kithwire.chat

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject

/**
 * What an Agent's message shows besides its text: its reasoning, its activity, and whether it is
 * still streaming. Whether a sender is an Agent comes from its channel participant record
 * ([Participant.isAgent]); a message's own `metadata.agent`, which any member can set, never makes
 * one.
 */
data class AgentExtras(
    val reasoning: String?,
    /** Activity items, each `{id, label, status, tool_call_id?}`, as the Agent listed them. */
    val activity: List<JsonObject>,
    val streaming: Boolean,
) {
    companion object {
        /**
         * The card registry keys of the Agent renderers. They render an Agent participant's extras
         * only: a custom message whose `custom_type` names one is never rendered by it.
         */
        val RENDERER_KEYS = setOf("agent.reasoning", "agent.activity")

        /**
         * The extras of [message]: from its live Stream while it is a placeholder, or from
         * `metadata.reasoning` / `metadata.activity` of a persisted message. Null unless
         * [senderIsAgent], or when a persisted message carries neither.
         */
        fun of(message: Message, senderIsAgent: Boolean): AgentExtras? {
            if (!senderIsAgent) return null
            val stream = message.metadata["stream"] as? JsonObject
            if (stream != null && message.id == 0L) {
                return AgentExtras(reasoning(stream), activity(stream), streaming = true)
            }
            val reasoning = reasoning(message.metadata)
            val activity = activity(message.metadata)
            if (reasoning == null && activity.isEmpty()) return null
            return AgentExtras(reasoning, activity, streaming = false)
        }

        private fun reasoning(source: JsonObject) = source.str("reasoning").ifEmpty { null }

        /** The items when every one is a valid activity item, as the Agent sent them; else none. */
        private fun activity(source: JsonObject): List<JsonObject> =
            (source["activity"] as? JsonArray)
                ?.let { StreamActivity.parse(it.toString()) }
                ?.map { it as JsonObject }
                .orEmpty()
    }
}
