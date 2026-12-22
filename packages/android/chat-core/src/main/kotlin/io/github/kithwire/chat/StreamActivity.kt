package io.github.kithwire.chat

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/** The text of an `activity` Stream: a JSON array of `{id, label, status, tool_call_id?}`. */
internal object StreamActivity {
    private val statuses = setOf("pending", "running", "done", "error")

    /** The parsed items, or null unless the text is a valid activity list (docs/protocol.md). */
    fun parse(text: String): JsonArray? {
        val items = runCatching { kithwireJson.parseToJsonElement(text) }.getOrNull() as? JsonArray
        return items?.takeIf { it.size <= ProtocolLimits.ACTIVITY_MAX_ITEMS && it.all(::isItem) }
    }

    private fun isItem(item: JsonElement) =
        item is JsonObject &&
            item.str("id").isNotEmpty() &&
            item.str("label").isNotEmpty() &&
            item.str("status") in statuses
}
