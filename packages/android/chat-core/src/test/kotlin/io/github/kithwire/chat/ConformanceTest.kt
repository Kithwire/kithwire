package io.github.kithwire.chat

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ConformanceTest {
    @Test
    fun embeddedUserProfileUsesCamelCase() {
        val profile =
            UserInfo.fromWire(
                obj(
                    "userId" to "alice",
                    "nickname" to "Alice",
                    "profileUrl" to "https://example.com/alice.png",
                )
            )
        assertEquals("alice", profile.userId)
        assertEquals("https://example.com/alice.png", profile.profileUrl)
    }

    private val fixtures
        get() =
            kithwireJson.parseToJsonElement(
                requireNotNull(javaClass.getResource("/fixtures.json")).readText()
            )

    private fun message(v: JsonElement) = kithwireJson.decodeFromJsonElement<Message>(v)

    @Test
    fun transitionsAndTypes() {
        fixtures.array("clientFrames").forEach {
            assertEquals(
                it.flag("valid"),
                runCatching { ProtocolValidation.validate(it.jsonObject.getValue("frame")) }
                    .isSuccess,
            )
        }
        fixtures.array("serverFrames").forEach { ServerFrame.decode(it.jsonObject) }
        fixtures.array("connection").forEach {
            assertEquals(
                it.str("expected"),
                nextConnectionState(ConnectionState.valueOf(it.str("state")), it.str("event")).name,
            )
        }
        fixtures.array("sending").forEach {
            assertEquals(
                it.str("expected"),
                nextMessageState(SendingStatus.valueOf(it.str("state")), it.str("event")).name,
            )
        }
        fixtures.array("types").forEach {
            assertEquals(
                it.str("expected"),
                message(it.jsonObject.getValue("message")).resolvedType,
            )
        }
        fixtures.array("grouping").forEach {
            assertEquals(
                it.objectValue("expected").flag("groupWithPrev"),
                shouldGroup(
                    message(it.jsonObject.getValue("previous")),
                    message(it.jsonObject.getValue("current")),
                ),
            )
        }
        fixtures.array("normalization").forEach {
            assertEquals(
                message(it.jsonObject.getValue("expected")),
                Message.fromWire(it.jsonObject.getValue("raw")),
            )
        }
    }

    @Test
    fun everyReducerVector() {
        fixtures.array("reducers").forEach { v ->
            val c = MessageCollection()
            c.set(v.array("initial").map(::message))
            val a = v.objectValue("action")
            when (a.str("type")) {
                "add_pending",
                "new" -> c.upsert(message(a.getValue("message")))
                "ack" -> c.ack(a.str("clientMsgId"), a.long("id"), a.str("createdAt"))
                "fail" -> c.status(a.str("clientMsgId"), SendingStatus.failed)
                "retry" -> c.status(a.str("clientMsgId"), SendingStatus.pending)
                "deleted" -> c.remove(a.long("id"))
                "set" -> c.set(a.array("messages").map(::message))
                "prepend",
                "reconcile" ->
                    a.array("messages").map(::message).forEach {
                        c.upsert(it, a.str("type") == "reconcile")
                    }
                "clear_streams" -> c.clearStreams()
                else -> {
                    val frame =
                        when (a.str("type")) {
                            "stream" ->
                                a.objectValue("update").toMutableMap().apply {
                                    put("type", JsonPrimitive("stream.updated"))
                                }
                            "card_actioned" ->
                                a.objectValue("event").toMutableMap().apply {
                                    put("type", JsonPrimitive("card.actioned"))
                                }
                            else ->
                                a.toMutableMap().apply {
                                    put(
                                        "type",
                                        JsonPrimitive(
                                            if (a.str("type") == "updated") "message.updated"
                                            else "stream.ended"
                                        ),
                                    )
                                }
                        }
                    mapOf(
                            "channelId" to "channel_id",
                            "senderId" to "sender_id",
                            "streamId" to "stream_id",
                            "messageId" to "message_id",
                            "userId" to "user_id",
                            "updatedAt" to "updated_at",
                        )
                        .forEach { (x, y) -> frame[x]?.let { frame[y] = it } }
                    c.apply(JsonObject(frame))
                }
            }
            val expected = v.array("expected").map(::message)
            assertEquals(
                v.str("name"),
                expected.map { listOf(it.id, it.content, it.metadata, it.sendingStatus) },
                c.messages.value.map { listOf(it.id, it.content, it.metadata, it.sendingStatus) },
            )
        }
    }

    @Test
    fun largeIdsSurviveParsing() {
        assertEquals(
            9223372036854775806L,
            kithwireJson.parseToJsonElement("{\"id\":9223372036854775806}").long("id"),
        )
    }

    private val identityStorage
        get() = fixtures.jsonObject.getValue("identityStorage").jsonObject

    @Test
    fun storageNamesAnIdentityAsTheTypeScriptSdkDoes() {
        identityStorage.array("scopes").forEach {
            val applicationId = (it.jsonObject["applicationId"] as? JsonPrimitive)?.contentOrNull
            val scope = storageScope(it.str("gatewayUrl"), applicationId, it.str("userId"))
            assertEquals(it.str("scope"), scope)
            assertEquals(it.str("queueKeyPrefix"), queueKeyPrefix(scope))
        }
        identityStorage.array("sendKeys").forEach {
            assertEquals(it.str("key"), sendKey(it.str("channel_id"), it.str("client_msg_id")))
        }
        identityStorage.array("queueEntryKeys").forEach {
            assertEquals(it.flag("isQueueEntry"), isQueueEntryKey(it.str("key")))
        }
        assertEquals(
            identityStorage.array("retryableSendErrors").map { it.jsonPrimitive.int }.toSet(),
            RETRYABLE_SEND_ERRORS,
        )
    }

    @Test
    fun storedSendsThatCannotBeSentAreDiscardedAndTheRestRestoredAsTheTypeScriptSdkDoes() {
        val vector = identityStorage.getValue("invalidThenValidRestore").jsonObject
        val storage = MemoryStorage()
        vector.array("entries").forEach { storage.setItem(it.str("key"), it.str("raw")) }
        val reported = mutableListOf<String>()
        val queue =
            OfflineQueue(
                storage,
                now = { vector.long("now") },
                lifetimeMs = { 86_400_000L },
                reportError = { reported += it.message.orEmpty() },
            )
        queue.open(vector.str("scope"))
        assertEquals(vector.array("frames"), queue.frames())
        assertEquals(vector.array("reported").map { it.jsonPrimitive.content }, reported)
        assertEquals(
            vector.array("remainingKeys").map { it.jsonPrimitive.content },
            storage.values.keys.toList(),
        )
        // The next send keeps every stored order a safe integer, numbered as TypeScript does.
        queue.enqueue(vector.getValue("sentAfter").jsonObject)
        assertEquals(
            vector.array("storedOrders").map { it.str("key") to it.long("order") },
            storage.values
                .map { (key, raw) -> key to checkNotNull(QueuedSend.parse(raw)).order }
                .sortedBy { it.second },
        )
    }

    @Test
    fun aSessionRecordWithATimestampNoClockReachesIsDiscarded() {
        val storage = MemoryStorage()
        val scope = storageScope("https://chat.example.com", null, "alice")
        for (savedAt in listOf("-9223372036854775808", "9223372036854775807", "1e300")) {
            storage.setItem(
                "kithwire_meta",
                """{"lastSyncTimestamp":$savedAt,"scope":${JsonPrimitive(scope)}}""",
            )
            assertEquals(
                savedAt,
                StoredSession.Discard,
                SessionRecord.classify(storage, scope, 1_000, 86_400_000),
            )
        }
    }

    @Test
    fun aQueuedSendIsStoredAsTheTypeScriptSdkStoresIt() {
        val vector = identityStorage.getValue("storedSend").jsonObject
        val storage = MemoryStorage()
        val queue =
            OfflineQueue(
                storage,
                now = { vector.long("now") },
                lifetimeMs = { vector.long("lifetimeMs") },
                owner = vector.str("owner"),
            )
        queue.open(vector.str("scope"))
        queue.enqueue(vector.getValue("frame").jsonObject)
        assertEquals(setOf(vector.str("key")), storage.values.keys)
        assertEquals(
            vector.getValue("entry"),
            kithwireJson.parseToJsonElement(storage.values.getValue(vector.str("key"))),
        )
        // And a queue of this SDK takes in what the other stored.
        val next = OfflineQueue(storage, now = { vector.long("now") })
        next.open(vector.str("scope"))
        assertEquals(listOf(vector.getValue("frame")), next.frames())
    }

    @Test
    fun messageContentIsCountedInUtf16UnitsAsTheGatewayAndTypeScriptCountIt() {
        val vector = fixtures.jsonObject.getValue("messageContent").jsonObject
        vector.getValue("cases").jsonArray.forEach {
            val case = it.jsonObject
            val frame =
                obj(
                    "type" to "message.send",
                    "ref" to "11111111-1111-4111-8111-111111111111",
                    "channel_id" to "aaaaaaaa-0000-4000-8000-000000000001",
                    "client_msg_id" to "11111111-1111-4111-8111-111111111112",
                    "msg_type" to "text",
                    "content" to case.getValue("content").jsonPrimitive.content,
                )
            assertEquals(
                case.getValue("name").jsonPrimitive.content,
                case.getValue("accepted").jsonPrimitive.boolean,
                SendLimits.frameProblem(frame) == null,
            )
        }
    }

    @Test
    fun aSendIsHeldToTheGatewaysMessageSendRulesAsTheTypeScriptSdkHoldsIt() {
        val cases = fixtures.jsonObject.getValue("messageSendBodies").jsonObject.array("cases")
        assertTrue(cases.isNotEmpty())
        cases.forEach {
            val case = it.jsonObject
            // The frame as JSON text, as a client reads it from storage.
            val json = case.str("json")
            val frame = kithwireJson.parseToJsonElement(json).jsonObject
            val name = case.str("name")
            val accepted = case.getValue("accepted").jsonPrimitive.boolean
            assertEquals(name, accepted, SendLimits.frameProblem(frame) == null)
            // A restored send is held to the same rule.
            val entry = """{"frame":$json,"addedAt":1,"expiresAt":2,"order":0,"owner":"o"}"""
            assertEquals(name, accepted, QueuedSend.parse(entry) != null)
        }
    }

    @Test
    fun everyChannelListReducerVector() {
        val vectors = fixtures.array("channelListReducers")
        assertEquals(25, vectors.size)
        vectors.forEach { v ->
            val initial =
                v.array("initial").map { kithwireJson.decodeFromJsonElement<ChannelSummary>(it) }
            val a = v.objectValue("action")
            val action: ChannelListAction =
                when (a.str("type")) {
                    "replace" ->
                        ChannelListAction.Replace(
                            a.array("channels").map {
                                kithwireJson.decodeFromJsonElement<ChannelSummary>(it)
                            }
                        )
                    "reconcile_page" ->
                        ChannelListAction.ReconcilePage(
                            a.array("channels").map {
                                kithwireJson.decodeFromJsonElement<ChannelSummary>(it)
                            }
                        )
                    "append_page" ->
                        ChannelListAction.AppendPage(
                            a.array("channels").map {
                                kithwireJson.decodeFromJsonElement<ChannelSummary>(it)
                            }
                        )
                    "upsert" ->
                        ChannelListAction.Upsert(
                            kithwireJson.decodeFromJsonElement<ChannelSummary>(
                                a.getValue("channel")
                            )
                        )
                    "message_new" ->
                        ChannelListAction.MessageNew(
                            message(a.getValue("message")),
                            a.str("currentUserId"),
                        )
                    "message_updated" ->
                        ChannelListAction.MessageUpdated(
                            channelId = a.str("channelId"),
                            messageId = a.long("messageId"),
                            content = a.str("content"),
                            metadata = a.objectValue("metadata"),
                            updatedAt = a.str("updatedAt"),
                        )
                    "message_deleted" ->
                        ChannelListAction.MessageDeleted(
                            channelId = a.str("channelId"),
                            messageId = a.long("messageId"),
                        )
                    "read_updated" ->
                        ChannelListAction.ReadUpdated(
                            channelId = a.str("channelId"),
                            userId = a.str("userId"),
                            lastReadMsgId = a.long("lastReadMsgId"),
                            currentUserId = a.str("currentUserId"),
                        )
                    "capabilities" ->
                        ChannelListAction.Capabilities(
                            channelId = a.str("channelId"),
                            capabilities = a.array("capabilities").map { it.jsonPrimitive.content },
                        )
                    "participant_joined" ->
                        ChannelListAction.ParticipantJoined(
                            channelId = a.str("channelId"),
                            participant =
                                kithwireJson.decodeFromJsonElement<Participant>(
                                    a.getValue("participant")
                                ),
                        )
                    "participant_updated" ->
                        ChannelListAction.ParticipantUpdated(
                            channelId = a.str("channelId"),
                            participant =
                                kithwireJson.decodeFromJsonElement<Participant>(
                                    a.getValue("participant")
                                ),
                        )
                    "participant_left" ->
                        ChannelListAction.ParticipantLeft(
                            channelId = a.str("channelId"),
                            userId = a.str("userId"),
                            currentUserId = a.str("currentUserId"),
                        )
                    "remove" -> ChannelListAction.Remove(a.str("channelId"))
                    "reset" -> ChannelListAction.Reset
                    else -> error("Unknown channel list reducer action: ${a.str("type")}")
                }
            val expected =
                v.array("expected").map { kithwireJson.decodeFromJsonElement<ChannelSummary>(it) }
            assertEquals(v.str("name"), expected, channelListReducer(initial, action))
        }
    }

    @Test
    fun everyChannelTitleVector() {
        val vectors = fixtures.array("channelTitles")
        assertEquals(5, vectors.size)
        vectors.forEach { v ->
            val metadata = v.objectValue("metadata")
            val participants =
                v.array("participants").map { kithwireJson.decodeFromJsonElement<Participant>(it) }
            val participantCount =
                (v.jsonObject["participantCount"] as? JsonPrimitive)?.intOrNull ?: participants.size
            val currentUserId = (v.jsonObject["currentUserId"] as? JsonPrimitive)?.contentOrNull
            assertEquals(
                v.str("name"),
                v.str("expected"),
                resolveChannelTitle(
                    metadata = metadata,
                    participants = participants,
                    participantCount = participantCount,
                    currentUserId = currentUserId,
                ),
            )
        }
    }

    @Test
    fun invalidChannelSummariesConformance() {
        val vectors = fixtures.array("invalidChannelSummaries")
        assertEquals(16, vectors.size)
        vectors.forEach { v ->
            val name = v.str("name")
            val payload = v.jsonObject.getValue("payload")
            val res = runCatching { ChannelSummary.fromWire(payload) }
            assertTrue("Expected ChannelSummary.fromWire to throw for $name", res.isFailure)
            assertEquals(
                "Expected KithwireException(5000) for $name",
                5000,
                (res.exceptionOrNull() as? KithwireException)?.code,
            )
        }
    }
}
