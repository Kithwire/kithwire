package io.github.kithwire.chat

import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FileCacheStorageTest {
    private val directory: File = Files.createTempDirectory("kithwire-file-cache").toFile()
    private val channel = "11111111-1111-4111-8111-111111111111"
    /** Longer than any file name a file system takes once spelled into a storage key. */
    private val longUser = "u".repeat(240)
    private val gateway = "https://chat.example.com/chat/v1"

    @After fun cleanUp() = directory.deleteRecursively().let {}

    @Test
    fun aKeyLongerThanAFileNameRoundTripsAndIsListed() {
        val key =
            queueKeyPrefix(storageScope(gateway, "demo", longUser)) + sendKey(channel, channel)
        FileCacheStorage(directory).setItem(key, "stored")
        val reopened = FileCacheStorage(directory)
        assertEquals("stored", reopened.getItem(key))
        assertEquals(listOf(key), reopened.getAllKeys())
        reopened.removeItem(key)
        assertEquals(emptyList<String>(), FileCacheStorage(directory).getAllKeys())
    }

    @Test
    fun aFileHoldingAnotherKeyIsNotThatKeysValue() {
        val storage = FileCacheStorage(directory)
        storage.setItem("kithwire_meta", "first")
        // Whatever names the file, its content names the key it holds.
        val file = directory.listFiles()!!.single()
        file.writeText(file.readText().replace("kithwire_meta", "kithwire_other"))
        assertNull(storage.getItem("kithwire_meta"))
        // A file named for another key lists no key: its name and content disagree.
        assertEquals(emptyList<String>(), storage.getAllKeys())
        assertNull(storage.getItem("kithwire_other"))
    }

    @Test
    fun anUnansweredSendOfALongIdentitySurvivesARestart() = runBlocking {
        val first =
            KithwireChatClient(
                gateway,
                options = ChatClientOptions(applicationId = "demo"),
                storage = FileCacheStorage(directory),
            ) {
                "token"
            }
        try {
            ScriptedSocket.install(first)
            first.connect(longUser)
            first.sendMessage(channel, "after restart")
            awaitCondition { FileCacheStorage(directory).getAllKeys().any(::isQueueEntryKey) }
        } finally {
            first.close()
        }
        val next =
            KithwireChatClient(
                gateway,
                options = ChatClientOptions(applicationId = "demo"),
                storage = FileCacheStorage(directory),
            ) {
                "token"
            }
        try {
            val sockets = ScriptedSocket.install(next)
            next.connect(longUser)
            awaitCondition {
                sockets.flatMap { it.sent }.any { it.str("content") == "after restart" }
            }
            assertTrue(directory.listFiles()!!.all { it.name.length <= 255 })
        } finally {
            next.close()
        }
    }
}
