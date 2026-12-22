package io.github.kithwire.chat

import kotlin.random.Random

/**
 * Exponential backoff with full jitter: each wait is uniform between zero and a ceiling that starts
 * at [baseMs], doubles per attempt and stops at [maxMs] (docs/protocol.md), so clients dropped
 * together do not reconnect together.
 */
internal class Backoff(
    private val baseMs: Long,
    private val maxMs: Long = 30000,
    private val random: Random = Random.Default,
) {
    private var ceiling = baseMs

    fun next(): Long {
        val wait = random.nextLong(ceiling + 1)
        ceiling = minOf(ceiling * 2, maxMs)
        return wait
    }

    fun reset() {
        ceiling = baseMs
    }
}
