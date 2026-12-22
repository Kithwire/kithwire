package io.github.kithwire.uikit

/**
 * An absolute http(s) URL whose host every parser agrees on; [host] is lowercase with any
 * non-default port, as the browser or OS that opens [href] reports it. A port of core
 * url/web-url.ts (parseWebUrl): the host a user is shown must be the host that opens.
 */
internal data class WebUrl(val href: String, val host: String) {
    companion object {
        // Whitespace, control characters and backslashes make parsers disagree on the host.
        private val ambiguous = Regex("[\\s\\\\\\u0000-\\u001f\\u007f]")
        // The authority ends at the first /, ? or #; @ is excluded so userinfo is refused.
        private val httpUrl =
            Regex(
                "^(https?)://([^/?#@]+)(?:[/?#].*)?$",
                setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL),
            )
        // ASCII hosts only: a Unicode label is opened as punycode, not as shown.
        private val hostAndPort =
            Regex(
                "^(\\[[0-9a-f:]+\\]|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\\.?)(?::(\\d{1,5}))?$",
                RegexOption.IGNORE_CASE,
            )
        // A host whose last label is a number opens as IPv4 (0x7f.1, 2130706433 and 127.1 all
        // open 127.0.0.1), so only the dotted quad, shown as written, is accepted.
        private val numericLabel = Regex("^(?:\\d+|0x[0-9a-f]*)$", RegexOption.IGNORE_CASE)
        private val dottedQuad =
            Regex(
                "^(?:(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)\\.){3}(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)$"
            )
        private val ipv6Group = Regex("^[0-9a-f]{1,4}$", RegexOption.IGNORE_CASE)
        private val defaultPort = mapOf("http" to 80, "https" to 443)

        /** Null for anything but an unambiguous absolute http(s) URL. */
        fun parse(raw: String): WebUrl? {
            if (ambiguous.containsMatchIn(raw)) return null
            val url = httpUrl.matchEntire(raw) ?: return null
            val scheme = url.groupValues[1].lowercase()
            val parts = hostAndPort.matchEntire(url.groupValues[2]) ?: return null
            val host = canonicalHost(parts.groupValues[1]) ?: return null
            val port = parts.groupValues[2].takeIf { it.isNotEmpty() }?.toInt()
            if (port != null && port > 65535) return null
            val explicitPort = if (port == null || port == defaultPort[scheme]) "" else ":$port"
            return WebUrl(raw, host + explicitPort)
        }

        private fun canonicalHost(host: String): String? {
            if (host.startsWith("[")) return canonicalIpv6(host.substring(1, host.length - 1))
            val labels = host.lowercase().split(".")
            val last =
                if (labels.last().isEmpty()) labels.getOrNull(labels.size - 2) else labels.last()
            if (last != null && numericLabel.matches(last))
                return if (dottedQuad.matches(host)) host else null
            return host.lowercase()
        }

        /** The browser's IPv6 form: lowercase, no leading zeros, first longest zero run as ::. */
        private fun canonicalIpv6(address: String): String? {
            val halves = address.split("::")
            if (halves.size > 2) return null
            val groups = halves.map { if (it.isEmpty()) emptyList() else it.split(":") }
            val written = groups.flatten()
            if (!written.all(ipv6Group::matches)) return null
            val missing = 8 - written.size
            if (if (halves.size == 2) missing < 1 else missing != 0) return null
            val pieces =
                (groups[0] +
                        List(if (halves.size == 2) missing else 0) { "0" } +
                        groups.getOrElse(1) { emptyList() })
                    .map { it.toInt(16) }
            return "[${serializeIpv6(pieces)}]"
        }

        private fun serializeIpv6(pieces: List<Int>): String {
            var compress = -1
            var bestLength = 1
            for (start in pieces.indices) {
                var length = 0
                while (start + length < pieces.size && pieces[start + length] == 0) length++
                if (length > bestLength) {
                    compress = start
                    bestLength = length
                }
            }
            val output = StringBuilder()
            var skipping = false
            pieces.forEachIndexed { index, piece ->
                if (skipping && piece == 0) return@forEachIndexed
                skipping = false
                if (index == compress) {
                    output.append(if (index == 0) "::" else ":")
                    skipping = true
                    return@forEachIndexed
                }
                output.append(piece.toString(16))
                if (index != pieces.size - 1) output.append(":")
            }
            return output.toString()
        }
    }
}
