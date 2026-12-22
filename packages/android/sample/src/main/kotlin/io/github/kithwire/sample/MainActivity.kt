package io.github.kithwire.sample

import android.os.Bundle
import android.widget.*
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import io.github.kithwire.chat.*
import io.github.kithwire.uikit.*
import kotlinx.coroutines.launch

class MainActivity : AppCompatActivity() {
    override fun onCreate(state: Bundle?) {
        // Appearance: System follows the device (Theme.Kithwire.DayNight); Light and Dark pin it.
        val preferences = getSharedPreferences("appearance", MODE_PRIVATE)
        val appearance =
            intent.getStringExtra("appearance") ?: preferences.getString("appearance", "system")!!
        setTheme(
            when (appearance) {
                "light" -> io.github.kithwire.uikit.R.style.Theme_Kithwire_Light
                "dark" -> io.github.kithwire.uikit.R.style.Theme_Kithwire_Dark
                else -> io.github.kithwire.uikit.R.style.Theme_Kithwire_DayNight
            }
        )
        super.onCreate(
            null
        ) // The demo recreates its sign-in screen; SDK fragments remain lifecycle-aware.
        val root = LinearLayout(this)
        root.orientation = LinearLayout.VERTICAL
        val space = (20 * resources.displayMetrics.density).toInt()
        root.setPadding(space, space, space, space)
        setContentView(ScrollView(this).apply { addView(root) })
        val title = TextView(this)
        title.text = "Kithwire"
        title.textSize = 24f
        root.addView(title)
        root.addView(
            Button(this).apply {
                text = "Appearance: ${appearance.replaceFirstChar { it.uppercase() }}"
                isAllCaps = false
                minHeight = (48 * resources.displayMetrics.density).toInt()
                setOnClickListener {
                    val next =
                        when (appearance) {
                            "system" -> "light"
                            "light" -> "dark"
                            else -> "system"
                        }
                    preferences.edit().putString("appearance", next).apply()
                    intent.removeExtra("appearance")
                    recreate()
                }
            }
        )
        val status = TextView(this)
        val seed =
            runCatching {
                    kithwireJson.parseToJsonElement(
                        assets.open("seed.json").bufferedReader().readText()
                    )
                }
                .getOrElse {
                    status.text = "Run pnpm seed and node scripts/native/prepare-samples.mjs"
                    root.addView(status)
                    return
                }
        for (user in seed.array("users")) for (channel in seed.array("channels")) {
            val button = Button(this)
            button.isAllCaps = false
            button.minHeight = (56 * resources.displayMetrics.density).toInt()
            button.text = "${user.str("displayName")} · ${channel.str("name")}"
            root.addView(button)
            button.setOnClickListener {
                lifecycleScope.launch {
                    status.text = ""
                    try {
                        KithwireChat.init(
                            this@MainActivity,
                            object : KithwireChatAdapter {
                                override val baseUrl = seed.str("gatewayUrl")
                                override val userId = user.str("id")

                                override suspend fun tokenProvider() = user.str("token")
                            },
                        )
                        KithwireChat.client.connect(user.str("id"))
                        val cards = CardRegistry()
                        val container = FrameLayout(this@MainActivity)
                        container.id = 0x5016
                        setContentView(container)
                        supportFragmentManager
                            .beginTransaction()
                            .replace(
                                container.id,
                                KithwireChannelFragment.Builder(channel.str("id"))
                                    .cards(cards)
                                    .build(),
                            )
                            .commit()
                    } catch (e: Exception) {
                        status.text =
                            if (e is KithwireException && e.code == 4001)
                                "This demo session is no longer valid. Refresh the demo credentials and sign in again."
                            else e.message
                    }
                }
            }
        }
        for (user in seed.array("users")) {
            val button = Button(this)
            button.isAllCaps = false
            button.minHeight = (56 * resources.displayMetrics.density).toInt()
            button.text = "${user.str("displayName")} · Channels"
            root.addView(button)
            button.setOnClickListener {
                lifecycleScope.launch {
                    status.text = ""
                    try {
                        KithwireChat.init(
                            this@MainActivity,
                            object : KithwireChatAdapter {
                                override val baseUrl = seed.str("gatewayUrl")
                                override val userId = user.str("id")

                                override suspend fun tokenProvider() = user.str("token")
                            },
                        )
                        KithwireChat.client.connect(user.str("id"))
                        val cards = CardRegistry()
                        val container = FrameLayout(this@MainActivity)
                        container.id = 0x5016
                        setContentView(container)
                        val listFragment =
                            KithwireChannelListFragment.Builder().build().apply {
                                onSelectChannel = { selected ->
                                    supportFragmentManager
                                        .beginTransaction()
                                        .replace(
                                            container.id,
                                            KithwireChannelFragment.Builder(selected.id)
                                                .cards(cards)
                                                .build(),
                                        )
                                        .addToBackStack("channel")
                                        .commit()
                                }
                            }
                        supportFragmentManager
                            .beginTransaction()
                            .replace(container.id, listFragment)
                            .commit()
                    } catch (e: Exception) {
                        status.text =
                            if (e is KithwireException && e.code == 4001)
                                "This demo session is no longer valid. Refresh the demo credentials and sign in again."
                            else e.message
                    }
                }
            }
        }
        root.addView(status)
    }
}
