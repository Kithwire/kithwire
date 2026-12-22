package io.github.kithwire.chat

import java.io.File
import java.security.MessageDigest
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*

interface CacheStorage {
    fun getItem(key: String): String?

    fun setItem(key: String, value: String)

    fun removeItem(key: String)

    fun getAllKeys(): List<String>
}

/**
 * Keeps each item in its own file under [directory]. A file is named by the SHA-256 of its key, so
 * a key of any length fits a file system's name limit, and begins with the key itself (as a JSON
 * string on the first line): that is how [getAllKeys] lists keys, and a file that holds another key
 * is never taken for this one's value.
 */
class FileCacheStorage(private val directory: File) : CacheStorage {
    init {
        require(directory.mkdirs() || directory.isDirectory)
    }

    private fun file(key: String) =
        File(
            directory,
            MessageDigest.getInstance("SHA-256").digest(key.toByteArray()).joinToString(
                "",
                postfix = ENTRY,
            ) {
                "%02x".format(it)
            },
        )

    /** The key a file holds and its value, or null when it is not one of these files. */
    private fun read(file: File): Pair<String, String>? {
        val text = runCatching { file.readText() }.getOrNull() ?: return null
        val line = text.indexOf('\n').takeIf { it >= 0 } ?: return null
        val key =
            runCatching { kithwireJson.parseToJsonElement(text.substring(0, line)).jsonPrimitive }
                .getOrNull()
                ?.takeIf { it.isString }
                ?.content ?: return null
        return key to text.substring(line + 1)
    }

    @Synchronized
    override fun getItem(key: String) =
        file(key).takeIf { it.exists() }?.let(::read)?.takeIf { it.first == key }?.second

    @Synchronized
    override fun setItem(key: String, value: String) {
        val target = file(key)
        val tmp = File.createTempFile("kithwire", ".tmp", directory)
        try {
            tmp.writeText(JsonPrimitive(key).toString() + "\n" + value)
            check(tmp.renameTo(target)) { "Atomic cache write failed" }
        } finally {
            tmp.delete()
        }
    }

    @Synchronized
    override fun removeItem(key: String) {
        val target = file(key)
        if (read(target)?.first == key) target.delete()
    }

    @Synchronized
    override fun getAllKeys() =
        directory
            .listFiles()
            .orEmpty()
            .filter { it.name.endsWith(ENTRY) }
            // A file whose name is not its key's digest holds no key of this storage.
            .mapNotNull { file -> read(file)?.first?.takeIf { file(it).name == file.name } }

    private companion object {
        const val ENTRY = ".entry"
    }
}

/**
 * One client's use of the app's storage, which ends when the client closes. Work the client had
 * under way can outlive [close] (a frame in its handler, a send being queued), and the app's next
 * client may own the same keys by then: nothing a closed client still does reaches them. [close]
 * returns once no write is in progress.
 */
internal class ClosableStorage(private val storage: CacheStorage) : CacheStorage by storage {
    private var closed = false

    @Synchronized
    override fun setItem(key: String, value: String) {
        if (!closed) storage.setItem(key, value)
    }

    @Synchronized
    override fun removeItem(key: String) {
        if (!closed) storage.removeItem(key)
    }

    @Synchronized
    fun close() {
        closed = true
    }
}

class MessageCache(
    private val storage: CacheStorage,
    private val options: ChatClientOptions = ChatClientOptions(),
) {
    @Synchronized
    fun load(channelId: String): List<Message> =
        runCatching {
                val entry =
                    kithwireJson.parseToJsonElement(
                        storage.getItem("kithwire_messages_$channelId") ?: return emptyList()
                    )
                if (System.currentTimeMillis() - entry.long("saved") >= options.staleThresholdMs) {
                    index.remove("kithwire_messages_$channelId")
                    storage.setItem("kithwire_cache_index", kithwireJson.encodeToString(index))
                    storage.removeItem("kithwire_messages_$channelId")
                    emptyList()
                } else
                    kithwireJson.decodeFromJsonElement<List<Message>>(
                        entry.objectValue("payload")["messages"] ?: JsonArray(emptyList())
                    )
            }
            .getOrDefault(emptyList())

    private val index: MutableMap<String, Long> by lazy {
        runCatching {
                kithwireJson.decodeFromString<Map<String, Long>>(
                    storage.getItem("kithwire_cache_index") ?: error("No index")
                )
            }
            .getOrElse {
                storage
                    .getAllKeys()
                    .filter { it.startsWith("kithwire_messages_") }
                    .associateWith {
                        runCatching {
                                kithwireJson
                                    .parseToJsonElement(storage.getItem(it) ?: "{}")
                                    .long("saved")
                            }
                            .getOrDefault(0)
                    }
            }
            .toMutableMap()
    }

    @Synchronized
    fun save(channelId: String, messages: List<Message>) {
        val entries = index
        val clean =
            messages
                .filterNot { it.isStream }
                .takeLast(options.maxMessagesPerChannel)
                .map { it.copy(attachments = it.attachments.map { a -> a.copy(url = null) }) }
        storage.setItem(
            "kithwire_messages_$channelId",
            obj(
                    "saved" to System.currentTimeMillis(),
                    "payload" to obj("messages" to kithwireJson.encodeToJsonElement(clean)),
                )
                .toString(),
        )
        entries["kithwire_messages_$channelId"] = System.currentTimeMillis()
        entries
            .toList()
            .sortedBy { it.second }
            .take((entries.size - options.maxChannels).coerceAtLeast(0))
            .forEach {
                storage.removeItem(it.first)
                entries.remove(it.first)
            }
        storage.setItem("kithwire_cache_index", kithwireJson.encodeToString(entries))
    }
}
