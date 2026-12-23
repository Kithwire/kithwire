package io.github.kithwire.uikit

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.kithwire.chat.*
import java.io.IOException
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.JsonObject

open class ChannelViewModel(val client: KithwireChatClient, val channelId: String) : ViewModel() {
    /** The signed-in identity's collection of the channel; another identity gets its own. */
    private val collection = MutableStateFlow(client.messages(channelId))
    @OptIn(ExperimentalCoroutinesApi::class)
    val messages: StateFlow<List<Message>> =
        collection
            .flatMapLatest { it }
            .stateIn(viewModelScope, SharingStarted.Eagerly, collection.value.value)
    val connectionState = client.connectionState
    /** Who reads the screen: the signed-in user, changed with the timeline by an identity reset. */
    val viewer = MutableStateFlow(client.currentUserId)
    /** The client's identity epoch the screen shows; an identity reset moves it on. */
    val identityEpoch = MutableStateFlow(client.identityEpoch)
    val typing = MutableStateFlow<Set<String>>(emptySet())
    val receipts = MutableStateFlow<Map<String, Long>>(emptyMap())
    val agentIds = MutableStateFlow<Set<String>>(emptySet())
    val participants = MutableStateFlow<List<Participant>>(emptyList())
    val title = MutableStateFlow(DEFAULT_TITLE)
    val error = MutableStateFlow<String?>(null)
    /**
     * Set by the host: while true the composer keeps its draft but sends nothing, for a product
     * whose Agent answers one Message at a time.
     */
    val sendsHeld = MutableStateFlow(false)

    internal data class SendFailure(val clientMsgId: String, val reason: String)

    internal val sendFailure = MutableStateFlow<SendFailure?>(null)
    /** Client message IDs whose initial, retried, or offline-queued send confirmed. */
    internal val sendRecovered = MutableSharedFlow<String>(extraBufferCapacity = 8)
    /** Message IDs whose edit confirmed on the server. */
    internal val editConfirmed = MutableSharedFlow<Long>(extraBufferCapacity = 8)

    internal enum class UploadFailureKind {
        TRANSIENT,
        UNSUPPORTED_TYPE,
        FILE_TOO_LARGE,
        INVALID_FILE,
    }

    // Only interrupted GETs are safe to repeat on reconnect. Keep action and upload errors
    // separate.
    internal enum class Read {
        CHANNEL,
        EARLIER,
    }

    internal val interruptedRead = MutableStateFlow<Read?>(null)
    private var connections = 0L
    val loading = MutableStateFlow(true)
    // An empty collection is inconclusive until the channel history request succeeds.
    internal var historyLoaded = false
        private set

    val pendingActions = MutableStateFlow<Set<Long>>(emptySet())
    val actionErrors = MutableStateFlow<Map<Long, String>>(emptyMap())
    var hasMore = true
        private set

    val uploadName = MutableStateFlow<String?>(null)
    val uploadError = MutableStateFlow<String?>(null)
    internal val uploadFailureKind = MutableStateFlow<UploadFailureKind?>(null)
    /** Retained card registry so custom card renderers survive configuration changes. */
    var retainedCards: CardRegistry? = null

    /** A failed upload the person may retry, with the identity epoch its file was chosen in. */
    private class PendingUpload(
        val name: String,
        val mime: String,
        val bytes: ByteArray,
        val epoch: Long,
    )

    private var pendingUpload: PendingUpload? = null
    private var fetching = false
    private var typingTimer: Job? = null
    /**
     * The participant events each channel read in flight has yet to apply, by a token of the read
     * (main thread only): two reads' lists may be equal, but are never the same read.
     */
    private val loadsInFlight =
        mutableMapOf<Any, MutableList<(List<Participant>) -> List<Participant>>>()
    /** Channel reads begun, and the newest whose answer the screen shows (main thread only). */
    private var readsBegun = 0L
    private var newestShown = 0L
    /** The work of the current identity's screen: an identity reset cancels all of it. */
    private var work = SupervisorJob(viewModelScope.coroutineContext.job)

    init {
        // A screen made before the first sign-in reads as whoever signs in first: that is no
        // identity reset, so the viewer is bound as the connection starts.
        viewModelScope.launch {
            connectionState.collect { state ->
                bindFirstIdentity()
                if (state == ConnectionState.connected) {
                    connections++
                    retryInterruptedRead()
                }
            }
        }
        viewModelScope.launch {
            client.events.collect { e ->
                if (e.type == "identity.reset") identityReset()
                else if (e.payload.str("channel_id") == channelId)
                    when (e.type) {
                        "typing.update" -> {
                            val user = e.payload.str("user_id")
                            typing.value =
                                if (e.payload.flag("is_typing")) typing.value + user
                                else typing.value - user
                        }
                        "read.updated" ->
                            receipts.value =
                                receipts.value +
                                    (e.payload.str("user_id") to e.payload.long("last_read_msg_id"))
                        "participant.joined",
                        "participant.updated" -> {
                            val user = e.payload.str("user_id")
                            val member = Participant.fromWire(e.payload)
                            applyParticipantChange { list ->
                                // Role events omit profiles. Merge against the snapshot here so
                                // an event received during a channel read keeps its name too.
                                val previous = list.find { it.userId == user }
                                val updated =
                                    member.copy(nickname = member.nickname ?: previous?.nickname)
                                if (previous == null) list + updated
                                else list.map { if (it.userId == user) updated else it }
                            }
                        }
                        "participant.left" -> {
                            val user = e.payload.str("user_id")
                            applyParticipantChange { list -> list.filter { it.userId != user } }
                        }
                    }
            }
        }
        reload()
    }

    internal fun retryInterruptedRead() {
        if (identityEpoch.value != client.identityEpoch) return
        when (interruptedRead.value) {
            Read.CHANNEL -> loadChannel()
            Read.EARLIER -> loadEarlier()
            null -> return
        }
    }

    private fun launchRead(read: Read, block: suspend (Long) -> Unit): Job = launch {
        val started = connections
        val begun = if (read == Read.CHANNEL) ++readsBegun else readsBegun
        try {
            block(begun)
            return@launch
        } catch (e: Exception) {
            // The SDK also discards a history response that crossed a connection change.
            if (e !is IOException && e !is RequestSupersededException) throw e
        }
        currentCoroutineContext().ensureActive()
        if (identityEpoch.value != client.identityEpoch) return@launch
        if (readsBegun != begun) return@launch
        // A late failure can arrive after the socket has already recovered.
        if (read == Read.EARLIER && interruptedRead.value == Read.CHANNEL) return@launch
        interruptedRead.value = read
        if (started != connections && connectionState.value == ConnectionState.connected)
            retryInterruptedRead()
    }

    fun reload(): Job {
        error.value = null
        return loadChannel()
    }

    private fun loadChannel() =
        launchRead(Read.CHANNEL) { begun ->
            interruptedRead.value = null
            historyLoaded = false
            loading.value = true
            // Participant events that arrive while the channel is read are newer than what it
            // reads.
            val newer = mutableListOf<(List<Participant>) -> List<Participant>>()
            val read = Any()
            loadsInFlight[read] = newer
            try {
                val channel = client.getChannel(channelId)
                loadsInFlight.remove(read)
                // A read begun later that answered first saw a newer channel: this answer is older.
                if (begun > newestShown) {
                    newestShown = begun
                    title.value = channel.metadata.str("name").ifEmpty { DEFAULT_TITLE }
                    setParticipants(
                        newer.fold(channel.participants) { list, change -> change(list) }
                    )
                }
                receipts.value =
                    client.getReadReceipts(channelId).array("receipts").associate {
                        it.str("user_id") to it.long("last_read_msg_id")
                    }
                val page = client.getMessages(channelId)
                if (begun == readsBegun) {
                    hasMore = page.hasMore
                    historyLoaded = true
                }
            } finally {
                loadsInFlight.remove(read)
                if (begun == readsBegun) loading.value = false
            }
        }

    /**
     * Applies a participant event to the list shown, and records it for every channel read in
     * flight, whose older snapshot it must outlive.
     */
    private fun applyParticipantChange(change: (List<Participant>) -> List<Participant>) {
        loadsInFlight.values.forEach { it += change }
        setParticipants(change(participants.value))
    }

    /** The first identity of the client's epoch the screen shows becomes its viewer. */
    private fun bindFirstIdentity() {
        if (identityEpoch.value == client.identityEpoch && viewer.value != client.currentUserId)
            viewer.value = client.currentUserId
    }

    /** The Agent set follows the participant records: only they make a sender an Agent. */
    private fun setParticipants(list: List<Participant>) {
        participants.value = list
        agentIds.value = list.filter { it.isAgent }.map { it.userId }.toSet()
    }

    /**
     * Another identity signed in (or the session was refused): what the screen shows and does
     * belongs to the identity that ended. Its work stops, its state goes, and the screen follows
     * the next identity's collection, loaded again.
     */
    private fun identityReset() {
        work.cancel()
        work = SupervisorJob(viewModelScope.coroutineContext.job)
        loadsInFlight.clear()
        typingTimer?.cancel()
        typing.value = emptySet()
        receipts.value = emptyMap()
        setParticipants(emptyList())
        title.value = DEFAULT_TITLE
        pendingActions.value = emptySet()
        actionErrors.value = emptyMap()
        pendingUpload = null
        uploadName.value = null
        uploadFailureKind.value = null
        uploadError.value = null
        sendFailure.value = null
        error.value = null
        interruptedRead.value = null
        hasMore = true
        historyLoaded = false
        fetching = false
        viewer.value = client.currentUserId
        identityEpoch.value = client.identityEpoch
        collection.value = client.messages(channelId)
        if (client.connectionState.value == ConnectionState.unauthorized) loading.value = false
        else reload()
    }

    fun loadEarlier() {
        if (interruptedRead.value == Read.EARLIER) interruptedRead.value = null
        if (fetching || !hasMore) return
        val first = messages.value.firstOrNull { it.id > 0 } ?: return
        fetching = true
        launchRead(Read.EARLIER) {
            try {
                hasMore = client.getMessages(channelId, before = first.id).hasMore
            } finally {
                fetching = false
            }
        }
    }

    fun send(content: String, parent: Long? = null, edit: Message? = null) = launch {
        if (edit == null) {
            awaitSend(
                client.sendMessage(channelId, content, parentId = parent),
                notifyRecovery = true,
            )
        } else {
            client.updateMessage(channelId, edit.id, content)
            if (identityEpoch.value == client.identityEpoch) {
                editConfirmed.tryEmit(edit.id)
            }
        }
        client.stopTyping(channelId)
    }

    fun retry(message: Message) = launch { awaitSend(client.retry(message), notifyRecovery = true) }

    private suspend fun awaitSend(pending: PendingMessage, notifyRecovery: Boolean = false) {
        val id = pending.localMessage.clientMsgId
        if (sendFailure.value?.clientMsgId == id) sendFailure.value = null
        try {
            pending.result.await()
            if (notifyRecovery && identityEpoch.value == client.identityEpoch) {
                sendRecovered.tryEmit(id)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            if (identityEpoch.value == client.identityEpoch)
                sendFailure.value = SendFailure(id, e.message ?: throw e)
        }
    }

    fun delete(message: Message) = launch { client.deleteMessage(channelId, message.id) }

    fun action(message: Message, action: String, data: JsonObject) = launch {
        if (message.id in pendingActions.value) return@launch
        pendingActions.value += message.id
        actionErrors.value -= message.id
        try {
            client.sendCardAction(channelId, message.id, action, data)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            actionErrors.value += message.id to (e.message ?: "Action failed")
        } finally {
            pendingActions.value -= message.id
        }
    }

    /**
     * Uploads a file chosen while [epoch] was the client's identity epoch: chosen as an identity
     * that has ended since, it is not uploaded.
     */
    fun upload(name: String, mime: String, bytes: ByteArray, epoch: Long = client.identityEpoch) =
        launch {
            if (epoch != client.identityEpoch || uploadName.value != null) return@launch
            pendingUpload = PendingUpload(name, mime, bytes, epoch)
            uploadName.value = name
            uploadFailureKind.value = null
            uploadError.value = null
            try {
                // The client refuses it, too, once that identity has ended.
                client.upload(channelId, name, mime, bytes, epoch)
                pendingUpload = null
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val kind = classifyUploadError(e, name, bytes)
                if (kind != UploadFailureKind.TRANSIENT) pendingUpload = null
                uploadFailureKind.value = kind
                uploadError.value = e.message ?: "Upload failed"
            } finally {
                uploadName.value = null
            }
        }

    private fun classifyUploadError(
        error: Exception,
        fileName: String,
        bytes: ByteArray,
    ): UploadFailureKind {
        if (error !is KithwireException) return UploadFailureKind.TRANSIENT
        val msg = error.message.lowercase()
        if (error.code == 4000 || error.code == 413 || error.code == 415) {
            return when {
                error.code == 415 || "type" in msg || "mime" in msg || "extension" in msg ->
                    UploadFailureKind.UNSUPPORTED_TYPE
                error.code == 413 ||
                    "too large" in msg ||
                    ("size" in msg && bytes.isNotEmpty() && fileName.length <= 255) ->
                    UploadFailureKind.FILE_TOO_LARGE
                else -> UploadFailureKind.INVALID_FILE
            }
        }
        return UploadFailureKind.TRANSIENT
    }

    fun retryUpload() {
        // As the identity that chose the file, never the one signed in now.
        pendingUpload?.let { upload(it.name, it.mime, it.bytes, it.epoch) }
    }

    fun dismissUploadError() {
        pendingUpload = null
        uploadFailureKind.value = null
        uploadError.value = null
    }

    fun markRead() {
        messages.value.lastOrNull { it.id > 0 }?.let { client.markAsRead(channelId, it.id) }
    }

    fun startTyping() {
        client.startTyping(channelId)
        typingTimer?.cancel()
        typingTimer =
            viewModelScope.launch(work) {
                delay(2000)
                client.stopTyping(channelId)
            }
    }

    private fun launch(block: suspend () -> Unit) =
        viewModelScope.launch(work) {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error.value = e.message
                loading.value = false
            }
        }

    override fun onCleared() {
        client.stopTyping(channelId)
        super.onCleared()
    }
}

object KithwireViewModelProviders {
    var channel: (KithwireChatClient, String) -> ChannelViewModel = ::ChannelViewModel
    var channelList: (KithwireChatClient, ChannelListStoreOptions) -> ChannelListViewModel =
        ::ChannelListViewModel
}

object KithwireAdapterProviders {
    var messages: (String, CardRegistry) -> MessageListAdapter = ::MessageListAdapter
    var channelList: (String) -> ChannelListAdapter = ::ChannelListAdapter
}

object KithwireFragmentProviders {
    var channel: (String) -> KithwireChannelFragment = {
        KithwireChannelFragment.Builder(it).build()
    }
    var channelList: () -> KithwireChannelListFragment = {
        KithwireChannelListFragment.Builder().build()
    }
}

private const val DEFAULT_TITLE = "Channel"
