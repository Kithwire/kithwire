package io.github.kithwire.chat

import java.io.IOException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody

suspend fun Call.await(): Response = suspendCancellableCoroutine { continuation ->
    continuation.invokeOnCancellation { cancel() }
    enqueue(
        object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (continuation.isActive) continuation.resumeWithException(e)
            }

            override fun onResponse(call: Call, response: Response) {
                if (continuation.isActive) continuation.resume(response) else response.close()
            }
        }
    )
}

private val syncCloseReason =
    Regex("sync:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})")

internal fun recoveryChannel(reason: String): String? =
    syncCloseReason.matchEntire(reason)?.groupValues?.get(1)

class HttpClient(
    val baseUrl: String,
    val client: OkHttpClient,
    /**
     * Throw KithwireException(4001, ...) for rejected authentication; propagate transient failures
     * unchanged.
     */
    val tokenProvider: suspend () -> String,
) {
    var onUnauthorized: suspend () -> Unit = {}
    internal var authenticationEpoch: () -> Long = { 0L }
    internal var onUnauthorizedForEpoch: (suspend (Long) -> Boolean)? = null
    /**
     * Changes when the signed-in identity does. A request started under an older epoch is not
     * transmitted, and its answer (or failure) is not delivered: it fails with
     * [RequestSupersededException].
     */
    internal var identityEpoch: () -> Long = { 0L }
    /** True while the session is refused for good: requests fail at once, the gateway unasked. */
    internal var refused: () -> Boolean = { false }

    /** Throws unless the identity that made the request is still the signed-in one. */
    private fun assertCurrent(identity: Long) {
        if (identity != identityEpoch()) throw RequestSupersededException()
    }

    private suspend fun notifyUnauthorized(epoch: Long) {
        currentCoroutineContext().ensureActive()
        if (epoch != authenticationEpoch()) return
        if (onUnauthorizedForEpoch?.invoke(epoch) != false) onUnauthorized()
    }

    suspend fun request(
        method: String,
        path: String,
        body: JsonObject? = null,
        query: Map<String, String> = emptyMap(),
        refreshed: Boolean = false,
    ): JsonElement = request(method, path.split('/'), body, query, refreshed)

    /** Each of [segments] is one path segment, percent-encoded as a whole (including "/"). */
    internal suspend fun request(
        method: String,
        segments: List<String>,
        body: JsonObject? = null,
        query: Map<String, String> = emptyMap(),
        refreshed: Boolean = false,
        identity: Long = identityEpoch(),
    ): JsonElement =
        requestAttempt(method, segments, body, query, refreshed, authenticationEpoch(), identity)

    /** A request made for the identity of [identity], which fails once another is signed in. */
    internal suspend fun requestAs(
        identity: Long,
        method: String,
        path: String,
        body: JsonObject? = null,
    ): JsonElement = request(method, path.split('/'), body, identity = identity)

    /** Throws [RequestSupersededException] unless [identity] is still the signed-in identity's. */
    internal fun ensureCurrent(identity: Long) = assertCurrent(identity)

    suspend fun listChannels(params: ListChannelsParams = ListChannelsParams()): ChannelListPage {
        val query = buildMap {
            params.cursor?.takeIf { it.isNotEmpty() }?.let { put("cursor", it) }
            params.limit?.let { put("limit", it.toString()) }
            params.status?.takeIf { it.isNotEmpty() }?.let { put("status", it) }
            params.type?.takeIf { it.isNotEmpty() }?.let { put("type", it) }
        }
        return ChannelListPage.fromWire(request("GET", listOf("channels"), query = query))
    }

    suspend fun getUnreadSummary(
        params: UnreadSummaryParams = UnreadSummaryParams()
    ): UnreadSummary {
        val query = buildMap {
            params.status?.takeIf { it.isNotEmpty() }?.let { put("status", it) }
            params.type?.takeIf { it.isNotEmpty() }?.let { put("type", it) }
        }
        return UnreadSummary.fromWire(request("GET", listOf("channels", "unread"), query = query))
    }

    private suspend fun requestAttempt(
        method: String,
        segments: List<String>,
        body: JsonObject?,
        query: Map<String, String>,
        refreshed: Boolean,
        epoch: Long,
        identity: Long,
    ): JsonElement {
        currentCoroutineContext().ensureActive()
        assertCurrent(identity)
        if (refused()) throw KithwireException(4001, "Authentication failed")
        val url = baseUrl.trimEnd('/').toHttpUrl().newBuilder()
        segments.forEach(url::addPathSegment)
        query.forEach { (k, v) -> url.addQueryParameter(k, v) }
        val data = body?.toString()?.toRequestBody("application/json".toMediaType())
        val token =
            try {
                tokenProvider()
            } catch (e: Throwable) {
                currentCoroutineContext().ensureActive()
                assertCurrent(identity)
                if (e !is KithwireException || e.code != 4001) throw e
                if (epoch != authenticationEpoch()) throw e
                notifyUnauthorized(epoch)
                throw e
            }
        currentCoroutineContext().ensureActive()
        // The token may by now be another user's: nothing is sent for the old one.
        assertCurrent(identity)
        val request =
            Request.Builder()
                .url(url.build())
                .header("Authorization", "Bearer ${token}")
                .method(method, data)
                .build()
        val call =
            try {
                client.newCall(request).await()
            } catch (e: IOException) {
                assertCurrent(identity)
                throw e
            }
        call.use { response ->
            val text =
                try {
                    withContext(Dispatchers.IO) { response.body?.string().orEmpty() }
                } catch (e: IOException) {
                    assertCurrent(identity)
                    throw e
                }
            assertCurrent(identity)
            val json =
                if (text.isBlank()) JsonNull
                else runCatching { kithwireJson.parseToJsonElement(text) }.getOrNull()
            if (response.code == 401) {
                currentCoroutineContext().ensureActive()
                response.close()
                if (epoch != authenticationEpoch())
                    throw KithwireException(4001, "Authentication failed")
                if (!refreshed) {
                    return requestAttempt(method, segments, body, query, true, epoch, identity)
                }
                notifyUnauthorized(epoch)
                throw KithwireException(4001, "Authentication failed")
            }
            if (response.isSuccessful)
                return json ?: throw KithwireException(5000, "Invalid JSON response", response.code)
            throw KithwireException(
                when (response.code) {
                    400,
                    422 -> 4000
                    401 -> 4001
                    403 -> 4003
                    404 -> 4004
                    409 -> 4090
                    429 -> 4029
                    else -> 5000
                },
                json?.str("error")?.ifEmpty { null } ?: "HTTP ${response.code}",
                response.code,
            )
        }
    }
}
