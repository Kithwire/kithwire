package io.github.kithwire.chat

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonElement

/**
 * Brings channels back after a gap: a channel the gateway hinted at (close 1011 `sync:<id>`) has
 * its latest page refreshed through a bounded snapshot, and every known channel catches up with
 * sync.request (docs/android-integration.md, "Recovery"). Runs on the client's single-threaded
 * [scope]; [epoch] advances whenever in-flight recovery work must stop.
 */
internal class RecoveryCoordinator(
    private val scope: CoroutineScope,
    private val http: HttpClient,
    private val transport: WebSocketTransport,
    private val lastSeen: MutableMap<String, Long>,
    private val collection: (String) -> MessageCollection,
    private val fetchAfter: suspend (channel: String, after: Long) -> MessagePage,
    private val commitPage: (String, MessagePage) -> Unit,
    private val saveCache: (String, List<Message>) -> Unit,
    private val reportError: (String?) -> Unit,
) {
    @Volatile
    var epoch = 0L
        private set

    internal var refreshTimeoutMs = 10000L
    internal var retryDelayMs = 1000L
    /** The waits between retries of a failed refresh; a test replaces their jitter. */
    internal var newRetryBackoff: () -> Backoff = { Backoff(retryDelayMs) }
    private val hinted = linkedSetOf<String>()
    private val latestAccepted = mutableSetOf<String>()
    private val syncAccepted = mutableSetOf<String>()
    private val syncCursors = mutableMapOf<String, Long>()
    /** The cursor each channel's latest sync.request asked from, on this connection. */
    private val requested = mutableMapOf<String, Long>()
    private val refreshJobs = mutableMapOf<String, Job>()
    private val syncJobs = mutableSetOf<Job>()
    private val pendingLatest = mutableMapOf<String, Deferred<JsonElement>>()
    private var latestOwner: Job? = null

    fun isLive(epoch: Long) =
        epoch == this.epoch && transport.state.value == ConnectionState.connected

    fun hint(channel: String) {
        hinted.add(channel)
        latestAccepted.remove(channel)
        syncAccepted.remove(channel)
        refreshJobs.remove(channel)?.cancel()
    }

    /** Stops in-flight recovery work; the hints stay for the next connection. */
    fun cancel() {
        epoch++
        refreshJobs.values.toList().forEach { it.cancel() }
        refreshJobs.clear()
        syncJobs.toList().forEach { it.cancel() }
        syncJobs.clear()
        latestAccepted.clear()
        syncAccepted.clear()
        syncCursors.clear()
        requested.clear()
    }

    /** Stops recovery work and forgets the hints, for an explicit disconnect or sign-out. */
    fun forget() {
        cancel()
        hinted.clear()
    }

    /**
     * On a new connection: starts refreshing hinted channels and returns the cursors (at most 100,
     * hinted channels first) sync.request asks from. A hinted channel with no cursor is synced from
     * its refreshed page instead.
     */
    fun onConnected(queuedChannels: List<String>): Map<String, Long> {
        val hints = hinted.toList()
        val cursors = hints.associateWith { lastSeen[it]?.takeIf { id -> id > 0 } }
        val unseen = hints.filter { cursors[it] == null }.toSet()
        val channels = lastSeen.toMutableMap()
        queuedChannels.forEach { channels.putIfAbsent(it, 0) }
        val ordered =
            (hints.filterNot { it in unseen } + channels.keys)
                .distinct()
                .filterNot { it in unseen }
                .take(100)
        ordered.filter { it in hinted }.forEach { syncCursors[it] = channels[it] ?: 0 }
        hints.forEach { refreshLatest(it, cursors[it]) }
        return ordered.associateWith { channels[it] ?: 0L }.also(requested::putAll)
    }

    /** After a sync.response page was applied: fetches the rest, then accepts the channel. */
    fun onSyncPage(channel: String, page: List<Message>, hasMore: Boolean) {
        val newest = page.maxOfOrNull { it.id }
        // A page that does not move past the cursor asked for would be asked for again.
        if (!hasMore || newest == null || newest <= (requested[channel] ?: 0L)) {
            if (channel in syncCursors) acceptSync(channel)
            return
        }
        val epoch = epoch
        val cursor = newest
        val job = scope.launch(start = CoroutineStart.LAZY) { catchUp(channel, cursor, epoch) }
        syncJobs.add(job)
        job.start()
    }

    private suspend fun catchUp(channel: String, from: Long, epoch: Long) {
        try {
            var cursor = from
            var more = true
            while (more) {
                if (!isLive(epoch)) return
                val next = fetchAfter(channel, cursor)
                currentCoroutineContext().ensureActive()
                if (!isLive(epoch)) return
                commitPage(channel, next)
                val newest = next.messages.maxOfOrNull { it.id }
                more = next.hasMore && newest != null && newest > cursor
                if (newest != null && newest > cursor) cursor = newest
            }
            if (epoch == this.epoch && channel in syncCursors) acceptSync(channel)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (epoch == this.epoch) reportError(e.message)
        } finally {
            syncJobs.remove(currentCoroutineContext()[Job])
        }
    }

    private fun acceptSync(channel: String) {
        syncAccepted.add(channel)
        retireIfRecovered(channel)
    }

    private fun retireIfRecovered(channel: String) {
        if (channel in latestAccepted && channel in syncAccepted) retire(channel)
    }

    private fun retire(channel: String) {
        hinted.remove(channel)
        latestAccepted.remove(channel)
        syncAccepted.remove(channel)
        syncCursors.remove(channel)
    }

    private enum class Attempt {
        Done,
        Retry,
    }

    private fun refreshLatest(channel: String, knownCursor: Long?) {
        val epoch = epoch
        val job =
            scope.launch(start = CoroutineStart.LAZY) {
                val owner = currentCoroutineContext()[Job]!!
                val backoff = newRetryBackoff()
                try {
                    while (isActive && isLive(epoch)) {
                        if (!awaitPreviousRequest(owner, epoch)) return@launch
                        if (attemptLatest(channel, knownCursor, epoch, owner) == Attempt.Done)
                            return@launch
                        delay(backoff.next())
                    }
                } finally {
                    if (latestOwner === owner) latestOwner = null
                    if (refreshJobs[channel] === currentCoroutineContext()[Job])
                        refreshJobs.remove(channel)
                }
            }
        refreshJobs[channel] = job
        job.start()
    }

    /**
     * A cancelled provider may ignore cancellation: waits until every earlier latest request
     * actually settled, across socket generations, then owns the next one. False once [epoch]
     * ended.
     */
    private suspend fun awaitPreviousRequest(owner: Job, epoch: Long): Boolean {
        while (
            pendingLatest.values.any { !it.isCompleted } ||
                (latestOwner != null && latestOwner !== owner)
        ) {
            delay(100)
            if (!isLive(epoch)) return false
        }
        latestOwner = owner
        pendingLatest.entries.removeAll { it.value.isCompleted }
        return true
    }

    private suspend fun attemptLatest(
        channel: String,
        knownCursor: Long?,
        epoch: Long,
        owner: Job,
    ): Attempt {
        val target = collection(channel)
        val request = latestRequest(channel)
        val snapshot = target.beginLatestRefresh { request.cancel() }
        try {
            request.start()
            val response = withTimeout(refreshTimeoutMs) { request.await() }
            currentCoroutineContext().ensureActive()
            if (!isLive(epoch)) return Attempt.Done
            if (snapshot.invalidated)
                throw CancellationException("Recovery snapshot exceeded its bound")
            acceptLatest(channel, knownCursor, MessagePage.fromWire(response), target, snapshot)
            return Attempt.Done
        } catch (e: CancellationException) {
            currentCoroutineContext().ensureActive()
            if (epoch == this.epoch && !snapshot.invalidated)
                reportError("Recovery refresh was interrupted")
        } catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            if (epoch == this.epoch && refreshJobs[channel] === owner) {
                if (e is KithwireException && e.httpStatusCode in listOf(403, 404)) {
                    retire(channel)
                    return Attempt.Done
                }
                reportError(e.message)
            }
        } finally {
            request.cancel()
            target.endLatestRefresh(snapshot)
            if (latestOwner === owner) latestOwner = null
            if (request.isCompleted && pendingLatest[channel] === request)
                pendingLatest.remove(channel)
        }
        return Attempt.Retry
    }

    /** The latest page request, tracked until it settles even if its caller stops waiting. */
    private fun latestRequest(channel: String): Deferred<JsonElement> {
        val request =
            scope.async(start = CoroutineStart.LAZY) {
                try {
                    http.request(
                        "GET",
                        "channels/$channel/messages",
                        query = mapOf("limit" to "100"),
                    )
                } finally {
                    if (pendingLatest[channel] === currentCoroutineContext()[Job])
                        pendingLatest.remove(channel)
                }
            }
        pendingLatest[channel] = request
        return request
    }

    private fun acceptLatest(
        channel: String,
        knownCursor: Long?,
        latest: MessagePage,
        target: MessageCollection,
        snapshot: MessageCollection.LatestSnapshot,
    ) {
        val page = latest.messages.takeLast(100)
        target.reconcileLatest(page, latest.hasMore, snapshot)
        target.endLatestRefresh(snapshot)
        saveCache(channel, target.messages.value)
        latestAccepted.add(channel)
        if (knownCursor == null) {
            val cursor = page.maxOfOrNull { it.id } ?: 0L
            lastSeen.merge(channel, cursor, ::maxOf)
            syncCursors[channel] = cursor
            requested[channel] = cursor
            transport.send(syncRequest(mapOf(channel to cursor)))
        }
        retireIfRecovered(channel)
    }
}
