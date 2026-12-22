package io.github.kithwire.chat

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private const val KITHWIRE_KEY_PREFIX = "kithwire_"
private const val QUEUE_KEY_PREFIX = "kithwire_queue_"

/**
 * The name in storage of one identity: one user of one Application on one gateway. The same name
 * the TypeScript SDK gives it, so the stored format is shared. JSON keeps the parts apart whatever
 * characters they contain, and no scope is the beginning of another. The gateway is named by its
 * canonical root ([canonicalGatewayUrl]), so every spelling of one gateway names one scope.
 */
fun storageScope(gatewayUrl: String, applicationId: String?, userId: String): String =
    JsonArray(
            listOf(
                JsonPrimitive(canonicalGatewayUrl(gatewayUrl)),
                applicationId?.let(::JsonPrimitive) ?: JsonNull,
                JsonPrimitive(userId),
            )
        )
        .toString()

/** What every key of [scope]'s queued sends begins with. */
internal fun queueKeyPrefix(scope: String) = "$QUEUE_KEY_PREFIX$scope:"

/** Whether [key] holds a queued send of some identity. */
internal fun isQueueEntryKey(key: String) = key.startsWith("$QUEUE_KEY_PREFIX[")

/**
 * The key of a send among one user's: the gateway deduplicates on (channel, sender,
 * `client_msg_id`), so one `client_msg_id` used in two channels is two sends.
 */
internal fun sendKey(channelId: String, clientMsgId: String) =
    JsonArray(listOf(JsonPrimitive(channelId), JsonPrimitive(clientMsgId))).toString()

internal fun sendKeyOf(frame: JsonObject) =
    sendKey(frame.str("channel_id"), frame.str("client_msg_id"))

/**
 * Removes what Kithwire persisted that belongs to no identity: the session record and cached
 * messages. Queued sends stay; each is its sender's. A key that fails is passed to [failed] and the
 * rest still go.
 */
internal fun clearKithwireStorage(storage: CacheStorage, failed: (Exception) -> Unit) {
    val keys =
        try {
            storage.getAllKeys()
        } catch (e: Exception) {
            failed(e)
            return
        }
    keys
        .filter { it.startsWith(KITHWIRE_KEY_PREFIX) && !isQueueEntryKey(it) }
        .forEach {
            try {
                storage.removeItem(it)
            } catch (e: Exception) {
                failed(e)
            }
        }
}

/**
 * Removes every unanswered send stored for one identity, whichever client made it: the ones a
 * client would otherwise send when that identity connects next. For a host's logout; Kithwire never
 * calls it, because another client of the same identity may still be waiting to send them. Call it
 * after [KithwireChatClient.disconnect], with the client's base URL and
 * [ChatClientOptions.applicationId].
 */
fun clearStoredSends(
    storage: CacheStorage,
    gatewayUrl: String,
    applicationId: String?,
    userId: String,
) {
    val prefix = queueKeyPrefix(storageScope(gatewayUrl, applicationId, userId))
    storage.getAllKeys().filter { it.startsWith(prefix) }.forEach(storage::removeItem)
}
