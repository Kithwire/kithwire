package io.github.kithwire.chat

import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * Frames waiting for their acknowledgement by `ref`, each with a timeout armed while connected.
 * [settled] runs for every entry that completes, so a settled send can leave the durable queue.
 */
internal class PendingAcks(
    private val scope: CoroutineScope,
    private val timeoutMs: Long,
    private val settled: (JsonObject) -> Unit,
) {
    private class Entry(val frame: JsonObject, val result: CompletableDeferred<JsonElement>) {
        var timeout: Job? = null
    }

    private val entries = ConcurrentHashMap<String, Entry>()

    val refs: Set<String>
        get() = entries.keys.toSet()

    fun add(frame: JsonObject): CompletableDeferred<JsonElement> =
        CompletableDeferred<JsonElement>().also { entries[frame.str("ref")] = Entry(frame, it) }

    fun frame(ref: String): JsonObject? = entries[ref]?.frame

    fun arm(ref: String) {
        val entry = entries[ref] ?: return
        entry.timeout?.cancel()
        entry.timeout =
            scope.launch {
                delay(timeoutMs)
                finish(ref, Result.failure(KithwireException(0, "Acknowledgement timed out")))
            }
    }

    fun armAll() = refs.forEach(::arm)

    fun finish(ref: String, result: Result<JsonElement>) {
        val entry = entries.remove(ref) ?: return
        entry.timeout?.cancel()
        settled(entry.frame)
        result.fold(entry.result::complete, entry.result::completeExceptionally)
    }

    fun finishWhere(result: Result<JsonElement>, matches: (JsonObject) -> Boolean) =
        entries.filterValues { matches(it.frame) }.keys.forEach { finish(it, result) }

    /**
     * Fails every entry with [error] without settling it: what happens to the durable copies of the
     * sends is the session's decision (the queue gives up only its own).
     */
    fun rejectAll(error: Throwable) {
        val all = entries.values.toList()
        entries.clear()
        all.forEach {
            it.timeout?.cancel()
            it.result.completeExceptionally(error)
        }
    }

    /** Timers stop; sends wait for the next connection and every other request fails. */
    fun connectionLost() {
        entries.values.forEach { it.timeout?.cancel() }
        finishWhere(Result.failure(KithwireException(0, "Connection lost"))) {
            it.str("type") != "message.send"
        }
    }

    /** Drops a request its caller gave up on, without settling it. */
    fun abandon(ref: String) {
        entries.remove(ref)?.timeout?.cancel()
    }

    fun cancelAll() {
        entries.values.forEach { it.result.cancel() }
        entries.clear()
    }
}
