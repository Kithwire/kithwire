package io.github.kithwire.chat

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * [text] as a whole number within ±(2^53 − 1), the integers every SDK's storage (JSON read by
 * JavaScript too) represents exactly; null for anything else, which is not a value Kithwire stored.
 */
internal fun safeInteger(text: String): Long? =
    text.toLongOrNull()?.takeIf { it in -MAX_SAFE_INTEGER..MAX_SAFE_INTEGER }

private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L

/** Whether what Kithwire persisted without an identity of its own (cached messages) may be used. */
internal enum class StoredSession {
    /** Nothing was recorded: no earlier session to reuse. */
    Absent,
    Reusable,
    /** It belongs to another identity, is older than the stale threshold or cannot be read. */
    Discard,
}

/**
 * The `kithwire_meta` record (the key and shape the TS SDK uses): which identity ([storageScope])
 * last synced through this storage, and when. It governs what carries no identity of its own.
 */
internal object SessionRecord {
    private const val KEY = "kithwire_meta"

    fun classify(storage: CacheStorage, scope: String, now: Long, staleAfterMs: Long) =
        when (val raw = storage.getItem(KEY)) {
            null -> StoredSession.Absent
            else -> {
                val meta = runCatching { kithwireJson.parseToJsonElement(raw) }.getOrNull()
                val savedAt = ((meta as? JsonObject)?.get("lastSyncTimestamp") as? JsonPrimitive)
                val owner = (meta as? JsonObject)?.get("scope") as? JsonPrimitive
                val reusable =
                    owner?.isString == true &&
                        owner.content == scope &&
                        savedAt?.isString == false &&
                        safeInteger(savedAt.content)?.let { now - it <= staleAfterMs } == true
                if (reusable) StoredSession.Reusable else StoredSession.Discard
            }
        }

    fun write(storage: CacheStorage, scope: String, now: Long) =
        storage.setItem(KEY, obj("lastSyncTimestamp" to now, "scope" to scope).toString())
}
