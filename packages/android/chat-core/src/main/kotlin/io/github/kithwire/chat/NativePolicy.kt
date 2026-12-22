package io.github.kithwire.chat

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull

/** The numeric gateway limits in the generated policy.json; a typo cannot compile. */
internal enum class PolicyKey(val wire: String) {
    FileBytes("fileBytes"),
    VideoBytes("videoBytes"),
    MessageRateLimit("messageRateLimit"),
    MessageRateWindowMs("messageRateWindowMs"),
    StreamRateLimit("streamRateLimit"),
    StreamRateWindowMs("streamRateWindowMs"),
    StreamTextMax("streamTextMax"),
    StreamReasoningMax("streamReasoningMax"),
}

/** Gateway policy, generated from the gateway by conformance:generate and checked in CI. */
internal class NativePolicy
private constructor(val uploadExtensions: Set<String>, private val numbers: Map<PolicyKey, Long>) {
    fun number(key: PolicyKey): Long = numbers.getValue(key)

    companion object {
        val current by lazy {
            parse(requireNotNull(NativePolicy::class.java.getResource("/policy.json")).readText())
        }

        /** Fails unless every [PolicyKey] is a positive integer and the extensions are strings. */
        fun parse(text: String): NativePolicy {
            val values = kithwireJson.parseToJsonElement(text) as? JsonObject
            checkNotNull(values) { "Kithwire policy is not a JSON object" }
            val extensions =
                values.array("uploadExtensions").map {
                    checkNotNull(
                        (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.contentOrNull
                    ) {
                        "Kithwire policy upload extension is not a string"
                    }
                }
            val numbers =
                PolicyKey.entries.associateWith { key ->
                    val value = (values[key.wire] as? JsonPrimitive)?.takeIf { !it.isString }
                    checkNotNull(value?.longOrNull?.takeIf { it > 0 }) {
                        "Kithwire policy has no positive integer ${key.wire}"
                    }
                }
            return NativePolicy(extensions.toSet(), numbers)
        }
    }
}

/**
 * Wire limits the gateway enforces (packages/gateway/src/validation/schemas.ts) that policy.json
 * does not carry yet; move each into the generated policy once conformance:generate emits it.
 */
internal object ProtocolLimits {
    /** Longest message content in UTF-16 code units (`String.length`), as the gateway counts it. */
    const val CONTENT_MAX_UTF16_UNITS = 5000
    const val JSON_MAX_BYTES = 10240
    /** Deepest nesting of objects and arrays in `metadata`, as the gateway counts it. */
    const val JSON_MAX_DEPTH = 32
    /** The gateway's default `WS_MAX_PAYLOAD_BYTES`: past it the socket closes (1009). */
    const val FRAME_MAX_BYTES = 65536
    const val NAME_MAX_LENGTH = 64
    const val ACTIVITY_MAX_ITEMS = 20
    const val FILE_NAME_MAX_LENGTH = 255
}
