# Android Integration (Kotlin)

The Android SDK is native Kotlin for API 24+, built on OkHttp and coroutines. It has no React Native dependency. Select the artifact that matches your UI:

- **`io.github.kithwire:chat-core`:** The core client, WebSocket and REST transport, offline send queue, and state as `StateFlow` and `SharedFlow`.
- **`io.github.kithwire:chat-ui`:** Android Views (`KithwireChannelFragment`, `KithwireChannelActivity`, `KithwireChannelListFragment`).
- **`io.github.kithwire:chat-ui-compose`:** Jetpack Compose screens (`KithwireChannelScreen`, `KithwireChannelListScreen`).

## Installation

Add the artifact you need from **Maven Central** (ensure `mavenCentral()` is in `dependencyResolutionManagement.repositories`):

```kotlin
dependencies {
    // Pick one:
    implementation("io.github.kithwire:chat-ui:0.3.1")          // Android Views (includes chat-core)
    // implementation("io.github.kithwire:chat-ui-compose:0.3.1") // Jetpack Compose (includes chat-ui)
    // implementation("io.github.kithwire:chat-core:0.3.1")       // Headless Kotlin core client only
}
```

Your project must use **JDK 17** and **Kotlin 2.x**. It must also enable core library desugaring, which supplies `java.time` on API 24–25:

```kotlin
android {
    compileOptions {
        isCoreLibraryDesugaringEnabled = true
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
dependencies { coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4") }
```

## Quick start

```kotlin
KithwireChat.init(applicationContext, object : KithwireChatAdapter {
    override val baseUrl = "https://your-gateway.example"
    override val userId = signedInUserId
    override suspend fun tokenProvider() = sessionService.freshToken()
})
lifecycleScope.launch {
    KithwireChat.client.connect(signedInUserId)
    supportFragmentManager.beginTransaction()
        .replace(containerId, KithwireChannelFragment.Builder(channelId).build())
        .commit()
}
```

- **Activity:** Start `KithwireChannelActivity` with the `channelId` intent extra.
- **Compose:** Embed `KithwireChannelScreen(channelId)` in a `FragmentActivity`.
- **Core client only:** For headless or JVM use, create `KithwireChatClient(baseUrl, options, storage, okHttpClient, tokenProvider)`.

**Lifecycle checklist:**
- `KithwireChat.init` gives each user separate file storage.
- On logout, call `disconnect()`, then `clearStoredSends(storage, gatewayUrl, applicationId, userId)`. If you do not clear these unsent messages, the client sends them the next time that user signs in.
- When you no longer need the client, call `close()`.
- **Push:** Kithwire pushes new Messages only to a User with no open connection. Thus register the device for push after sign-in, unregister it on logout, and disconnect while your app is in the background. See [Push notifications](push-notifications.md).
- For an inbox with live unread counts, use `KithwireChannelListFragment` (Views), `KithwireChannelListScreen` (Compose), or `KithwireChannelListStore` (`StateFlow`), or pass channel IDs directly to `KithwireChannelFragment`.

## Core API and state

```kotlin
val pending = client.sendMessage(channelId, "Hello")
val optimistic = pending.localMessage
val confirmed = pending.result.await()
val page = client.getMessages(channelId, before = olderThan, limit = 50)
client.messages(channelId).collect { messages -> /* render */ }
```

- **Flows:** `connectionState` and `messages(channelId)` are `StateFlow` objects; `KithwireChannelListStore` exposes `state` (`ChannelListState`) and `unreadState` (`UnreadSummaryState`) as `StateFlow`s backed by `listChannels` and `getUnreadSummary`. `events` is a `SharedFlow` of typed event names with lossless JSON payloads. Collect all of them inside `repeatOnLifecycle`.
- **ViewModel:** `ChannelViewModel` holds the messages, participants, typing state, receipts, connection state, loading state, errors, and title of a channel.
- **Factories:** To supply your own classes, override the factories in `KithwireViewModelProviders`, `KithwireAdapterProviders`, and `KithwireFragmentProviders`.
- **Errors and retries:** `KithwireException.code == 4001` means that authentication failed. To send a failed message again, call `retry(message)`, which keeps the same idempotency key (`clientMsgId`).

## Modules, theming, and localization

- **Modules:** `ChannelModule` combines `HeaderComponent`, `MessageListComponent`, `MessageInputComponent`, and `StatusComponent`. To replace a component, set its factory in `KithwireModuleProviders` before you create the fragment.
- **Theming:** Apply `Theme.Kithwire.Light`, `Theme.Kithwire.Dark`, or `Theme.Kithwire.DayNight` to the host activity before it inflates its views. Compose inherits this theme.
- **Theme tokens:** You can override each of the 16 `kithwire_*` attributes, for example `kithwire_primary`, `kithwire_controlBorder`, `kithwire_focus`, or `kithwire_warning`. See [Theming & tokens](design/standard-theme.md).
- **Localization:** Override the `kithwire_*` string resources in your app, which include the accessibility states `kithwire_expanded` and `kithwire_collapsed`. Keep `kithwire_activity_complete` and `kithwire_pages` as `<plurals>`, not `<string>`.
- **Sender names:** `MessageListAdapter.resolveUser` uses the first name that it finds. It looks in the loaded message profiles (`nickname`, then `name`), then in the participant metadata. If neither has a name, it shows the User ID.
- **Attachment pickers:** The composer opens Photo Picker for media and `ACTION_OPEN_DOCUMENT` for documents.

## Custom cards and Agent Streams

- **Card registration:** Register your `CardRenderer` types in `CardRegistry`. `render(context, message, onAction)` returns a `View`.
- **Built-in cards:** The SDK renders `link_preview` and `action_card`, and accepts the legacy aliases `link` and `action`. These cards open only safe HTTP(S) links with an ASCII or dotted-quad host, and show pending, error, and answered states. If two actions have the same ID, only the first one appears. A card of an unknown type shows a fallback.
- **Visibility:** `visible_to` is only a display hint. It is not access control.
- **Agent extras:** `AgentExtras.of` checks only `Participant.isAgent` and never reads message metadata. To replace the built-in views, register the reserved keys `agent.reasoning` and `agent.activity` in `CardRegistry`.
- **Markdown:** `chat-ui` shows the text of an Agent participant as Markdown (CommonMark), and the text of a person as typed. Only http(s) links open. To change this, override `MessageListAdapter.renderContent` and set your adapter in `KithwireAdapterProviders.messages`.
- **Suggested replies:** An Agent can offer up to 10 short answers in `metadata.suggested_replies`, a list of strings. `chat-ui` shows them as buttons below the newest message. A tap sends the text as an ordinary message of the user. For your own UI, call `SuggestedReplies.of(messages, agentIds)`.
- **One question at a time:** To stop new messages while your Agent works, set `ChannelViewModel.sendsHeld` to `true`. The composer keeps the draft, and Send is disabled until you set it to `false`.
- **Streaming:** Each snapshot replaces the previous snapshot of the same kind. The client clears a Stream on disconnect, or after 60 s without an update. To replace the Stream with a durable message, send that message with the same ID:

```kotlin
val id = UUID.randomUUID().toString()
client.streamMessage(channelId, id, StreamKind.text, "Working…")
client.sendMessage(channelId, "Finished", clientMsgId = id).result.await()
```

## Offline storage, uploads, and networking

- **Cache:** By default, `MessageCache` keeps 200 messages per channel for a maximum of 100 channels. Entries become stale after 24 h. The cache never stores signed URLs.
- **Storage:** `FileCacheStorage` writes each file atomically. For a small set of keys, you can use `SharedPreferencesCacheStorage`.
- **Timeouts:** `ChatClientOptions` sets a default of 10 s to connect and 5 s to receive an acknowledgement.
- **Uploads:** `client.upload(channelId, fileName, mimeType, bytes)` checks the file extension and size, then gets a presigned URL that is valid for 1 h. It uploads the bytes to storage and sends a file message. The gateway then copies the bytes to an immutable key.
- **Media UI:** The built-in viewer shows video, images, and PDFs. Office documents open in another app, or you can share them, through a scoped `FileProvider`. Signed URLs refresh automatically when you open an attachment or try again.
- **Security:** For certificate pinning or interceptors, inject your own `OkHttpClient`. Use HTTPS and WSS in production.

<details>
<summary>Identity resets, recovery, and delete-broadcast internals</summary>

- **Identity change:** When the identity changes, the client clears its cache and cursors and closes the previous socket. Active REST and upload calls of the previous identity fail with `RequestSupersededException`. The client also emits `identity.reset` with the reason `switched`, `unauthorized`, or `signed_in`.
- **Refused tokens:** After a `4001` or HTTP `401`, the client calls `tokenProvider` one more time. If the gateway refuses the new token, or `tokenProvider` throws a `KithwireException` with code `4001`, the client becomes `unauthorized`. It then blocks REST until you call `connect()`.
- **Recovery:** To recover missed events, the client loads the latest 100 messages again, with a limited number of retries. HTTP `403` or `404` stops recovery for that channel but keeps its cached messages.
- **Deletes:** REST `DELETE` and WS `message.delete` both broadcast `{type: "message.deleted", id, channel_id}`. The gateway sends this event asynchronously through the outbox after the durable commit.

</details>

## Run and test locally

1. Start the services and seed the data. [Quickstart](site/quickstart.md) gives the commands.
2. Make **JDK 17** active in the terminal that runs Gradle and the Android tools. On macOS, run `export JAVA_HOME="$(/usr/libexec/java_home -F -v 17)"`.
3. Build the sample, forward the ports, and start the app:

```sh
node scripts/native/prepare-samples.mjs
export KITHWIRE_TEST_SEED="$PWD/examples/seed-output.json"
cd packages/android
./gradlew :chat-core:test :chat-ui:testDebugUnitTest :sample:assembleDebug
adb -s "$ANDROID_SERIAL" reverse tcp:3100 tcp:3100
adb -s "$ANDROID_SERIAL" reverse tcp:9000 tcp:9000
adb -s "$ANDROID_SERIAL" install sample/build/outputs/apk/debug/sample-debug.apk
adb -s "$ANDROID_SERIAL" shell am start -n io.github.kithwire.sample/.MainActivity
```

The emulator must reach both `:3100` (gateway) and `:9000` (RustFS), because presigned attachment URLs point to RustFS. To run the Espresso test with two clients, use this command:

```sh
./gradlew :sample:connectedDebugAndroidTest \
  -Pandroid.injected.device.serial="$ANDROID_SERIAL" \
  -Pandroid.testInstrumentationRunnerArguments.class=io.github.kithwire.sample.SimulatorTest#twoClientConversationOnEmulator
```

Debug builds contain development sessions, so use a disposable emulator. After the test run, remove the port forwards and the sessions.

The rich-media fixtures use `ffmpeg`. Create them with `node scripts/native/seed-ui-fixtures.mjs`. For the frames that the client and gateway exchange, see [Wire protocol](protocol.md).
