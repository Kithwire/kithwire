package io.github.kithwire.chat

/**
 * The spelling under which a gateway's data is stored, as the TypeScript SDK's
 * `canonicalGatewayUrl` gives it: for a gateway root, scheme and host in lower case, no default
 * port, no trailing slash, an IPv6 address in its canonical form, so
 * `HTTPS://Chat.Example.com:443/` names the same gateway as `https://chat.example.com`. Anything
 * else (a path, a query, credentials, another scheme, a host that is no name or address) is kept as
 * given, without its trailing slashes.
 */
internal fun canonicalGatewayUrl(url: String): String = GatewayUrl.root(url) ?: url.trimEnd('/')

private object GatewayUrl {
    private val urlParts =
        Regex("^([a-z][a-z0-9+.-]*)://([^/?#]*)([^?#]*)(\\?[^#]*)?(#.*)?$", RegexOption.IGNORE_CASE)
    /** A DNS name or IPv4 address: labels of letters, digits, `-` and `_`. */
    private val hostName =
        Regex("^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*\\.?$")
    private val numericLabel = Regex("^(\\d+|0x[0-9a-f]*)$")
    private val octet = Regex("^(0|[1-9]\\d{0,2})$")
    private val hexGroup = Regex("^[0-9a-f]{1,4}$")
    private val port = Regex("^\\d{1,5}$")
    private val defaultPorts = mapOf("http" to 80, "https" to 443)

    /** The canonical root, or null when [url] is not a gateway root. */
    fun root(url: String): String? {
        val parts = urlParts.matchEntire(url.trim()) ?: return null
        val (scheme, authority, path) = parts.destructured
        val protocol = scheme.lowercase()
        if (protocol != "http" && protocol != "https") return null
        if ('@' in authority) return null
        if (path.trimEnd('/').isNotEmpty()) return null
        if (parts.groups[4] != null || parts.groups[5] != null) return null
        return hostAndPort(authority, protocol)?.let { "$protocol://$it" }
    }

    private fun hostAndPort(authority: String, protocol: String): String? {
        val lower = authority.lowercase()
        val closing = lower.lastIndexOf(']')
        val portAt = lower.indexOf(':', closing + 1)
        val host = if (portAt < 0) lower else lower.substring(0, portAt)
        if (host.isEmpty()) return null
        val name =
            (if (host.startsWith("[") || closing >= 0) bracketed(host) else plainHost(host))
                ?: return null
        if (portAt < 0) return name
        val digits = lower.substring(portAt + 1)
        val number = if (port.matches(digits)) digits.toInt() else 0
        if (number !in 1..65_535) return null
        return if (number == defaultPorts[protocol]) name else "$name:$number"
    }

    private fun plainHost(host: String) = host.takeIf { hostName.matches(it) && !oddAddress(it) }

    /** A host whose last label is a number is an address; only four plain octets are accepted. */
    private fun oddAddress(host: String): Boolean {
        val labels = host.removeSuffix(".").split(".")
        if (!numericLabel.matches(labels.last())) return false
        return !(labels.size == 4 &&
            !host.endsWith(".") &&
            labels.all { octet.matches(it) && it.toInt() <= 255 })
    }

    private fun bracketed(host: String): String? {
        if (!host.startsWith("[") || !host.endsWith("]")) return null
        return canonicalIpv6(host.substring(1, host.length - 1))?.let { "[$it]" }
    }

    private fun ipv4Groups(text: String): List<Int>? {
        val octets = text.split(".")
        if (octets.size != 4) return null
        if (!octets.all { octet.matches(it) && it.toInt() <= 255 }) return null
        val (a, b, c, d) = octets.map(String::toInt)
        return listOf((a shl 8) or b, (c shl 8) or d)
    }

    private fun groupsOf(text: String, last: Boolean): List<Int>? {
        if (text.isEmpty()) return emptyList()
        val pieces = text.split(":")
        val groups = mutableListOf<Int>()
        pieces.forEachIndexed { index, piece ->
            when {
                last && index == pieces.size - 1 && '.' in piece ->
                    groups += ipv4Groups(piece) ?: return null
                hexGroup.matches(piece) -> groups += piece.toInt(16)
                else -> return null
            }
        }
        return groups
    }

    private fun parseIpv6(address: String): List<Int>? {
        val halves = address.split("::")
        if (halves.size > 2) return null
        if (halves.size == 1) return groupsOf(address, true)?.takeIf { it.size == 8 }
        val head = groupsOf(halves[0], false) ?: return null
        val tail = groupsOf(halves[1], true) ?: return null
        if (head.size + tail.size > 7) return null
        return head + List(8 - head.size - tail.size) { 0 } + tail
    }

    /** As a WHATWG URL parser writes it: lower-case hex, the first longest zero run as `::`. */
    private fun canonicalIpv6(address: String): String? {
        val groups = parseIpv6(address.lowercase()) ?: return null
        var bestStart = -1
        var bestLength = 0
        var start = -1
        for (i in 0..groups.size) {
            if (i < groups.size && groups[i] == 0) {
                if (start < 0) start = i
                continue
            }
            if (start >= 0 && i - start > bestLength && i - start > 1) {
                bestStart = start
                bestLength = i - start
            }
            start = -1
        }
        val hex = groups.map { it.toString(16) }
        if (bestStart < 0) return hex.joinToString(":")
        return hex.subList(0, bestStart).joinToString(":") +
            "::" +
            hex.subList(bestStart + bestLength, hex.size).joinToString(":")
    }
}
