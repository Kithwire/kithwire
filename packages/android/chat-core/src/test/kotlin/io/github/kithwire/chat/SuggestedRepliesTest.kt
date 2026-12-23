package io.github.kithwire.chat

import kotlin.test.Test
import kotlin.test.assertEquals

class SuggestedRepliesTest {
    private val agents = setOf("agent")

    private fun message(id: Long, sender: String = "agent", replies: Any? = listOf("Yes", "No")) =
        Message(
            id = id,
            channelId = "c",
            senderId = sender,
            content = "Shall I book it?",
            metadata = obj("suggested_replies" to replies),
        )

    @Test
    fun theNewestAgentMessageOffersItsReplies() {
        assertEquals(listOf("Yes", "No"), SuggestedReplies.of(listOf(message(1)), agents))
    }

    @Test
    fun anAnswerStillBeingSentTakesTheRepliesAway() {
        val answer = Message(channelId = "c", senderId = "alice", content = "Yes")
        assertEquals(emptyList(), SuggestedReplies.of(listOf(message(1), answer), agents))
    }

    @Test
    fun aMemberWhoIsNoAgentCannotOfferReplies() {
        assertEquals(emptyList(), SuggestedReplies.of(listOf(message(1, "mallory")), agents))
    }

    @Test
    fun aDeletedMessageAndAStreamOfferNone() {
        assertEquals(
            emptyList(),
            SuggestedReplies.of(listOf(message(1).copy(isDeleted = true)), agents),
        )
        assertEquals(emptyList(), SuggestedReplies.of(listOf(message(0)), agents))
        assertEquals(emptyList(), SuggestedReplies.of(emptyList(), agents))
    }

    @Test
    fun malformedBlankAndRepeatedEntriesAreLeftOut() {
        val mixed = listOf(" Yes ", "", 7, null, "Yes", "No")
        assertEquals(
            listOf("Yes", "No"),
            SuggestedReplies.of(listOf(message(1, replies = mixed)), agents),
        )
        assertEquals(emptyList(), SuggestedReplies.of(listOf(message(1, replies = "Yes")), agents))
    }

    @Test
    fun aLongListIsCut() {
        val many = List(25) { "Reply $it" }
        assertEquals(many.take(10), SuggestedReplies.of(listOf(message(1, replies = many)), agents))
    }
}
