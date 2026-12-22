package io.github.kithwire.chat

import java.lang.ref.WeakReference
import java.util.WeakHashMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

data class ChannelListState(
    val channels: List<ChannelSummary> = emptyList(),
    val loading: Boolean = true,
    val loadingMore: Boolean = false,
    val hasMore: Boolean = false,
    val error: Throwable? = null,
)

data class UnreadSummaryState(
    val unreadChannels: Int = 0,
    val unreadMessages: Int = 0,
    val capped: Boolean = false,
    val loading: Boolean = true,
    val error: Throwable? = null,
)

data class ChannelListStoreOptions(
    val status: String? = null,
    val type: String? = null,
    val limit: Int? = null,
    val refreshDebounceMs: Long = 150L,
    val autoLoad: Boolean = true,
)

private const val MAX_TRACKED_MSG_IDS = 200
private const val MAX_INFLIGHT_DELETED_MSG_IDS = 5_000
private const val MAX_REFRESH_PAGES = 5

private typealias RefusalListener = (Throwable, Long) -> Unit

private object DiscoveryRefusalBus {
    private val listenersByClient =
        WeakHashMap<KithwireChatClient, MutableSet<WeakReference<RefusalListener>>>()

    fun register(
        client: KithwireChatClient,
        listener: RefusalListener,
    ): WeakReference<RefusalListener> {
        val ref = WeakReference(listener)
        synchronized(this) {
            val set = listenersByClient.getOrPut(client) { mutableSetOf() }
            set.removeIf { it.get() == null }
            set.add(ref)
        }
        return ref
    }

    fun unregister(client: KithwireChatClient, ref: WeakReference<RefusalListener>) {
        synchronized(this) {
            val set = listenersByClient[client] ?: return
            set.remove(ref)
            set.removeIf { it.get() == null }
            if (set.isEmpty()) listenersByClient.remove(client)
        }
    }

    fun broadcast(
        client: KithwireChatClient,
        error: Throwable,
        epoch: Long,
        exclude: RefusalListener? = null,
    ) {
        val snapshot =
            synchronized(this) {
                val set = listenersByClient[client] ?: return
                set.removeIf { it.get() == null }
                set.mapNotNull { it.get() }
            }
        for (listener in snapshot) {
            if (listener !== exclude) listener(error, epoch)
        }
    }
}

private fun isPermanentDiscoveryRefusal(error: Throwable): Boolean =
    error is KithwireException &&
        (error.code == 4001 ||
            error.code == 4003 ||
            error.httpStatusCode == 401 ||
            error.httpStatusCode == 403)

private fun rememberBounded(
    set: LinkedHashSet<Long>,
    id: Long,
    maxSize: Int = MAX_TRACKED_MSG_IDS,
): Long? {
    if (!set.add(id)) return null
    if (set.size > maxSize) {
        val iterator = set.iterator()
        if (iterator.hasNext()) {
            val oldest = iterator.next()
            iterator.remove()
            return oldest
        }
    }
    return null
}

/** Preserves monotonic `lastReadMsgId` from existing rows when replacing with a server window. */
private fun preserveMonotonicReads(
    previous: List<ChannelSummary>,
    incoming: List<ChannelSummary>,
): List<ChannelSummary> {
    val prevReadById = HashMap<String, Long>()
    for (ch in previous) {
        val readId = ch.lastReadMsgId
        if (readId != null && readId > 0L) {
            prevReadById[ch.id] = readId
        }
    }
    if (prevReadById.isEmpty()) return incoming
    return incoming.map { ch ->
        val prevRead = prevReadById[ch.id]
        if (prevRead == null || (ch.lastReadMsgId != null && ch.lastReadMsgId >= prevRead)) {
            ch
        } else {
            val caughtUp = ch.lastMessage == null || prevRead >= ch.lastMessage.id
            ch.copy(
                lastReadMsgId = prevRead,
                unreadCount = if (caughtUp) 0 else ch.unreadCount,
                unreadCountCapped = if (caughtUp) false else ch.unreadCountCapped,
            )
        }
    }
}

/**
 * Live inbox and total-unread store backed by `GET /chat/v1/channels` and `GET
 * /chat/v1/channels/unread`, updated in real time from [KithwireChatClient.events]. Serializes
 * full-window refresh against pagination via request epochs, fences revocations and deletion
 * tombstones, replays non-overlapping live events across refreshes, reconciles on connect and
 * reconnect, and invalidates all in-flight requests on identity switch or permanent discovery
 * refusal.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class KithwireChannelListStore(
    val client: KithwireChatClient,
    val options: ChannelListStoreOptions = ChannelListStoreOptions(),
    dispatcher: CoroutineDispatcher = Dispatchers.Default,
) : AutoCloseable {
    private val serialDispatcher = dispatcher.limitedParallelism(1)
    private val scope = CoroutineScope(SupervisorJob() + serialDispatcher)
    private val closed = AtomicBoolean(false)

    private val mutableState = MutableStateFlow(ChannelListState(loading = options.autoLoad))
    val state: StateFlow<ChannelListState> = mutableState.asStateFlow()

    private val mutableUnreadState =
        MutableStateFlow(UnreadSummaryState(loading = options.autoLoad))
    val unreadState: StateFlow<UnreadSummaryState> = mutableUnreadState.asStateFlow()

    private var nextCursor: String? = null
    private var pagesLoaded = 1
    private var identityVersion = 0L
    private var paginationEpoch = 0L
    private var nextFlightToken = 0L
    private var listRefreshJob: Job? = null
    private var unreadRefreshJob: Job? = null
    private var pendingSilentResetWindow = false
    private var lastErrorFromLoadMore = false

    // Request-owned single-flight refresh state + trailing dirty flag.
    private var activeRefreshToken: Long? = null
    private var trailingRefreshScheduled = false
    private var refreshDirty = false
    private var refreshDirtyResetWindow = false
    private var refreshReplay = mutableListOf<ChannelListAction>()

    // Request-owned single-flight unread summary state + trailing dirty flag.
    private var activeUnreadToken: Long? = null
    private var unreadDirty = false

    // Request-owned pagination flight (invalidated whenever refresh or refusal runs).
    private var activeLoadMoreToken: Long? = null

    // Revocation tombstones: channelId -> mutationSeq when revoked.
    // Any REST page started before that sequence cannot resurrect the channel.
    private var mutationSeq = 0L
    private var deletedOverflowSeq = 0L
    private val revokedAt = mutableMapOf<String, Long>()

    // Per-channel bounded message id dedup, deletion tombstones, and server high-water boundaries.
    private val seenMsgIds = mutableMapOf<String, LinkedHashSet<Long>>()
    private val seenEvictedMaxId = mutableMapOf<String, Long>()
    private val deletedMsgIds = mutableMapOf<String, LinkedHashSet<Long>>()
    private val reconciledDeletedMsgIds = mutableMapOf<String, LinkedHashSet<Long>>()
    private val knownReadByChannel = mutableMapOf<String, Long>()
    private val reconciledReadIds = mutableMapOf<String, LinkedHashSet<Long>>()
    private val serverHighWaterMsgId = mutableMapOf<String, Long>()
    private val reconciledOlderMsgIds = mutableMapOf<String, LinkedHashSet<Long>>()

    private val refusalListener: RefusalListener = { error, epoch ->
        if (!closed.get()) {
            scope.launch {
                if (!closed.get() && epoch == client.identityEpoch) {
                    handlePermanentRefusal(error)
                }
            }
        }
    }
    private val refusalListenerRef: WeakReference<RefusalListener>

    private data class ScrubbedChannels(
        val channels: List<ChannelSummary>,
        val needsFollowUp: Boolean,
    )

    private data class ReplayedChannels(val channels: List<ChannelSummary>, val ambiguous: Boolean)

    init {
        refusalListenerRef = DiscoveryRefusalBus.register(client, refusalListener)
        scope.launch { client.events.collect { event -> if (!closed.get()) handleEvent(event) } }
        if (options.autoLoad) {
            scope.launch { runRefresh(silent = false, resetWindow = true) }
            scope.launch { loadUnreadSummary(silent = false) }
        }
    }

    /** Triggers a full refresh of channels and unread summary on the store's own scope. */
    fun requestRefresh() {
        if (closed.get()) return
        scope.launch {
            clearScheduledListRefresh()
            runRefresh(silent = false, resetWindow = true)
        }
        scope.launch {
            clearScheduledUnreadRefresh()
            loadUnreadSummary(silent = false)
        }
    }

    /** Triggers a refresh of only the aggregate unread summary on the store's own scope. */
    fun requestRefreshUnread() {
        if (closed.get()) return
        scope.launch {
            clearScheduledUnreadRefresh()
            loadUnreadSummary(silent = false)
        }
    }

    /** Triggers loading the next page of channels on the store's own scope. */
    fun requestLoadMore() {
        if (closed.get()) return
        scope.launch { loadMoreInternal() }
    }

    /**
     * Retries the most recent failed operation (pagination or full refresh) on the store's scope.
     */
    fun requestRetry() {
        if (closed.get()) return
        scope.launch {
            if (lastErrorFromLoadMore && nextCursor != null) {
                loadMoreInternal()
            } else {
                clearScheduledListRefresh()
                runRefresh(silent = false, resetWindow = true)
                clearScheduledUnreadRefresh()
                loadUnreadSummary(silent = false)
            }
        }
    }

    /** Refreshes the first page of channels and the aggregate unread summary. */
    suspend fun refresh() {
        if (closed.get()) return
        coroutineScope {
            val listDeferred =
                async(serialDispatcher) {
                    clearScheduledListRefresh()
                    runRefresh(silent = false, resetWindow = true)
                }
            val unreadDeferred =
                async(serialDispatcher) {
                    clearScheduledUnreadRefresh()
                    loadUnreadSummary(silent = false)
                }
            awaitAll(listDeferred, unreadDeferred)
        }
    }

    /** Refreshes only the aggregate unread summary. */
    suspend fun refreshUnread() {
        if (closed.get()) return
        withContext(serialDispatcher) {
            clearScheduledUnreadRefresh()
            loadUnreadSummary(silent = false)
        }
    }

    /** Loads the next page of channels when [ChannelListState.hasMore] is true. */
    suspend fun loadMore() {
        if (closed.get()) return
        withContext(serialDispatcher) { loadMoreInternal() }
    }

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        DiscoveryRefusalBus.unregister(client, refusalListenerRef)
        listRefreshJob?.cancel()
        unreadRefreshJob?.cancel()
        scope.cancel()
    }

    private fun dispatch(action: ChannelListAction) {
        if (activeRefreshToken != null) refreshReplay.add(action)
        val current = mutableState.value
        val next = channelListReducer(current.channels, action)
        if (next !== current.channels && next != current.channels) {
            mutableState.value = current.copy(channels = next)
        }
    }

    private fun markRevoked(channelId: String) {
        revokedAt[channelId] = ++mutationSeq
        dispatch(ChannelListAction.Remove(channelId))
    }

    private fun filterUnrevoked(
        items: List<ChannelSummary>,
        startedSeq: Long,
    ): List<ChannelSummary> =
        items.filter { ch ->
            val revokedSeq = revokedAt[ch.id]
            revokedSeq == null || revokedSeq <= startedSeq
        }

    /**
     * Applies locally observed read receipts (including those that arrived while initial load or
     * pagination was in flight) to an incoming REST page, and signals reconciliation when a partial
     * read makes the unread count stale.
     */
    private fun applyKnownReads(items: List<ChannelSummary>): ScrubbedChannels {
        var needsFollowUp = false
        val channels =
            items.map { ch ->
                val serverRead = ch.lastReadMsgId
                val prevKnown = knownReadByChannel[ch.id]
                if (serverRead != null && (prevKnown == null || serverRead > prevKnown)) {
                    knownReadByChannel[ch.id] = serverRead
                }
                if (prevKnown == null || (serverRead != null && serverRead >= prevKnown)) {
                    ch
                } else {
                    val caughtUp = ch.lastMessage == null || prevKnown >= ch.lastMessage.id
                    if (!caughtUp && ch.unreadCount > 0) {
                        val reconciled = reconciledReadIds.getOrPut(ch.id) { LinkedHashSet() }
                        if (!reconciled.contains(prevKnown)) {
                            rememberBounded(reconciled, prevKnown)
                            needsFollowUp = true
                        }
                    }
                    ch.copy(
                        lastReadMsgId = prevKnown,
                        unreadCount = if (caughtUp) 0 else ch.unreadCount,
                        unreadCountCapped = if (caughtUp) false else ch.unreadCountCapped,
                    )
                }
            }
        return ScrubbedChannels(channels, needsFollowUp)
    }

    /**
     * Scrubs any REST preview whose message ID already has a local deletion tombstone, and
     * schedules reconciliation when an unread non-last message on the incoming page was deleted
     * before the page committed.
     */
    private fun applyDeletionTombstones(items: List<ChannelSummary>): ScrubbedChannels {
        var needsFollowUp = false
        val channels =
            items.map { ch ->
                val deleted = deletedMsgIds[ch.id]
                if (deleted == null || deleted.isEmpty()) {
                    ch
                } else {
                    var result = ch
                    val msg = ch.lastMessage
                    if (msg != null && !msg.isDeleted && deleted.contains(msg.id)) {
                        val alreadyReconciled = reconciledDeletedMsgIds[ch.id]
                        if (alreadyReconciled == null || !alreadyReconciled.contains(msg.id)) {
                            rememberBounded(
                                reconciledDeletedMsgIds.getOrPut(ch.id) { LinkedHashSet() },
                                msg.id,
                            )
                            needsFollowUp = true
                        }
                        result = ch.copy(lastMessage = msg.copy(isDeleted = true, content = ""))
                    }
                    if (result.unreadCount > 0) {
                        val readBound = result.lastReadMsgId ?: 0L
                        val upperBound = result.lastMessage?.id
                        for (delId in deleted) {
                            if (delId > readBound && (upperBound == null || delId <= upperBound)) {
                                val alreadyReconciled = reconciledDeletedMsgIds[ch.id]
                                if (
                                    alreadyReconciled == null || !alreadyReconciled.contains(delId)
                                ) {
                                    rememberBounded(
                                        reconciledDeletedMsgIds.getOrPut(ch.id) { LinkedHashSet() },
                                        delId,
                                    )
                                    needsFollowUp = true
                                }
                            }
                        }
                    }
                    result
                }
            }
        return ScrubbedChannels(channels, needsFollowUp)
    }

    private fun isRestInFlight(): Boolean =
        activeRefreshToken != null || activeLoadMoreToken != null || trailingRefreshScheduled

    private fun rememberDeletedMsgId(channelId: String, messageId: Long) {
        val set = deletedMsgIds.getOrPut(channelId) { LinkedHashSet() }
        if (!set.add(messageId)) return
        val inFlight = isRestInFlight()
        val cap = if (inFlight) MAX_INFLIGHT_DELETED_MSG_IDS else MAX_TRACKED_MSG_IDS
        if (set.size > cap) {
            if (inFlight) {
                deletedOverflowSeq = ++mutationSeq
            }
            val iterator = set.iterator()
            while (set.size > cap && iterator.hasNext()) {
                iterator.next()
                iterator.remove()
            }
        }
    }

    private fun trimDeletedTombstonesIfIdle() {
        if (isRestInFlight()) return
        for (set in deletedMsgIds.values) {
            val iterator = set.iterator()
            while (set.size > MAX_TRACKED_MSG_IDS && iterator.hasNext()) {
                iterator.next()
                iterator.remove()
            }
        }
    }

    private fun recordServerHighWater(items: List<ChannelSummary>) {
        for (ch in items) {
            val msgId = ch.lastMessage?.id ?: continue
            if (msgId > 0L) {
                val prev = serverHighWaterMsgId[ch.id] ?: 0L
                if (msgId > prev) {
                    serverHighWaterMsgId[ch.id] = msgId
                }
            }
        }
    }

    private fun applyReplayWithoutDoubleCount(
        base: List<ChannelSummary>,
        actions: List<ChannelListAction>,
    ): ReplayedChannels {
        val baseById = base.associateBy { it.id }
        var current = base
        var ambiguous = false
        for (action in actions) {
            if (action is ChannelListAction.MessageNew) {
                val baseCh = baseById[action.message.channelId]
                val baseLast = baseCh?.lastMessage
                if (baseLast != null && baseLast.id >= action.message.id) {
                    // Server snapshot already covers this message id (or a newer one);
                    // skip incrementing unread to avoid double-counting. If an out-of-order
                    // unread-eligible message arrived during refresh, reconcile once.
                    val unreadEligible =
                        action.message.senderId != action.currentUserId &&
                            action.message.type != "system" &&
                            (baseCh.lastReadMsgId == null ||
                                action.message.id > baseCh.lastReadMsgId)
                    if (action.message.id < baseLast.id && unreadEligible) {
                        val reconciled =
                            reconciledOlderMsgIds.getOrPut(action.message.channelId) {
                                LinkedHashSet()
                            }
                        if (!reconciled.contains(action.message.id)) {
                            rememberBounded(reconciled, action.message.id)
                            ambiguous = true
                        }
                    }
                    continue
                }
            }
            current = channelListReducer(current, action)
        }
        return ReplayedChannels(current, ambiguous)
    }

    private fun clearScheduledListRefresh() {
        listRefreshJob?.cancel()
        listRefreshJob = null
        pendingSilentResetWindow = false
    }

    private fun clearScheduledUnreadRefresh() {
        unreadRefreshJob?.cancel()
        unreadRefreshJob = null
    }

    private fun reportPermanentRefusal(error: Throwable, epoch: Long) {
        handlePermanentRefusal(error)
        DiscoveryRefusalBus.broadcast(client, error, epoch, exclude = refusalListener)
    }

    private fun handlePermanentRefusal(error: Throwable) {
        clearScheduledListRefresh()
        clearScheduledUnreadRefresh()
        identityVersion++
        paginationEpoch++
        activeRefreshToken = null
        trailingRefreshScheduled = false
        activeLoadMoreToken = null
        activeUnreadToken = null
        refreshDirty = false
        refreshDirtyResetWindow = false
        refreshReplay.clear()
        unreadDirty = false
        lastErrorFromLoadMore = false
        nextCursor = null
        pagesLoaded = 1
        knownReadByChannel.clear()
        reconciledReadIds.clear()
        seenEvictedMaxId.clear()
        serverHighWaterMsgId.clear()
        reconciledOlderMsgIds.clear()
        trimDeletedTombstonesIfIdle()
        mutableState.value =
            ChannelListState(
                channels = emptyList(),
                loading = false,
                loadingMore = false,
                hasMore = false,
                error = error,
            )
        mutableUnreadState.value =
            UnreadSummaryState(
                unreadChannels = 0,
                unreadMessages = 0,
                capped = false,
                loading = false,
                error = error,
            )
    }

    private fun scheduleSilentListRefresh(resetWindow: Boolean = false) {
        if (closed.get()) return
        if (options.refreshDebounceMs <= 0L) {
            scope.launch { runRefresh(silent = true, resetWindow = resetWindow) }
            return
        }
        if (resetWindow) pendingSilentResetWindow = true
        if (listRefreshJob?.isActive == true) return
        listRefreshJob =
            scope.launch {
                delay(options.refreshDebounceMs)
                listRefreshJob = null
                val reset = pendingSilentResetWindow
                pendingSilentResetWindow = false
                runRefresh(silent = true, resetWindow = reset)
            }
    }

    private fun scheduleUnreadRefresh() {
        if (closed.get()) return
        if (options.refreshDebounceMs <= 0L) {
            scope.launch { loadUnreadSummary(silent = true) }
            return
        }
        if (unreadRefreshJob?.isActive == true) return
        unreadRefreshJob =
            scope.launch {
                delay(options.refreshDebounceMs)
                unreadRefreshJob = null
                loadUnreadSummary(silent = true)
            }
    }

    private suspend fun runRefresh(
        silent: Boolean,
        resetWindow: Boolean,
        fromTrailing: Boolean = false,
    ) {
        if (fromTrailing) trailingRefreshScheduled = false
        if (closed.get()) {
            trimDeletedTombstonesIfIdle()
            return
        }
        if (activeRefreshToken != null) {
            refreshDirty = true
            if (resetWindow) refreshDirtyResetWindow = true
            return
        }

        // Starting a refresh invalidates any in-flight pagination request so old
        // pages can never race cursor ownership or bypass cleared tombstones.
        paginationEpoch++
        activeLoadMoreToken = null

        val myToken = ++nextFlightToken
        activeRefreshToken = myToken
        refreshReplay = mutableListOf()
        val ver = identityVersion
        val pagEpoch = paginationEpoch
        val epoch = client.identityEpoch
        val startedSeq = mutationSeq
        val preRefreshById = mutableState.value.channels.associateBy { it.id }
        val targetPages = if (resetWindow) 1 else maxOf(1, minOf(pagesLoaded, MAX_REFRESH_PAGES))

        if (!silent) {
            lastErrorFromLoadMore = false
            mutableState.value =
                mutableState.value.copy(loading = true, loadingMore = false, error = null)
        } else if (mutableState.value.loadingMore) {
            mutableState.value = mutableState.value.copy(loadingMore = false)
        }

        fun isStillCurrent(): Boolean =
            !closed.get() &&
                activeRefreshToken == myToken &&
                ver == identityVersion &&
                pagEpoch == paginationEpoch &&
                epoch == client.identityEpoch

        var settled = false
        try {
            val collected = mutableListOf<ChannelSummary>()
            var cursor: String? = null
            var fetchedPages = 0

            for (i in 0 until targetPages) {
                val page =
                    client.listChannels(
                        ListChannelsParams(
                            cursor = cursor,
                            status = options.status,
                            type = options.type,
                            limit = options.limit,
                        )
                    )
                if (!isStillCurrent()) return
                collected.addAll(page.channels)
                cursor = page.nextCursor
                fetchedPages += 1
                if (cursor == null) break
            }

            if (deletedOverflowSeq > startedSeq) {
                refreshDirty = true
                if (resetWindow) refreshDirtyResetWindow = true
                return
            }

            // Safe to prune tombstones predating startedSeq: no older loadMore can commit.
            revokedAt.entries.removeIf { it.value <= startedSeq }

            val unrevoked = filterUnrevoked(collected, startedSeq)
            recordServerHighWater(unrevoked)

            // Rescue any channel that moved across page boundaries while this refresh was in
            // flight and received live updates, provided it was not revoked after startedSeq.
            val presentIds = unrevoked.mapTo(HashSet(unrevoked.size)) { it.id }
            val rescued = mutableListOf<ChannelSummary>()
            for (action in refreshReplay) {
                val channelId =
                    when (action) {
                        is ChannelListAction.MessageNew -> action.message.channelId
                        is ChannelListAction.MessageUpdated -> action.channelId
                        is ChannelListAction.ParticipantJoined -> action.channelId
                        is ChannelListAction.ParticipantUpdated -> action.channelId
                        else -> null
                    } ?: continue
                if (channelId in presentIds) continue
                val revokedSeq = revokedAt[channelId]
                if (revokedSeq != null && revokedSeq > startedSeq) continue
                val prior = preRefreshById[channelId] ?: continue
                presentIds.add(channelId)
                rescued.add(prior)
            }
            val mergedUnrevoked = if (rescued.isEmpty()) unrevoked else unrevoked + rescued
            if (rescued.isNotEmpty()) refreshDirty = true

            val (withKnownReads, readNeedsFollowUp) = applyKnownReads(mergedUnrevoked)
            val (scrubbed, deleteNeedsFollowUp) = applyDeletionTombstones(withKnownReads)
            val monotonic = preserveMonotonicReads(mutableState.value.channels, scrubbed)
            val replaced = channelListReducer(emptyList(), ChannelListAction.Replace(monotonic))
            val (finalChannels, ambiguous) = applyReplayWithoutDoubleCount(replaced, refreshReplay)

            nextCursor = cursor
            pagesLoaded = fetchedPages
            if (readNeedsFollowUp || deleteNeedsFollowUp || ambiguous) refreshDirty = true

            lastErrorFromLoadMore = false
            mutableState.value =
                mutableState.value.copy(
                    channels = finalChannels,
                    loading = false,
                    loadingMore = false,
                    hasMore = nextCursor != null,
                    error = null,
                )
            settled = true
        } catch (e: CancellationException) {
            throw e
        } catch (e: RequestSupersededException) {
            if (isStillCurrent()) {
                mutableState.value = mutableState.value.copy(loading = false)
            }
            settled = true
            return
        } catch (e: Throwable) {
            if (closed.get() || ver != identityVersion || epoch != client.identityEpoch) return
            if (isPermanentDiscoveryRefusal(e)) {
                reportPermanentRefusal(e, epoch)
                settled = true
                return
            }
            if (!isStillCurrent()) return
            lastErrorFromLoadMore = false
            mutableState.value = mutableState.value.copy(loading = false, error = e)
            settled = true
        } finally {
            if (activeRefreshToken == myToken) {
                activeRefreshToken = null
                refreshReplay.clear()
                if (
                    !settled &&
                        !closed.get() &&
                        ver == identityVersion &&
                        pagEpoch == paginationEpoch &&
                        epoch == client.identityEpoch &&
                        mutableState.value.loading
                ) {
                    mutableState.value = mutableState.value.copy(loading = false)
                }
                val willRunTrailing =
                    !closed.get() &&
                        ver == identityVersion &&
                        epoch == client.identityEpoch &&
                        refreshDirty
                if (willRunTrailing) {
                    val nextReset = refreshDirtyResetWindow
                    refreshDirty = false
                    refreshDirtyResetWindow = false
                    trailingRefreshScheduled = true
                    scope.launch {
                        runRefresh(silent = true, resetWindow = nextReset, fromTrailing = true)
                    }
                } else {
                    trimDeletedTombstonesIfIdle()
                }
            }
        }
    }

    private suspend fun loadMoreInternal() {
        val current = mutableState.value
        val cursor = nextCursor ?: return
        if (
            closed.get() ||
                current.loading ||
                activeRefreshToken != null ||
                activeLoadMoreToken != null
        ) {
            return
        }
        val myToken = ++nextFlightToken
        activeLoadMoreToken = myToken
        val ver = identityVersion
        val pagEpoch = paginationEpoch
        val epoch = client.identityEpoch
        val startedSeq = mutationSeq
        lastErrorFromLoadMore = false
        mutableState.value = current.copy(loadingMore = true, error = null)

        fun isStillCurrent(): Boolean =
            !closed.get() &&
                activeLoadMoreToken == myToken &&
                ver == identityVersion &&
                pagEpoch == paginationEpoch &&
                epoch == client.identityEpoch

        var settled = false
        try {
            val page =
                client.listChannels(
                    ListChannelsParams(
                        cursor = cursor,
                        status = options.status,
                        type = options.type,
                        limit = options.limit,
                    )
                )
            if (!isStillCurrent()) return
            if (deletedOverflowSeq > startedSeq) {
                mutableState.value = mutableState.value.copy(loadingMore = false)
                settled = true
                scheduleSilentListRefresh(resetWindow = false)
                return
            }
            val unrevoked = filterUnrevoked(page.channels, startedSeq)
            recordServerHighWater(unrevoked)
            val (withKnownReads, readNeedsFollowUp) = applyKnownReads(unrevoked)
            val (scrubbed, deleteNeedsFollowUp) = applyDeletionTombstones(withKnownReads)
            nextCursor = page.nextCursor
            pagesLoaded += 1
            lastErrorFromLoadMore = false
            mutableState.value =
                mutableState.value.copy(
                    channels =
                        channelListReducer(
                            mutableState.value.channels,
                            ChannelListAction.AppendPage(scrubbed),
                        ),
                    loadingMore = false,
                    hasMore = nextCursor != null,
                    error = null,
                )
            settled = true
            if (readNeedsFollowUp || deleteNeedsFollowUp) {
                scheduleSilentListRefresh(resetWindow = false)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: RequestSupersededException) {
            if (isStillCurrent()) {
                mutableState.value = mutableState.value.copy(loadingMore = false)
            }
            settled = true
            return
        } catch (e: Throwable) {
            if (closed.get() || ver != identityVersion || epoch != client.identityEpoch) return
            if (isPermanentDiscoveryRefusal(e)) {
                reportPermanentRefusal(e, epoch)
                settled = true
                return
            }
            if (!isStillCurrent()) return
            lastErrorFromLoadMore = true
            mutableState.value = mutableState.value.copy(loadingMore = false, error = e)
            settled = true
        } finally {
            if (activeLoadMoreToken == myToken) {
                activeLoadMoreToken = null
                trimDeletedTombstonesIfIdle()
                if (
                    !settled &&
                        !closed.get() &&
                        ver == identityVersion &&
                        pagEpoch == paginationEpoch &&
                        epoch == client.identityEpoch &&
                        mutableState.value.loadingMore
                ) {
                    mutableState.value = mutableState.value.copy(loadingMore = false)
                }
            }
        }
    }

    private suspend fun loadUnreadSummary(silent: Boolean) {
        if (closed.get()) return
        if (activeUnreadToken != null) {
            unreadDirty = true
            return
        }
        val myToken = ++nextFlightToken
        activeUnreadToken = myToken
        val ver = identityVersion
        val epoch = client.identityEpoch
        if (!silent) {
            mutableUnreadState.value = mutableUnreadState.value.copy(loading = true, error = null)
        }

        fun isStillCurrent(): Boolean =
            !closed.get() &&
                activeUnreadToken == myToken &&
                ver == identityVersion &&
                epoch == client.identityEpoch

        var settled = false
        try {
            val summary =
                client.getUnreadSummary(
                    UnreadSummaryParams(status = options.status, type = options.type)
                )
            if (!isStillCurrent()) return
            mutableUnreadState.value =
                UnreadSummaryState(
                    unreadChannels = summary.unreadChannels,
                    unreadMessages = summary.unreadMessages,
                    capped = summary.capped,
                    loading = false,
                    error = null,
                )
            settled = true
        } catch (e: CancellationException) {
            throw e
        } catch (e: RequestSupersededException) {
            if (isStillCurrent()) {
                mutableUnreadState.value = mutableUnreadState.value.copy(loading = false)
            }
            settled = true
            return
        } catch (e: Throwable) {
            if (closed.get() || ver != identityVersion || epoch != client.identityEpoch) return
            if (isPermanentDiscoveryRefusal(e)) {
                reportPermanentRefusal(e, epoch)
                settled = true
                return
            }
            if (!isStillCurrent()) return
            mutableUnreadState.value = mutableUnreadState.value.copy(loading = false, error = e)
            settled = true
        } finally {
            if (activeUnreadToken == myToken) {
                activeUnreadToken = null
                if (
                    !settled &&
                        !closed.get() &&
                        ver == identityVersion &&
                        epoch == client.identityEpoch &&
                        mutableUnreadState.value.loading
                ) {
                    mutableUnreadState.value = mutableUnreadState.value.copy(loading = false)
                }
                if (
                    !closed.get() &&
                        ver == identityVersion &&
                        epoch == client.identityEpoch &&
                        unreadDirty
                ) {
                    unreadDirty = false
                    scope.launch { loadUnreadSummary(silent = true) }
                }
            }
        }
    }

    private fun handleEvent(event: ChatEvent) {
        val payload = event.payload
        when (event.type) {
            "message.new" -> {
                val message = Message.fromWire(payload)
                if (message.id <= 0L || message.isDeleted) return
                val userId = client.currentUserId
                if (!isVisibleTo(message, userId)) return
                if (
                    mutableUnreadState.value.capped ||
                        mutableUnreadState.value.loading ||
                        activeUnreadToken != null ||
                        (message.type != "system" && message.senderId != userId)
                ) {
                    scheduleUnreadRefresh()
                }
                if (deletedMsgIds[message.channelId]?.contains(message.id) == true) return
                val seen = seenMsgIds.getOrPut(message.channelId) { LinkedHashSet() }
                if (seen.contains(message.id)) return
                val evictedId = rememberBounded(seen, message.id)
                if (evictedId != null) {
                    seenEvictedMaxId[message.channelId] =
                        maxOf(seenEvictedMaxId[message.channelId] ?: 0L, evictedId)
                }

                val target = mutableState.value.channels.find { it.id == message.channelId }
                if (target != null) {
                    val highWater = serverHighWaterMsgId[message.channelId] ?: 0L
                    val evictedMax = seenEvictedMaxId[message.channelId] ?: 0L
                    if (
                        (highWater > 0L && message.id <= highWater) ||
                            (evictedMax > 0L && message.id <= evictedMax)
                    ) {
                        val unreadEligible =
                            message.senderId != userId &&
                                message.type != "system" &&
                                (target.lastReadMsgId == null || message.id > target.lastReadMsgId)
                        if (message.id != highWater && unreadEligible) {
                            val reconciled =
                                reconciledOlderMsgIds.getOrPut(message.channelId) {
                                    LinkedHashSet()
                                }
                            if (!reconciled.contains(message.id)) {
                                rememberBounded(reconciled, message.id)
                                scheduleSilentListRefresh(resetWindow = false)
                            }
                        }
                    } else {
                        dispatch(ChannelListAction.MessageNew(message, userId))
                    }
                } else {
                    scheduleSilentListRefresh(resetWindow = false)
                }
            }

            "message.updated" -> {
                dispatch(
                    ChannelListAction.MessageUpdated(
                        channelId = payload.str("channel_id"),
                        messageId = payload.long("id"),
                        content = payload.str("content"),
                        metadata = payload.objectValue("metadata"),
                        updatedAt = payload.str("updated_at"),
                    )
                )
                scheduleSilentListRefresh(resetWindow = false)
                scheduleUnreadRefresh()
            }

            "message.deleted" -> {
                val channelId = payload.str("channel_id")
                val messageId = payload.long("id")
                rememberDeletedMsgId(channelId, messageId)
                val target = mutableState.value.channels.find { it.id == channelId }
                if (target != null) {
                    val hitLast = target.lastMessage?.id == messageId
                    if (hitLast) {
                        dispatch(ChannelListAction.MessageDeleted(channelId, messageId))
                    }
                    if (hitLast || target.unreadCount > 0) {
                        scheduleSilentListRefresh(resetWindow = false)
                    }
                }
                scheduleUnreadRefresh()
            }

            "read.updated" -> {
                val channelId = payload.str("channel_id")
                val userId = payload.str("user_id")
                val lastReadMsgId = payload.long("last_read_msg_id")
                val currentUserId = client.currentUserId
                if (userId == currentUserId && lastReadMsgId > 0L) {
                    knownReadByChannel[channelId] =
                        maxOf(knownReadByChannel[channelId] ?: 0L, lastReadMsgId)
                }
                val target = mutableState.value.channels.find { it.id == channelId }
                dispatch(
                    ChannelListAction.ReadUpdated(
                        channelId = channelId,
                        userId = userId,
                        lastReadMsgId = lastReadMsgId,
                        currentUserId = currentUserId,
                    )
                )
                if (
                    userId == currentUserId &&
                        target?.lastMessage != null &&
                        lastReadMsgId < target.lastMessage.id &&
                        target.unreadCount > 0
                ) {
                    scheduleSilentListRefresh(resetWindow = false)
                }
                if (userId == currentUserId) {
                    scheduleUnreadRefresh()
                }
            }

            "channel.capabilities" -> {
                val channelId = payload.str("channel_id")
                val capabilities =
                    payload.array("capabilities").mapNotNull {
                        (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content
                    }
                if ("channel.read" !in capabilities) {
                    markRevoked(channelId)
                    scheduleUnreadRefresh()
                    return
                }
                revokedAt.remove(channelId)
                val known = mutableState.value.channels.any { it.id == channelId }
                if (known) {
                    dispatch(ChannelListAction.Capabilities(channelId, capabilities))
                }
                // Capability changes can reflect channel status transitions (e.g. ended/archived)
                // or restored read access; reconcile the loaded window authoritatively.
                scheduleSilentListRefresh(resetWindow = false)
                scheduleUnreadRefresh()
            }

            "participant.joined" -> {
                val channelId = payload.str("channel_id")
                val participant = Participant.fromWire(payload)
                val target = mutableState.value.channels.find { it.id == channelId }
                if (target != null) {
                    dispatch(ChannelListAction.ParticipantJoined(channelId, participant))
                    if (target.participants.size < target.participantCount) {
                        scheduleSilentListRefresh(resetWindow = false)
                    }
                } else if (participant.userId == client.currentUserId) {
                    revokedAt.remove(channelId)
                    scheduleSilentListRefresh(resetWindow = false)
                }
                if (participant.userId == client.currentUserId) {
                    scheduleUnreadRefresh()
                }
            }

            "participant.updated" -> {
                val channelId = payload.str("channel_id")
                val participant = Participant.fromWire(payload)
                dispatch(ChannelListAction.ParticipantUpdated(channelId, participant))
            }

            "participant.left" -> {
                val channelId = payload.str("channel_id")
                val userId = payload.str("user_id")
                val currentUserId = client.currentUserId
                if (userId == currentUserId) {
                    markRevoked(channelId)
                    scheduleUnreadRefresh()
                    return
                }
                val target = mutableState.value.channels.find { it.id == channelId }
                dispatch(ChannelListAction.ParticipantLeft(channelId, userId, currentUserId))
                if (target != null && target.participants.size < target.participantCount) {
                    scheduleSilentListRefresh(resetWindow = false)
                }
            }

            "connection.state" -> {
                if ((payload as? JsonPrimitive)?.contentOrNull == ConnectionState.connected.name) {
                    // Reconcile the full loaded window on connect/reconnect.
                    scheduleSilentListRefresh(resetWindow = false)
                    scheduleUnreadRefresh()
                }
            }

            "identity.reset" -> {
                val reason = (payload as? JsonPrimitive)?.contentOrNull.orEmpty()
                clearScheduledListRefresh()
                clearScheduledUnreadRefresh()
                identityVersion++
                paginationEpoch++
                activeRefreshToken = null
                trailingRefreshScheduled = false
                activeLoadMoreToken = null
                activeUnreadToken = null
                refreshDirty = false
                refreshDirtyResetWindow = false
                refreshReplay = mutableListOf()
                unreadDirty = false
                lastErrorFromLoadMore = false
                nextCursor = null
                pagesLoaded = 1
                deletedOverflowSeq = 0L
                revokedAt.clear()
                seenMsgIds.clear()
                seenEvictedMaxId.clear()
                deletedMsgIds.clear()
                reconciledDeletedMsgIds.clear()
                knownReadByChannel.clear()
                reconciledReadIds.clear()
                serverHighWaterMsgId.clear()
                reconciledOlderMsgIds.clear()
                if (reason == "unauthorized") {
                    val authError = KithwireException(4001, "Authentication failed")
                    mutableState.value =
                        ChannelListState(
                            channels = emptyList(),
                            loading = false,
                            loadingMore = false,
                            hasMore = false,
                            error = authError,
                        )
                    mutableUnreadState.value =
                        UnreadSummaryState(
                            unreadChannels = 0,
                            unreadMessages = 0,
                            capped = false,
                            loading = false,
                            error = authError,
                        )
                } else {
                    mutableState.value =
                        ChannelListState(
                            channels = emptyList(),
                            loading = true,
                            loadingMore = false,
                            hasMore = false,
                            error = null,
                        )
                    mutableUnreadState.value =
                        UnreadSummaryState(
                            unreadChannels = 0,
                            unreadMessages = 0,
                            capped = false,
                            loading = true,
                            error = null,
                        )
                    scope.launch { runRefresh(silent = false, resetWindow = true) }
                    scope.launch { loadUnreadSummary(silent = false) }
                }
            }
        }
    }
}
