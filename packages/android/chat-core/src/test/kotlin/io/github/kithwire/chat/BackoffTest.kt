package io.github.kithwire.chat

import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BackoffTest {
    @Test
    fun ceilingStartsAtTheBaseDoublesAndStopsAtTheCap() {
        val backoff = unjitteredBackoff(1000)
        assertEquals(
            listOf(1000L, 2000, 4000, 8000, 16000, 30000, 30000),
            List(7) { backoff.next() },
        )
        backoff.reset()
        assertEquals(1000L, backoff.next())
    }

    @Test
    fun waitsAreSpreadBetweenZeroAndTheCeiling() {
        val waits = List(200) { Backoff(1000, 30000, Random(it)).next() }
        assertTrue(waits.all { it in 0..1000 })
        assertNotEquals(1, waits.toSet().size)
        assertTrue(waits.any { it < 500 } && waits.any { it >= 500 })
    }
}
