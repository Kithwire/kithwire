package io.github.kithwire.chat

import org.junit.Assert.assertEquals
import org.junit.Test

/** Cases of core collection/message-reducer.ts the conformance vectors do not cover. */
class ReducerParityTest {
    private fun message(
        id: Long,
        sender: String = "alice",
        clientMsgId: String = "client-$id",
        deleted: Boolean = false,
        status: SendingStatus = SendingStatus.sent,
    ) =
        Message(
            id = id,
            channelId = "c",
            senderId = sender,
            clientMsgId = clientMsgId,
            content = "m$id",
            isDeleted = deleted,
            createdAt = "2026-10-05T00:00:00Z",
            updatedAt = "2026-10-05T00:00:00Z",
            sendingStatus = status,
        )

    private fun pending(clientMsgId: String, sender: String = "alice") =
        message(0, sender, clientMsgId, status = SendingStatus.pending)

    private fun MessageCollection.ids() = messages.value.map { it.id to it.clientMsgId }

    @Test
    fun anAckConfirmsWithUpdatedAtEqualToCreatedAtAndReSorts() {
        val c = MessageCollection()
        c.upsert(pending("a"))
        c.upsert(message(5))
        c.ack("a", 3, "2026-10-05T01:00:00Z")
        assertEquals(listOf(3L to "a", 5L to "client-5"), c.ids())
        val acked = c.messages.value.first()
        assertEquals(acked.createdAt, acked.updatedAt)
    }

    @Test
    fun confirmedMessagesAscendByIdWithUnconfirmedAfter() {
        val c = MessageCollection()
        c.upsert(pending("p1"))
        c.upsert(message(9))
        c.upsert(pending("p2"))
        c.upsert(message(4))
        assertEquals(listOf(4L, 9L, 0L, 0L), c.messages.value.map { it.id })
        assertEquals(listOf("p1", "p2"), c.messages.value.drop(2).map { it.clientMsgId })
    }

    @Test
    fun onlyTheSameSenderConfirmsAPendingSend() {
        val c = MessageCollection()
        c.upsert(pending("shared"))
        c.upsert(message(7, sender = "mallory", clientMsgId = "shared"))
        assertEquals(listOf(7L to "shared", 0L to "shared"), c.ids())
        c.upsert(message(8, sender = "alice", clientMsgId = "shared"))
        assertEquals(listOf(7L to "shared", 8L to "shared"), c.ids())
    }

    @Test
    fun tombstonesAreDroppedFromEveryInput() {
        val c = MessageCollection()
        c.set(listOf(message(1), message(2, deleted = true)))
        c.upsert(message(3, deleted = true))
        c.upsert(message(4, deleted = true), true)
        val snapshot = c.beginLatestRefresh()
        c.reconcileLatest(listOf(message(1), message(5, deleted = true)), false, snapshot)
        assertEquals(listOf(1L), c.messages.value.map { it.id })
    }

    @Test
    fun aRetriedSendNeverReplacesTheConfirmedMessage() {
        val c = MessageCollection()
        c.upsert(message(6, clientMsgId = "sent"))
        c.upsert(pending("sent"), true)
        assertEquals(listOf(6L to "sent", 0L to "sent"), c.ids())
        c.status("sent", SendingStatus.failed)
        assertEquals(SendingStatus.failed, c.messages.value.last().sendingStatus)
    }
}
