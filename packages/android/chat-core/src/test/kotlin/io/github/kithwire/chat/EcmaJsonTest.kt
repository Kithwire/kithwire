package io.github.kithwire.chat

import org.junit.Assert.assertEquals
import org.junit.Test

class EcmaJsonTest {
    @Test
    fun numbersAreWrittenAsJavaScriptWritesThem() {
        // JSON text -> what JSON.stringify(JSON.parse(text)) writes, from node.
        listOf(
                "1.0" to "1",
                "-0.0" to "0",
                "12.50" to "12.5",
                "1e20" to "100000000000000000000",
                "1e21" to "1e+21",
                "123456789012345678901234" to "1.2345678901234569e+23",
                "0.000001" to "0.000001",
                "1e-7" to "1e-7",
                "1.5e-7" to "1.5e-7",
                "0.1" to "0.1",
                "100" to "100",
                "-3.25e2" to "-325",
                "9007199254740993" to "9007199254740992",
                "5e-324" to "5e-324",
                "1.7976931348623157e308" to "1.7976931348623157e+308",
                "1e400" to "null",
            )
            .forEach { (literal, written) ->
                assertEquals(literal, written, EcmaJson.number(literal))
            }
    }

    @Test
    fun stringsAreEscapedAsJavaScriptEscapesThem() {
        val parsed = kithwireJson.parseToJsonElement("""{"a\u0001":"\"\\\b\f\n\r\t/é😀\ud800"}""")
        assertEquals("""{"a\u0001":"\"\\\b\f\n\r\t/é😀\ud800"}""", EcmaJson.stringify(parsed))
    }

    @Test
    fun metadataIsMeasuredAsTheGatewayMeasuresIt() {
        val ones = kithwireJson.parseToJsonElement((1..3000).joinToString(",", "[", "]") { "1.0" })
        assertEquals(6001, EcmaJson.utf8Bytes(ones))
        val large = kithwireJson.parseToJsonElement((1..600).joinToString(",", "[", "]") { "1e20" })
        assertEquals(13201, EcmaJson.utf8Bytes(large))
    }
}
