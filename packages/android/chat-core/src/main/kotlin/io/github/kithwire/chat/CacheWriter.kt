package io.github.kithwire.chat

import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * Coalesces cache writes for live frames: a channel is written once the frames already queued on
 * the client's single-threaded [scope] are handled, so a burst of messages costs one write.
 */
internal class CacheWriter(private val scope: CoroutineScope, private val write: (String) -> Unit) {
    private val pending = ConcurrentHashMap.newKeySet<String>()

    fun schedule(channel: String) {
        if (pending.add(channel)) scope.launch { if (pending.remove(channel)) write(channel) }
    }

    /** Writes every scheduled channel now; for shutdown. */
    fun flush() = pending.toList().forEach { if (pending.remove(it)) write(it) }

    /** Forgets scheduled writes, for when the cache has been cleared. */
    fun discard() = pending.clear()
}
