package io.github.kithwire.chat

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull

/**
 * What a push from Kithwire says (docs/push-notifications.md). Show [title] and [body] as they are;
 * without a [channelId] it is an Operator's test.
 */
data class KithwirePush(
    /** `message.new`, `test`, or a type from a newer gateway. */
    val type: String,
    val applicationId: String,
    /** Who it is for. Show nothing while someone else is signed in. */
    val userId: String,
    val title: String,
    /** Empty when the Application's notifications carry no content. */
    val body: String,
    val channelId: String? = null,
    val messageId: Long? = null,
    val senderId: String? = null,
) {
    companion object {
        const val DATA_KEY = "kithwire"

        /**
         * Reads `RemoteMessage.data`; null when the push is not Kithwire's, so an app that gets
         * pushes from elsewhere too can hand it all of them.
         */
        fun from(data: Map<String, String>): KithwirePush? {
            val raw = data[DATA_KEY] ?: return null
            val wire =
                runCatching { kithwireJson.parseToJsonElement(raw) }.getOrNull() as? JsonObject
                    ?: return null
            return KithwirePush(
                type = wire["type"].text() ?: return null,
                applicationId = wire["application_id"].text() ?: return null,
                userId = wire["user_id"].text() ?: return null,
                title = wire["title"].text() ?: return null,
                body = wire["body"].text().orEmpty(),
                channelId = wire["channel_id"].text(),
                messageId =
                    (wire["message_id"] as? JsonPrimitive)
                        ?.takeIf { !it.isString }
                        ?.longOrNull
                        ?.takeIf { it > 0 },
                senderId = wire["sender_id"].text(),
            )
        }

        private fun JsonElement?.text(): String? =
            (this as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotEmpty() }
    }
}
