package io.github.kithwire.sample

import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.ContextThemeWrapper
import android.view.View
import android.widget.LinearLayout
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.kithwire.chat.*
import io.github.kithwire.uikit.BuiltInCardView
import io.github.kithwire.uikit.R
import java.io.File
import kotlinx.serialization.json.jsonObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Assume
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class VisualStateTest {
    private var originalFontScale: String? = null
    private var launchedExampleApp = false

    private fun shell(command: String): String =
        android.os.ParcelFileDescriptor.AutoCloseInputStream(
                InstrumentationRegistry.getInstrumentation()
                    .uiAutomation
                    .executeShellCommand(command)
            )
            .use { it.readBytes().toString(Charsets.UTF_8) }

    /**
     * Skips unless the React Native example app is installed. `pm` runs as the shell user, so
     * Android 11+ package visibility cannot hide the package from this check.
     */
    private fun assumeReactNativeExample() {
        Assume.assumeTrue(
            "Install the React Native example app (com.exampleapp)",
            shell("pm path com.exampleapp").trim().startsWith("package:"),
        )
        launchedExampleApp = true
    }

    private fun setFontScale(value: String) {
        if (originalFontScale == null)
            originalFontScale = shell("settings get system font_scale").trim()
        shell("settings put system font_scale $value")
    }

    /** Always restores the device, including after failures and skipped assumptions. */
    @After
    fun restoreDevice() {
        if (launchedExampleApp) shell("am force-stop com.exampleapp")
        originalFontScale?.let {
            shell(
                if (it.toFloatOrNull() == null) "settings delete system font_scale"
                else "settings put system font_scale $it"
            )
        }
    }

    @Test
    fun cardsAtNarrowWidthAndLargeText() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.runOnMainSync {
            for (dark in listOf(false, true)) for (large in listOf(false, true)) {
                val base = instrumentation.targetContext
                val config = Configuration(base.resources.configuration)
                config.fontScale = if (large) 2f else 1f
                val context =
                    ContextThemeWrapper(
                        base.createConfigurationContext(config),
                        if (dark) R.style.Theme_Kithwire_Dark else R.style.Theme_Kithwire_Light,
                    )
                val density = context.resources.displayMetrics.density
                val sheet =
                    LinearLayout(context).apply {
                        orientation = LinearLayout.VERTICAL
                        val attributes =
                            context.obtainStyledAttributes(intArrayOf(R.attr.kithwire_background))
                        setBackgroundColor(attributes.getColor(0, 0))
                        attributes.recycle()
                    }
                val meta =
                    kithwireJson
                        .parseToJsonElement(
                            """{"title":"Reserve a table?","actions":[{"id":"book","label":"Book a table"},{"id":"later","label":"Decide later"}]}"""
                        )
                        .jsonObject
                for (state in listOf("ready", "pending", "error", "complete")) {
                    val data =
                        if (state == "complete")
                            kithwireJson
                                .parseToJsonElement(
                                    """{"title":"Reserve a table?","_actions":[{"action":"book","user_id":"Bob"}]}"""
                                )
                                .jsonObject
                        else meta
                    val message =
                        Message(
                            id = 52,
                            channelId = "review",
                            senderId = "alice",
                            type = "custom",
                            customType = "action_card",
                            content =
                                "यह संदेश बड़े अक्षरों में भी पढ़ने योग्य होना चाहिए। Long localized text wraps without clipping.",
                            metadata = data,
                        )
                    val card =
                        BuiltInCardView(
                            context,
                            message,
                            pending = state == "pending",
                            error = if (state == "error") "Connection lost. Try again." else null,
                            onAction = { _, _ -> },
                            onOpen = {},
                        )
                    sheet.addView(
                        card,
                        LinearLayout.LayoutParams(-1, -2).apply {
                            bottomMargin = (16 * density).toInt()
                        },
                    )
                }
                sheet.measure(
                    View.MeasureSpec.makeMeasureSpec(
                        (288 * density).toInt(),
                        View.MeasureSpec.EXACTLY,
                    ),
                    View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED),
                )
                sheet.layout(0, 0, sheet.measuredWidth, sheet.measuredHeight)
                for (i in 0 until sheet.childCount) for (button in
                    (sheet.getChildAt(i) as BuiltInCardView).actionButtons) {
                    assertTrue("48dp target", button.height >= (48 * density).toInt())
                    assertTrue("Accessible name", button.text.isNotBlank())
                    assertTrue("No horizontal clipping", button.right <= sheet.width)
                }
                val bitmap = Bitmap.createBitmap(sheet.width, sheet.height, Bitmap.Config.ARGB_8888)
                sheet.draw(Canvas(bitmap))
                val name =
                    "android-${if(dark) "dark" else "light"}-${if(large) "large" else "normal"}.png"
                File(base.getExternalFilesDir(null), name).outputStream().use {
                    bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
                }
                bitmap.recycle()
            }
        }
    }

    @Test
    fun reactNativeLargeStates() {
        assumeReactNativeExample()
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        fun find(label: String): android.view.accessibility.AccessibilityNodeInfo? {
            fun search(
                node: android.view.accessibility.AccessibilityNodeInfo?
            ): android.view.accessibility.AccessibilityNodeInfo? {
                if (node == null) return null
                if (node.text?.toString() == label || node.contentDescription?.toString() == label)
                    return node
                for (i in 0 until node.childCount) search(node.getChild(i))?.let {
                    return it
                }
                return null
            }
            return search(automation.rootInActiveWindow)
        }
        fun waitFor(label: String): android.view.accessibility.AccessibilityNodeInfo {
            val end = System.currentTimeMillis() + 20000
            while (System.currentTimeMillis() < end) {
                find(label)?.let {
                    return it
                }
                Thread.sleep(100)
            }
            error("Missing accessible element: $label")
        }
        fun tap(label: String) {
            val node = waitFor(label)
            assertTrue(
                node.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK)
            )
        }
        // restoreDevice() resets the font scale and stops the app even if this test fails.
        setFontScale("1.5")
        shell("am force-stop com.exampleapp")
        shell("am start -n com.exampleapp/.MainActivity")
        Thread.sleep(3000)
        if (find("Sign in as Bob") != null) tap("Sign in as Bob")
        tap("Component review")
        waitFor("Text states")
        // Prime the emulator capture surface after the font-scale activity recreation.
        // Its first buffer can still contain the launcher despite the current UI tree.
        automation.takeScreenshot()?.recycle()
        for ((name, title) in
            listOf(
                "text" to "Text states",
                "cards" to "Card states",
                "files" to "File states",
                "agent" to "Agent states",
                "composer" to "Composer",
            )) {
            waitFor(title)
            if (name == "agent") {
                waitFor("Connection lost: failed")
                waitFor("Reading shared notes: running")
            }
            // Accessibility nodes can precede the navigation transition and SVG paint.
            automation.waitForIdle(300, 5000)
            Thread.sleep(500)
            val bitmap = checkNotNull(automation.takeScreenshot())
            File(
                    instrumentation.targetContext.getExternalFilesDir(null),
                    "rn-android-large-$name.png",
                )
                .outputStream()
                .use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
            bitmap.recycle()
            tap("Next state sheet")
        }
        // Exercise activity restoration with the screen stack still mounted.
        setFontScale("1.0")
        waitFor("Component review")
    }

    @Test
    fun themeConversation() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val args = InstrumentationRegistry.getArguments()
        val appearance = args.getString("appearance") ?: "light"
        val rn = args.getString("client") == "rn"
        if (rn) assumeReactNativeExample()
        val automation = instrumentation.uiAutomation
        fun find(label: String): android.view.accessibility.AccessibilityNodeInfo? {
            fun search(
                node: android.view.accessibility.AccessibilityNodeInfo?
            ): android.view.accessibility.AccessibilityNodeInfo? {
                if (node == null) return null
                if (node.text?.toString() == label || node.contentDescription?.toString() == label)
                    return node
                for (index in 0 until node.childCount) search(node.getChild(index))?.let {
                    return it
                }
                return null
            }
            return search(automation.rootInActiveWindow)
        }
        fun waitFor(label: String): android.view.accessibility.AccessibilityNodeInfo {
            val end = System.currentTimeMillis() + 20000
            while (System.currentTimeMillis() < end) {
                find(label)?.let {
                    return it
                }
                Thread.sleep(100)
            }
            automation.takeScreenshot()?.let { bitmap ->
                File(
                        instrumentation.targetContext.getExternalFilesDir(null),
                        "missing-theme-${if (rn) "rn" else "native"}-$appearance.png",
                    )
                    .outputStream()
                    .use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
                bitmap.recycle()
            }
            error("Missing element: $label")
        }
        fun tap(label: String) {
            var node = waitFor(label)
            while (!node.isClickable && node.parent != null) node = node.parent
            assertTrue(
                node.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK)
            )
        }
        var scenario: androidx.test.core.app.ActivityScenario<MainActivity>? = null
        try {
            if (rn) {
                shell("am force-stop com.exampleapp")
                shell("am start -n com.exampleapp/.MainActivity")
                Thread.sleep(2500)
                if (find("Sign in as Bob") != null) tap("Sign in as Bob")
                // The React Native example follows the device appearance.
                tap("Friday plans")
            } else {
                val intent =
                    android.content
                        .Intent(instrumentation.targetContext, MainActivity::class.java)
                        .putExtra("appearance", appearance)
                scenario = androidx.test.core.app.ActivityScenario.launch(intent)
                tap("Bob · Friday plans")
            }
            waitFor("Agreed. See you Friday!")
            automation.waitForIdle(300, 5000)
            automation.takeScreenshot()?.recycle()
            Thread.sleep(800)
            val bitmap = checkNotNull(automation.takeScreenshot())
            val prefix = if (rn) "rn-android" else "android"
            File(
                    instrumentation.targetContext.getExternalFilesDir(null),
                    "$prefix-$appearance-conversation.png",
                )
                .outputStream()
                .use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
            bitmap.recycle()
        } finally {
            scenario?.close()
        }
    }
}
