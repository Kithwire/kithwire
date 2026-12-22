package io.github.kithwire.uikit

import android.content.Context
import android.view.View
import io.github.kithwire.chat.*
import kotlinx.serialization.json.JsonObject
import okhttp3.OkHttpClient

interface KithwireChatAdapter {
    val baseUrl: String
    val userId: String

    /** Called per request/reconnect. Return a cached token and coalesce refreshes in the host. */
    suspend fun tokenProvider(): String

    val options: ChatClientOptions
        get() = ChatClientOptions()

    val okHttpClient: OkHttpClient
        get() = OkHttpClient()
}

object KithwireChat {
    lateinit var client: KithwireChatClient
        private set

    lateinit var adapter: KithwireChatAdapter
        private set

    fun init(context: Context, adapter: KithwireChatAdapter) {
        if (::client.isInitialized) client.close()
        this.adapter = adapter
        // Named by a digest, as FileCacheStorage names its files: any user id fits a file name.
        val userKey =
            java.security.MessageDigest.getInstance("SHA-256")
                .digest(adapter.userId.toByteArray())
                .joinToString("") { "%02x".format(it) }
        client =
            KithwireChatClient(
                adapter.baseUrl,
                adapter.options,
                FileCacheStorage(java.io.File(context.cacheDir, "kithwire/$userKey")),
                adapter.okHttpClient,
                adapter::tokenProvider,
            )
    }
}

fun interface CardRenderer {
    fun render(context: Context, message: Message, onAction: (String, JsonObject) -> Unit): View
}

class CardRegistry {
    private val renderers = mutableMapOf<String, CardRenderer>()

    fun register(type: String, renderer: CardRenderer) {
        renderers[type] = renderer
    }

    operator fun get(type: String?) = renderers[type]
}

class SharedPreferencesCacheStorage(context: Context, name: String = "kithwire_meta") :
    CacheStorage {
    private val preferences = context.getSharedPreferences(name, Context.MODE_PRIVATE)

    override fun getItem(key: String) = preferences.getString(key, null)

    override fun setItem(key: String, value: String) {
        check(preferences.edit().putString(key, value).commit())
    }

    override fun removeItem(key: String) {
        check(preferences.edit().remove(key).commit())
    }

    override fun getAllKeys() = preferences.all.keys.toList()
}
