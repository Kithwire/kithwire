package io.github.kithwire.chat

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class NativePolicyTest {
    private val complete =
        PolicyKey.entries.joinToString(",", "{\"uploadExtensions\":[\"pdf\"],", "}") {
            "\"${it.wire}\":7"
        }

    @Test
    fun generatedPolicyResolvesEveryKey() {
        PolicyKey.entries.forEach { assertEquals(true, NativePolicy.current.number(it) > 0) }
        assertEquals(true, "pdf" in NativePolicy.current.uploadExtensions)
    }

    @Test
    fun policyMissingOrMistypingAKeyFailsToLoad() {
        assertEquals(7L, NativePolicy.parse(complete).number(PolicyKey.StreamRateLimit))
        for (broken in
            listOf(
                complete.replace("\"streamRateLimit\":7", "\"streamRatelimit\":7"),
                complete.replace("\"fileBytes\":7", "\"fileBytes\":\"7\""),
                complete.replace("\"videoBytes\":7", "\"videoBytes\":0"),
                complete.replace("[\"pdf\"]", "[1]"),
            )) {
            assertThrows(broken, IllegalStateException::class.java) { NativePolicy.parse(broken) }
        }
    }
}
