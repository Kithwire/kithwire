package io.github.kithwire.uikit

import org.junit.Assert.assertEquals
import org.junit.Test

/** Cases of core web-url.test.ts: the host shown is the host a browser opens. */
class WebUrlTest {
    @Test
    fun hostsAreCanonicalOrRefused() {
        val cases =
            mapOf(
                "https://Example.COM/path" to "example.com",
                "http://example.com:80/" to "example.com",
                "https://example.com:8443" to "example.com:8443",
                "https://1.2.3.4/" to "1.2.3.4",
                "https://[2001:DB8:0:0:0:0:0:1]/" to "[2001:db8::1]",
                "https://example.com./" to "example.com.",
                "https://127.1/" to null,
                "https://0x7f.0.0.1/" to null,
                "https://a.b.256/" to null,
                "https://example.com:70000/" to null,
                "https://user:pw@example.com/" to null,
                "https://exa mple.com/" to null,
                "ftp://example.com/" to null,
                "https:///path" to null,
            )
        assertEquals(cases, cases.mapValues { WebUrl.parse(it.key)?.host })
    }
}
