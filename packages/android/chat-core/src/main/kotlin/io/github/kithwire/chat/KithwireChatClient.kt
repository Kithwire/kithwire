package io.github.kithwire.chat

import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

class KithwireChatClient(
    baseUrl: String,
    val options: ChatClientOptions = ChatClientOptions(),
    storage: CacheStorage? = null,
    okHttpClient: OkHttpClient = OkHttpClient(),
    tokenProvider: suspend () -> String,
) : AutoCloseable {
    /** Everything this client persists goes through here, and stops with [close]. */
    private val durable = storage?.let(::ClosableStorage)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default.limitedParallelism(1))
    private val closed = java.util.concurrent.atomic.AtomicBoolean()
    private val lifecycleGate = Any()
    val http = HttpClient(baseUrl, okHttpClient, tokenProvider)
    val transport = WebSocketTransport(http, scope)
    /**
     * The transport's state, except that a refused session is unauthorized even when the transport
     * was not connected (REST refused it): the table keeps a disconnected transport disconnected.
     */
    private val mutableConnectionState = MutableStateFlow(ConnectionState.disconnected)
    val connectionState = mutableConnectionState.asStateFlow()
    /** Unbounded so a slow collector delays its own events instead of losing anyone's. */
    private val mutableEvents =
        MutableSharedFlow<ChatEvent>(
            extraBufferCapacity = kotlinx.coroutines.channels.Channel.UNLIMITED
        )
    val events = mutableEvents.asSharedFlow()

    /** Who the client is signed in as, and that identity's name in storage. */
    private data class Identity(val userId: String, val scope: String)

    /**
     * Set by [connect], and kept until another identity connects or the session is refused. Changed
     * only under [identityLock].
     */
    @Volatile private var identity: Identity? = null
    /** The session was refused for good; only [connect] leaves this state. */
    @Volatile private var refused = false
    private val identityLock = Any()

    /** The user [connect] last named; empty before the first connect and while refused. */
    val currentUserId: String
        get() = identity?.userId.orEmpty()

    /**
     * How many identities have ended: another identity connected, the session was refused, or
     * someone signed in after a refusal. It changes together with its `identity.reset` event, once
     * the client already is the identity that follows.
     */
    @Volatile
    var identityEpoch = 0L
        private set

    /**
     * Advances with every [connect] and [disconnect]: a connect() that another overtook fails with
     * [RequestSupersededException] and records nothing.
     */
    private val connectionGeneration = MutableStateFlow(0L)

    private val queue =
        OfflineQueue(
            durable,
            now = { now() },
            lifetimeMs = { options.staleThresholdMs },
            reportError = { emit("error", obj("message" to it.message)) },
        )
    private val cache = durable?.let { MessageCache(it, options) }
    private val collections = ConcurrentHashMap<String, MessageCollection>()
    private val cacheWriter = CacheWriter(scope, ::writeLiveCache)
    private val lastSeen = ConcurrentHashMap<String, Long>()
    private val recovery =
        RecoveryCoordinator(
            scope,
            http,
            transport,
            lastSeen,
            ::collection,
            { channel, after -> fetchMessages(channel, after = after, limit = 100) },
            ::commitMessagePage,
            ::saveCache,
        ) {
            emit("error", obj("message" to it))
        }
    @Volatile private var historyEpoch = 0L
    private val authenticationEpoch
        get() = recovery.epoch + historyEpoch

    private var historyWasConnected = false
    /** Whether this identity has been connected: its next [connect] makes earlier pages stale. */
    @Volatile private var hasConnectedOnce = false
    internal var recoveryRefreshTimeoutMs by recovery::refreshTimeoutMs
    internal var recoveryRetryDelayMs by recovery::retryDelayMs
    internal var recoveryNewRetryBackoff by recovery::newRetryBackoff

    private val pending =
        PendingAcks(scope, options.sendTimeoutMs) {
            if (it.str("type") == "message.send") queue.remove(it)
        }
    /** Orders the state the client publishes against the replay of a new connection. */
    private val stateLock = Any()
    private val policy = NativePolicy.current
    private val messageRate = SlidingWindow()
    private val streamRate = SlidingWindow()
    private val connectError = MutableStateFlow<Throwable?>(null)

    init {
        http.authenticationEpoch = { authenticationEpoch }
        http.identityEpoch = { identityEpoch }
        http.refused = { refused }
        http.onUnauthorizedForEpoch = { epoch ->
            withContext(scope.coroutineContext.minusKey(Job)) {
                currentCoroutineContext().ensureActive()
                if (epoch != authenticationEpoch || !scope.isActive) return@withContext false
                transport.unauthorized()
                terminalAuthFailure()
                true
            }
        }
        transport.onServerFrame = { if (!closed.get()) receive(it) }
        transport.onRecoveryHint = { if (!closed.get()) recovery.hint(it) }
        transport.onFrameError = { emit("error", obj("message" to it.message)) }
        transport.onState = { if (!closed.get()) stateChanged(it) }
        transport.onError = error@{
            if (closed.get()) return@error
            if (it is KithwireException && it.code == 4001) terminalAuthFailure()
            connectError.value = it
            emit("error", obj("message" to it.message))
        }
    }

    /**
     * The session is refused for good. Once: until someone signs in again, whatever else is refused
     * (another request, the socket) ends nothing more, and no request reaches the gateway.
     */
    private fun terminalAuthFailure() {
        synchronized(identityLock) {
            if (refused) return
            endSession(SessionEnd.Unauthorized, KithwireException(4001, "Authentication failed"))
            refused = true
            identity = null
            val changed: Boolean
            synchronized(stateLock) {
                changed = mutableConnectionState.value != ConnectionState.unauthorized
                mutableConnectionState.value = ConnectionState.unauthorized
            }
            identityEpoch++
            emit("identity.reset", JsonPrimitive("unauthorized"))
            if (changed) emit("connection.state", JsonPrimitive(ConnectionState.unauthorized.name))
        }
        emit("auth.error", obj("code" to 4001, "message" to "Authentication failed"))
    }

    private enum class SessionEnd {
        Disconnect,
        Identity,
        Unauthorized,
    }

    /**
     * Fails every unacknowledged send with [error] and gives up the ones this client made; sends
     * another client of the identity stored stay stored. A disconnect keeps the user's cursors and
     * cache for their next connection; another identity or a refused session also loses those, in
     * memory and in storage.
     */
    private fun endSession(end: SessionEnd, error: KithwireException) {
        recorded = false
        historyEpoch++
        recovery.forget()
        pending.rejectAll(error)
        queue.abandon()
        collections.values.forEach { it.clearStreams() }
        if (end == SessionEnd.Disconnect) return
        hasConnectedOnce = false
        madeHere.clear()
        cacheWriter.discard()
        lastSeen.clear()
        collections.values.forEach { it.close() }
        collections.clear()
        queue.close()
        durable?.let {
            clearKithwireStorage(it) { e -> emit("error", obj("message" to e.message)) }
        }
    }

    /**
     * Takes over what the identity left in storage: its unanswered sends join the queue, and a
     * cache another identity or an old session wrote is dropped, as is one no session record names
     * the owner of. Unless the cache is this identity's already, the record then names it, before
     * anything is cached for it: a run that ends before its first handshake still leaves the owner
     * of what it cached. A storage failure here is reported: it must not stop the connection.
     */
    private fun openPersistence(scope: String) {
        durable?.let { storage ->
            reportFailure {
                val stored = SessionRecord.classify(storage, scope, now(), options.staleThresholdMs)
                if (stored != StoredSession.Reusable) {
                    clearKithwireStorage(storage) { emit("error", obj("message" to it.message)) }
                    dropLoadedCache()
                    SessionRecord.write(storage, scope, now())
                }
                recorded = true
            }
        }
        queue.open(scope)
    }

    /**
     * Collections asked for before the first connect were loaded from a cache whose owner was not
     * known yet. When it was another identity's, what they loaded goes too, its unacknowledged
     * sends included; only the sends this client made before the connect are this identity's and
     * stay.
     */
    private fun dropLoadedCache() {
        cacheWriter.discard()
        lastSeen.clear()
        collections.values.forEach { collection ->
            collection.set(
                collection.messages.value.filter {
                    it.id == 0L && sendKey(it.channelId, it.clientMsgId) in madeHere
                }
            )
        }
    }

    private fun recordSession(scope: String) = reportFailure {
        durable?.let {
            SessionRecord.write(it, scope, now())
            recorded = true
        }
    }

    /**
     * Whether the storage's session record names the current identity: until it does, nothing is
     * cached, since the next run would take the rows for whoever the record names (history read
     * before the first connect included).
     */
    @Volatile private var recorded = false

    private inline fun reportFailure(work: () -> Unit) {
        try {
            work()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            emit("error", obj("message" to e.message))
        }
    }

    /** The clock session records and queued sends are stamped with. */
    internal var now: () -> Long = System::currentTimeMillis

    /**
     * Connects as [userId]. Connecting as another identity (another user, or the same user id under
     * another [ChatClientOptions.applicationId]) ends the previous one, as does connecting after a
     * refusal: subscribers hear `identity.reset` (`switched` or `signed_in`). Throws
     * [RequestSupersededException] when another [connect] or a [disconnect] overtook this one.
     */
    suspend fun connect(userId: String) {
        val next = Identity(userId, storageScope(http.baseUrl, options.applicationId, userId))
        val generation =
            withContext(scope.coroutineContext) {
                synchronized(identityLock) {
                    val reset =
                        when {
                            refused -> "signed_in"
                            identity != null && identity?.scope != next.scope -> "switched"
                            else -> null
                        }
                    if (reset == "switched") {
                        endSession(SessionEnd.Identity, KithwireException(0, "Disconnected"))
                        // The previous identity's socket must not carry anything sent meanwhile.
                        transport.disconnect()
                    }
                    if (identity == null) collections.values.forEach { it.adoptUnsentSends(userId) }
                    // As in the TypeScript SDK: the first REST history does not wait for a socket,
                    // so only a connect after one, or of another identity, makes pages stale.
                    if (hasConnectedOnce || reset != null) historyEpoch++
                    val generation = ++connectionGeneration.value
                    identity = next
                    connectError.value = null
                    // Before the socket: a send made while it opens is stored at once.
                    openPersistence(next.scope)
                    if (reset != null) beginIdentity(reset)
                    transport.connect()
                    generation
                }
            }
        try {
            withTimeout(options.connectTimeoutMs) {
                val (state, error) =
                    combine(connectionState, connectError, connectionGeneration, ::Triple).first {
                        (state, error, current) ->
                        current != generation ||
                            state == ConnectionState.connected ||
                            state == ConnectionState.unauthorized ||
                            endsConnect(state, error)
                    }
                if (connectionGeneration.value != generation) throw RequestSupersededException()
                if (state == ConnectionState.unauthorized)
                    throw error as? KithwireException
                        ?: KithwireException(4001, "Authentication failed")
                if (state != ConnectionState.connected) throw checkNotNull(error)
            }
            withContext(scope.coroutineContext) {
                // connection.established names no attempt: only the current one owns it.
                if (connectionGeneration.value != generation) throw RequestSupersededException()
                recordSession(next.scope)
            }
        } catch (e: Throwable) {
            if (e is RequestSupersededException || connectionGeneration.value != generation)
                throw RequestSupersededException()
            val failure = if (e is TimeoutCancellationException) connectError.value ?: e else e
            val superseded =
                withContext(scope.coroutineContext) {
                    synchronized(identityLock) {
                        // A connect that started since owns the transport now: leave it alone.
                        if (connectionGeneration.value != generation) return@withContext true
                        if (failure is KithwireException && failure.code == 4001)
                            transport.unauthorized()
                        else transport.disconnect()
                        false
                    }
                }
            throw if (superseded) RequestSupersededException() else failure
        }
    }

    /**
     * Tells subscribers that what they loaded belongs to an identity that ended. The client already
     * is the identity that follows, so what they load in answer is requested as that identity.
     */
    private fun beginIdentity(reset: String) {
        if (reset == "signed_in") {
            refused = false
            synchronized(stateLock) { mutableConnectionState.value = ConnectionState.disconnected }
            emit("connection.state", JsonPrimitive(ConnectionState.disconnected.name))
        }
        identityEpoch++
        emit("identity.reset", JsonPrimitive(reset))
    }

    /** An authentication failure, or any failure once the transport gave up. */
    private fun endsConnect(state: ConnectionState, error: Throwable?) =
        (error is KithwireException && error.code == 4001) ||
            (error != null && state == ConnectionState.disconnected)

    /**
     * Disconnects, failing every unacknowledged send. The client stays the same identity: a later
     * [connect] as that user resumes it, sending what other clients of the identity left queued.
     */
    suspend fun disconnect() =
        withContext(scope.coroutineContext) {
            synchronized(identityLock) {
                endSession(SessionEnd.Disconnect, KithwireException(0, "Disconnected"))
                connectionGeneration.value++
                transport.disconnect()
            }
        }

    override fun close() {
        synchronized(lifecycleGate) {
            if (closed.get()) return
            cacheWriter.flush()
            closed.set(true)
            // A frame can still be in its handler, a send on its way into the queue: from here on
            // none of it reaches storage, which the app's next client may already be using.
            durable?.close()
        }
        scope.cancel()
        transport.disconnect()
        collections.values.forEach { it.close() }
        pending.cancelAll()
    }

    /**
     * The channel's messages. A frame can still be in its handler when [close] returns, so a
     * collection first asked for after that is handed back already closed, and reading its cache
     * changes nothing in storage.
     */
    fun collection(channelId: String): MessageCollection =
        collections
            .computeIfAbsent(channelId) {
                MessageCollection().apply { set(cache?.load(channelId).orEmpty()) }
            }
            .also { if (closed.get()) it.close() }

    fun messages(channelId: String) = collection(channelId).messages

    /**
     * Sends awaiting their outcome, by channel and clientMsgId (the gateway's deduplication key): a
     * second send with both joins the first.
     */
    private val inFlight = mutableMapOf<String, PendingMessage>()
    /**
     * The [sendKey]s (channel and `client_msg_id`) of the sends this client made: no cache can hand
     * it these. An id is unique only within its channel.
     */
    private val madeHere = ConcurrentHashMap.newKeySet<String>()

    fun sendMessage(
        channelId: String,
        content: String,
        type: String = "text",
        metadata: JsonObject = obj(),
        customType: String? = null,
        clientMsgId: String = UUID.randomUUID().toString(),
        parentId: Long? = null,
    ): PendingMessage {
        // A send belongs to the identity signed in when it was made: joining a send of the same
        // id is joining that identity's.
        val epoch = identityEpoch
        val local =
            Message(
                channelId = channelId,
                senderId = currentUserId,
                type = type,
                content = content,
                metadata = metadata,
                customType = customType,
                clientMsgId = clientMsgId,
                parentId = parentId,
                sendingStatus = SendingStatus.pending,
            )
        // The identity that follows, or a refused session, never shows the send: it is decided
        // under the lock that changes identities, before a collection is chosen.
        synchronized(identityLock) {
            if (identityEpoch != epoch) return failedSend(local, RequestSupersededException())
            if (refused) return failedSend(local, KithwireException(4001, "Authentication failed"))
            return synchronized(inFlight) {
                val key = "$epoch:" + sendKey(channelId, clientMsgId)
                inFlight[key]
                    ?: startSend(epoch, local).also { send ->
                        inFlight[key] = send
                        send.result.invokeOnCompletion {
                            synchronized(inFlight) { inFlight.remove(key, send) }
                        }
                    }
            }
        }
    }

    /** A send that never started: no collection shows it. */
    private fun failedSend(local: Message, error: Throwable) =
        PendingMessage(
            local.copy(sendingStatus = SendingStatus.failed),
            CompletableDeferred<Message>().apply { completeExceptionally(error) },
        )

    /** Called under [identityLock], for the identity of [epoch]. */
    private fun startSend(epoch: Long, local: Message): PendingMessage {
        val channelId = local.channelId
        val content = local.content
        val type = local.type
        val metadata = local.metadata
        val customType = local.customType
        val clientMsgId = local.clientMsgId
        val parentId = local.parentId
        madeHere.add(sendKey(channelId, clientMsgId))
        collection(channelId).upsert(local, true)
        return PendingMessage(
            local,
            scope.async {
                try {
                    val frame =
                        obj(
                                "type" to "message.send",
                                "ref" to UUID.randomUUID().toString(),
                                "channel_id" to channelId,
                                "client_msg_id" to clientMsgId,
                                "msg_type" to type,
                                "content" to content,
                                "metadata" to metadata,
                            )
                            .toMutableMap()
                    customType?.let { frame["custom_type"] = JsonPrimitive(it) }
                    parentId?.let { frame["parent_id"] = JsonPrimitive(it) }
                    // The gateway's own rules, as every SDK holds a new or restored send to them.
                    SendLimits.frameProblem(JsonObject(frame))?.let { problem ->
                        requireInput(false) { problem }
                    }
                    messageRate.take(
                        policy.number(PolicyKey.MessageRateLimit),
                        policy.number(PolicyKey.MessageRateWindowMs),
                    )
                    val ack = request(JsonObject(frame), true, epoch)
                    local.copy(
                        id = ack.long("id"),
                        createdAt = ack.str("created_at"),
                        sendingStatus = SendingStatus.sent,
                    )
                } catch (e: Throwable) {
                    // Another identity's collections never show this send.
                    synchronized(identityLock) {
                        if (identityEpoch == epoch)
                            collection(channelId).status(clientMsgId, SendingStatus.failed)
                    }
                    throw e
                }
            },
        )
    }

    fun retry(message: Message) =
        sendMessage(
            message.channelId,
            message.content,
            message.type,
            message.metadata,
            message.customType,
            message.clientMsgId,
            message.parentId,
        )

    suspend fun listChannels(params: ListChannelsParams = ListChannelsParams()): ChannelListPage =
        http.listChannels(params)

    suspend fun getUnreadSummary(
        params: UnreadSummaryParams = UnreadSummaryParams()
    ): UnreadSummary = http.getUnreadSummary(params)

    /**
     * Has new Messages pushed to this device while the User has no open connection
     * (docs/push-notifications.md). [token] is the app's Firebase registration token. Call it after
     * every sign-in and from `onNewToken`: the device then belongs to the signed-in User alone.
     */
    suspend fun registerPushDevice(token: String) {
        http.request("POST", "push/devices", obj("token" to token, "platform" to "android"))
    }

    /** Call it before the User is signed out, while the session still works. */
    suspend fun unregisterPushDevice(token: String) {
        http.request("POST", "push/devices/unregister", obj("token" to token))
    }

    suspend fun getChannel(id: String) = Channel.fromWire(http.request("GET", "channels/$id"))

    suspend fun createChannel(
        type: String,
        participants: List<JsonObject>,
        metadata: JsonObject = obj(),
    ) =
        Channel.fromWire(
            http.request(
                "POST",
                "channels",
                obj("type" to type, "participants" to participants, "metadata" to metadata),
            )
        )

    suspend fun updateChannel(id: String, values: JsonObject) =
        Channel.fromWire(http.request("PATCH", "channels/$id", values))

    suspend fun addParticipant(
        channelId: String,
        userId: String,
        role: String,
        metadata: JsonObject = obj(),
    ) {
        http.request(
            "POST",
            "channels/$channelId/participants",
            obj("user_id" to userId, "role" to role, "metadata" to metadata),
        )
    }

    suspend fun removeParticipant(channelId: String, userId: String) {
        val epoch = identityEpoch
        http.request("DELETE", listOf("channels", channelId, "participants", userId))
        if (epoch == identityEpoch && userId == currentUserId) {
            emit("participant.left", obj("channel_id" to channelId, "user_id" to userId))
        }
    }

    suspend fun getMessages(
        channelId: String,
        before: Long? = null,
        after: Long? = null,
        limit: Int = 50,
    ): MessagePage {
        val epoch = historyEpoch
        val page = fetchMessages(channelId, before, after, limit)
        return withContext(scope.coroutineContext.minusKey(Job)) {
            currentCoroutineContext().ensureActive()
            if (closed.get() || epoch != historyEpoch) throw RequestSupersededException()
            commitMessagePage(channelId, page)
            page
        }
    }

    private suspend fun fetchMessages(
        channelId: String,
        before: Long? = null,
        after: Long? = null,
        limit: Int = 50,
    ): MessagePage {
        val query = mutableMapOf("limit" to limit.coerceIn(1, 100).toString())
        before?.let { query["before"] = it.toString() }
        after?.let { query["after"] = it.toString() }
        return MessagePage.fromWire(
            http.request("GET", "channels/$channelId/messages", query = query)
        )
    }

    private fun commitMessagePage(channelId: String, page: MessagePage) {
        if (closed.get()) throw KithwireException(0, "Client is closed")
        collection(channelId).upsertAll(page.messages, true)
        if (closed.get()) throw KithwireException(0, "Client is closed")
        page.messages.forEach { lastSeen.merge(channelId, it.id, ::maxOf) }
        saveCache(channelId, collection(channelId).messages.value)
    }

    /** Live frames only change collections that exist, and never create one to cache. */
    private fun writeLiveCache(channelId: String) {
        val collection = collections[channelId] ?: return
        try {
            saveCache(channelId, collection.messages.value)
        } catch (e: Exception) {
            emit("error", obj("message" to e.message))
        }
    }

    private fun saveCache(channelId: String, messages: List<Message>) {
        synchronized(lifecycleGate) {
            if (closed.get()) throw KithwireException(0, "Client is closed")
            if (recorded) cache?.save(channelId, messages)
        }
    }

    suspend fun updateMessage(
        channelId: String,
        id: Long,
        content: String,
        metadata: JsonObject? = null,
    ): Message {
        SendLimits.updateProblem(content, metadata)?.let { problem ->
            requireInput(false) { problem }
        }
        val body = obj("content" to content).toMutableMap()
        metadata?.let { body["metadata"] = it }
        val epoch = identityEpoch
        val message =
            Message.fromWire(
                http.requestAs(epoch, "PATCH", "channels/$channelId/messages/$id", JsonObject(body))
            )
        synchronized(identityLock) {
            http.ensureCurrent(epoch)
            collection(channelId).upsert(message, true)
        }
        return message
    }

    suspend fun deleteMessage(channelId: String, id: Long) {
        request(
            obj(
                "type" to "message.delete",
                "ref" to UUID.randomUUID().toString(),
                "channel_id" to channelId,
                "message_id" to id,
            ),
            false,
        )
        collection(channelId).remove(id)
    }

    suspend fun searchMessages(channelId: String, query: String) =
        MessagePage.fromWire(
                http.request(
                    "GET",
                    "channels/$channelId/messages/search",
                    query = mapOf("q" to query),
                )
            )
            .messages

    suspend fun getReadReceipts(channelId: String) = http.request("GET", "channels/$channelId/read")

    fun markAsRead(channelId: String, id: Long) =
        fire(obj("type" to "read.update", "channel_id" to channelId, "last_read_msg_id" to id))

    fun startTyping(channelId: String) =
        fire(obj("type" to "typing.start", "channel_id" to channelId))

    fun stopTyping(channelId: String) =
        fire(obj("type" to "typing.stop", "channel_id" to channelId))

    fun streamMessage(channelId: String, streamId: String, kind: StreamKind, text: String) {
        requireInput(isUuid(streamId)) { "stream_id must be a UUID" }
        requireInput(
            text.codePointCount(0, text.length) <=
                policy.number(
                    if (kind == StreamKind.text) PolicyKey.StreamTextMax
                    else PolicyKey.StreamReasoningMax
                )
        ) {
            "Stream text is too long"
        }
        requireInput(kind != StreamKind.activity || StreamActivity.parse(text) != null) {
            "Invalid activity"
        }
        streamRate.take(
            policy.number(PolicyKey.StreamRateLimit),
            policy.number(PolicyKey.StreamRateWindowMs),
        )
        fire(
            obj(
                "type" to "stream.update",
                "channel_id" to channelId,
                "stream_id" to streamId,
                "kind" to kind.name,
                "text" to text,
            )
        )
    }

    fun endStream(channelId: String, streamId: String, status: StreamEndStatus) =
        fire(
            obj(
                "type" to "stream.end",
                "channel_id" to channelId,
                "stream_id" to streamId,
                "status" to status.name,
            )
        )

    suspend fun sendCardAction(
        channelId: String,
        messageId: Long,
        action: String,
        data: JsonObject = obj(),
    ) {
        requireInput(
            action.length in 1..ProtocolLimits.NAME_MAX_LENGTH &&
                EcmaJson.utf8Bytes(data) <= ProtocolLimits.JSON_MAX_BYTES
        ) {
            "Invalid Card Action"
        }
        request(
            obj(
                "type" to "card.action",
                "ref" to UUID.randomUUID().toString(),
                "channel_id" to channelId,
                "message_id" to messageId,
                "action" to action,
                "data" to data,
            ),
            false,
        )
    }

    /**
     * Uploads a file and posts its message, as the identity of [epoch] (an [identityEpoch]): the
     * current one by default. Once another identity signs in, every step is superseded; a file
     * chosen as an identity that has ended is never uploaded as the next.
     */
    suspend fun upload(
        channelId: String,
        fileName: String,
        mimeType: String,
        bytes: ByteArray,
        epoch: Long = identityEpoch,
    ): Message {
        requireInput(fileName.substringAfterLast('.').lowercase() in policy.uploadExtensions) {
            "Unsupported file type"
        }
        requireInput(
            fileName.length <= ProtocolLimits.FILE_NAME_MAX_LENGTH &&
                bytes.isNotEmpty() &&
                bytes.size <=
                    policy.number(
                        if (mimeType.startsWith("video/")) PolicyKey.VideoBytes
                        else PolicyKey.FileBytes
                    )
        ) {
            "Unsupported file size or name"
        }
        val params =
            obj("file_name" to fileName, "mime_type" to mimeType, "file_size" to bytes.size)
        // Every step is the uploading identity's: once another signs in, the upload is superseded.
        val presign = http.requestAs(epoch, "POST", "channels/$channelId/uploads", params)
        try {
            http.client
                .newCall(
                    Request.Builder()
                        .url(presign.str("upload_url"))
                        .put(bytes.toRequestBody(mimeType.toMediaType()))
                        .build()
                )
                .await()
                .use { if (!it.isSuccessful) throw KithwireException(it.code, "Upload failed") }
        } catch (e: Exception) {
            if (e !is CancellationException) http.ensureCurrent(epoch)
            throw e
        }
        http.ensureCurrent(epoch)
        val attachment =
            JsonObject(params + ("storage_key" to JsonPrimitive(presign.str("storage_key"))))
        val message =
            Message.fromWire(
                http.requestAs(
                    epoch,
                    "POST",
                    "channels/$channelId/messages",
                    obj(
                        "type" to "file",
                        "content" to fileName,
                        "client_msg_id" to UUID.randomUUID().toString(),
                        "attachments" to listOf(attachment),
                    ),
                )
            )
        synchronized(identityLock) {
            http.ensureCurrent(epoch)
            collection(channelId).upsert(message, true)
        }
        return message
    }

    private fun fire(frame: JsonObject) {
        if (connectionState.value == ConnectionState.connected) scope.launch { sendOrReport(frame) }
    }

    /** Sends on the socket; a failure is returned to the caller, never dropped. */
    private fun trySend(frame: JsonObject): Exception? =
        try {
            transport.send(frame)
            null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            e
        }

    private fun sendOrReport(frame: JsonObject) {
        trySend(frame)?.let { emit("error", obj("message" to it.message)) }
    }

    /** Runs on the client's dispatcher but in the caller's Job, so the caller can cancel it. */
    private suspend fun request(
        frame: JsonObject,
        queueable: Boolean,
        epoch: Long = identityEpoch,
    ): JsonElement =
        withContext(scope.coroutineContext.minusKey(Job)) {
            ProtocolValidation.validate(frame)
            // Made by an identity that has ended since: it is not sent, or queued, as the next one.
            if (identityEpoch != epoch) throw RequestSupersededException()
            if (refused) throw KithwireException(4001, "Authentication failed")
            if (!queueable && connectionState.value != ConnectionState.connected)
                throw KithwireException(0, "Not connected")
            // Queued until it is answered, so neither a dropped socket nor a restart loses it.
            if (queueable) queue.enqueue(frame)
            val ref = frame.str("ref")
            val result = pending.add(frame)
            if (connectionState.value == ConnectionState.connected) {
                pending.arm(ref)
                // A queued send that fails here is replayed on the next connection.
                val failure = trySend(frame)
                if (failure != null && queueable) emit("error", obj("message" to failure.message))
                else if (failure != null) pending.finish(ref, Result.failure(failure))
            }
            try {
                result.await()
            } finally {
                if (!result.isCompleted) pending.abandon(ref)
            }
        }

    private fun stateChanged(state: ConnectionState) {
        // Whatever the socket of a refused session still reports changes nothing.
        if (refused) return
        if (state == ConnectionState.unauthorized) return terminalAuthFailure()
        if (state == ConnectionState.connected) {
            historyWasConnected = true
            hasConnectedOnce = true
        } else if (historyWasConnected) {
            historyEpoch++
            historyWasConnected = false
        }
        if (state != ConnectionState.connected) {
            synchronized(stateLock) {
                recovery.cancel()
                mutableConnectionState.value = state
                emit("connection.state", JsonPrimitive(state.name))
            }
            collections.values.forEach { it.clearStreams() }
            pending.connectionLost()
            return
        }
        val epoch = recovery.epoch
        // On the client's thread, where every send is made: a send made before the replay is
        // queued and goes out with it, one made after `connected` is published follows it.
        scope.launch { if (recovery.isLive(epoch)) replayAndPublish(epoch) }
    }

    /**
     * Sends every unanswered message again, in the order they were made (those made offline, those
     * a dropped socket took, those an earlier run or another client of the identity left), then
     * publishes `connected`: nothing is written to one connection twice.
     */
    private fun replayAndPublish(epoch: Long) {
        for (expired in queue.takeExpired()) pending.finishWhere(
            Result.failure(SendExpiredException())
        ) {
            it.str("type") == "message.send" && sendKeyOf(it) == sendKeyOf(expired)
        }
        sendOrReport(syncRequest(recovery.onConnected(queue.frames().map { it.str("channel_id") })))
        pending.armAll()
        var failure: Exception? = null
        queue.flush { frame -> trySend(frame).also { failure = it } == null }
        failure?.let { emit("error", obj("message" to it.message)) }
        synchronized(stateLock) {
            if (!recovery.isLive(epoch)) return
            mutableConnectionState.value = ConnectionState.connected
            emit("connection.state", JsonPrimitive(ConnectionState.connected.name))
        }
    }

    private fun receive(frame: ServerFrame) {
        val payload = frame.payload
        val channel = payload.str("channel_id")
        val ref = payload.str("ref")
        when (frame.type) {
            ServerFrameType.MessageAck -> acknowledge(payload)
            ServerFrameType.CardAck -> pending.finish(ref, Result.success(payload))
            ServerFrameType.Error ->
                if (payload.long("code") == 4090L && carriesStoredMessage(payload))
                    acknowledge(payload)
                else if (pending.frame(ref) != null)
                    pending.finish(
                        ref,
                        Result.failure(
                            KithwireException(payload.long("code").toInt(), payload.str("message"))
                        ),
                    )
                else settleRestoredSend(ref, payload.long("code").toInt())
            ServerFrameType.SyncResponse -> syncResponse(channel, payload)
            ServerFrameType.MessageNew,
            ServerFrameType.MessageUpdated,
            ServerFrameType.MessageDeleted,
            ServerFrameType.CardActioned -> {
                collection(channel).apply(payload)
                if (frame.type == ServerFrameType.MessageNew)
                    lastSeen.merge(channel, payload.long("id"), ::maxOf)
                cacheWriter.schedule(channel)
            }
            ServerFrameType.StreamUpdated,
            ServerFrameType.StreamEnded -> collection(channel).apply(payload)
            ServerFrameType.ChannelCapabilities,
            ServerFrameType.ConnectionEstablished,
            ServerFrameType.ConnectionClosing,
            ServerFrameType.TypingUpdate,
            ServerFrameType.PresenceUpdate,
            ServerFrameType.ReadUpdated,
            ServerFrameType.ParticipantJoined,
            ServerFrameType.ParticipantLeft,
            ServerFrameType.ParticipantUpdated -> Unit
        }
        if (frame.type == ServerFrameType.MessageDeleted)
            pending.finishWhere(Result.success(payload)) {
                it.str("type") == "message.delete" &&
                    it.str("channel_id") == channel &&
                    it.long("message_id") == payload.long("id")
            }
        emit(frame.type.wire, payload)
    }

    /**
     * A 4090 answers a replayed send that was stored: only one carrying the stored row's id and
     * created_at confirms it; any other 4090 fails the send with its code.
     */
    private fun carriesStoredMessage(error: JsonObject) =
        error["id"].wireId() != null && error.str("created_at").isNotEmpty()

    /**
     * An error answering a send an earlier run or another client left queued, which has no caller
     * to fail: a refusal for good drops it; after a rate limit or an internal error the same send
     * may still succeed on a later connection, so it stays.
     */
    private fun settleRestoredSend(ref: String, code: Int) {
        val send = queue.sendOf(ref) ?: return
        if (code in RETRYABLE_SEND_ERRORS) return
        queue.remove(send)
    }

    /**
     * A message.ack, or a 4090 duplicate carrying the stored message. Also settles a send an
     * earlier run left queued, which has no caller.
     */
    private fun acknowledge(payload: JsonObject) {
        val ref = payload.str("ref")
        val sent = pending.frame(ref) ?: queue.sendOf(ref)
        val id = checkNotNull(payload["id"].wireId())
        sent?.let {
            val clientMsgId = it.str("client_msg_id")
            collection(it.str("channel_id")).ack(clientMsgId, id, payload.str("created_at"))
            queue.remove(it)
        }
        pending.finish(ref, Result.success(payload))
    }

    private fun syncResponse(channel: String, frame: JsonObject) {
        val page = frame.array("messages").map(Message::fromWire)
        page.forEach {
            collection(channel).upsert(it, true)
            lastSeen.merge(channel, it.id, ::maxOf)
        }
        saveCache(channel, collection(channel).messages.value)
        recovery.onSyncPage(channel, page, frame.flag("has_more"))
    }

    private fun emit(type: String, payload: JsonElement) {
        synchronized(lifecycleGate) {
            if (!closed.get()) check(mutableEvents.tryEmit(ChatEvent(type, payload)))
        }
    }
}
