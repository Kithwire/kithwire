# iOS Integration (Swift)

The iOS SDK is native Swift for iOS 15+, and you install it with Swift Package Manager. It has no React Native bridge and no binary dependencies. The package contains two libraries:

- **`KithwireChat`:** The core client, WebSocket transport, REST client, offline send queue, and `AsyncStream` events.
- **`KithwireChatUI`:** Complete channel (`KithwireChannelViewController`, `KithwireChannelView`) and channel list (`KithwireChannelListViewController`, `KithwireChannelListView`) screens for UIKit and SwiftUI.

## Installation

1. In Xcode, add the Swift package `https://github.com/Kithwire/kithwire.git` (version `0.3.1` or newer), or declare it in `Package.swift`:

```swift
dependencies: [
    .package(url: "https://github.com/Kithwire/kithwire.git", from: "0.3.1")
]
```

2. Link **`KithwireChatUI`** for the complete screen, or **`KithwireChat`** to build your own UI.

## Quick start

```swift
import KithwireChat
import KithwireChatUI

// Run client/UI operations on MainActor. Supply a fresh token on every request/reconnect.
let storage = try FileCacheStorage(directory: userSpecificCacheDirectory)
let client = KithwireChatClient(
    baseURL: URL(string: "https://your-gateway.example")!,
    storage: storage
) { try await sessionService.freshToken() }
try await client.connect(userId: currentUserId)
let screen = KithwireChannelViewController(client: client, channelId: channelId)
navigationController?.pushViewController(screen, animated: true)
```

**SwiftUI:** Embed `KithwireChannelView(client:channelId:theme:)`, which wraps the same UIKit controller. If SwiftUI hosts the view directly, add `.ignoresSafeArea(.container, edges: .bottom)`. The composer background then continues below the home indicator.

**Shared client:** To use one client across your app, call `KithwireChat.configure(baseURL:tokenProvider:options:storage:session:)`.

**Lifecycle checklist:**
- Give each user a separate `FileCacheStorage` directory. `FileCacheStorage` hashes its keys, so a key can have any length.
- On logout, call `disconnect()`, then `clearStoredSends(storage, gatewayUrl, applicationId, userId)`. If you do not clear these unsent messages, the client sends them the next time that user signs in.
- When you no longer need a client, call `close()`.
- **Push:** Kithwire pushes new Messages only to a User with no open connection. Thus register the device for push after sign-in, unregister it on logout, and disconnect while your app is in the background. See [Push notifications](push-notifications.md).
- For an inbox with live unread counts, present `KithwireChannelListViewController(client:onSelectChannel:)` (UIKit) or `KithwireChannelListView(client:onSelectChannel:)` (SwiftUI), or pass channel IDs directly to `KithwireChannelViewController`.

## Core API

```swift
let pending = client.sendMessage(channelId: channelId, content: "Hello")
let optimistic = pending.localMessage
let confirmed = try await pending.task.value
let page = try await client.getMessages(channelId, before: olderThan, limit: 50)
for await messages in client.messages(channelId: channelId).updates() {
    // Render current collection; task cancellation detaches the observer.
}
```

- **Operations:** The client lists channels (`listChannels(_:)`), reads unread totals (`getUnreadSummary(_:)`), manages channels and participants, reads and searches history, and edits and deletes messages. It also sends typing signals, read receipts, Streams, and Card Actions. Use `KithwireChannelListStore` (`@MainActor ObservableObject`) to bind live channel lists and unread badges to custom UI.
- **Observation:** `events()` returns an `AsyncStream<ChatEvent>`. `onEvent` returns an observer token, which you pass to `removeObserver` to stop. Message collections also support `MessageCollectionDelegate`.
- **Errors and retries:** `KithwireError.code` contains the gateway error code. For example, `4001` means that WebSocket authentication failed. To send a failed message again, call `retry(message)`, which keeps the same idempotency key (`clientMsgId`).

## Modules, theming, and localization

- **Module overrides:** Replace `KithwireModuleSet.header`, `.list`, `.input`, `.statusEmpty`, or `.statusLoading` before you create `KithwireChannelViewController`. Subclass the matching `KithwireChannelModule` component. Override `setupViews`, `setupLayouts`, and `setupStyles`, and call `super` in each one.
- **Navigation bar header:** In a `UINavigationController`, the header becomes the `titleView`. It uses Auto Layout (`translatesAutoresizingMaskIntoConstraints = false`) and limits Dynamic Type to `.extraLarge`. A custom header must set its own size with constraints or `intrinsicContentSize`.
- **Theming:** Set `screen.theme = .standard(appearance: .system)` to follow the system Light and Dark modes. `.standard()` is always light, and an appearance of `.dark` is always dark. For one specific `UITraitCollection`, use `.standard(for: traitCollection)`.
- **Theme tokens:** `KithwireTheme` contains the 16 color tokens of the [Standard theme](design/standard-theme.md), plus spacing, radius, and Dynamic Type fonts.
- **Localization and icons:** Set `screen.strings` (`KithwireStringSet`) and `screen.icons` before the view loads. If your language has its own plural rules, override the `activityComplete` closure.

## Custom cards and Agent Streams

- **Card registration:** Register your `CardRenderer` types in a `CardRegistry`, then pass the registry to the controller. Your entries override the built-in renderers.
- **Built-in cards:** The SDK renders `link_preview` and `action_card`, and accepts the legacy aliases `link` and `action`. These cards open only safe HTTP(S) links and show pending, error, and answered states. A card of an unknown type shows a fallback.
- **Visibility:** `visible_to` is only a display hint. It is not access control.
- **Agent extras:** The Agent UI follows `Participant.isAgent` and never reads message metadata. Subclasses of `KithwireTextMessageCell` override `configure(_:own:grouped:theme:strings:senderIsAgent:)`. To replace the built-in views, register the reserved keys `agent.reasoning` and `agent.activity` in `CardRegistry`.
- **Markdown:** `KithwireChatUI` shows the text of an Agent participant as Markdown (CommonMark), and the text of a person as typed. Only http(s) links open, in `SFSafariViewController`. To change this, override `renderContent(_:senderIsAgent:theme:)` in a subclass of `KithwireTextMessageCell`, and register the subclass on `screen.list.table` for the identifier `kithwire.text`.
- **Suggested replies:** An Agent can offer up to 10 short answers in `metadata.suggested_replies`, a list of strings. `KithwireChatUI` shows them as buttons below the newest message. A tap sends the text as an ordinary message of the user. For your own UI, call `SuggestedReplies.of(_:agentIds:)`.
- **One question at a time:** To stop new messages while your Agent works, set `sendsHeld` on the controller to `true`. The composer keeps the draft, and Send is disabled until you set it to `false`.
- **Message menu:** A long press on a message offers Reply, Edit, and Delete. To turn this off, set `messageMenuEnabled` on the controller to `false`.
- **Composer rows:** To show your own view above or below the composer, for example a status or a notice, override `setupViews` in a subclass of `KithwireChannelModule.Input`. Call `super`, then add the view to `rows`.
- **Agent senders:** `agentIds` on the controller lists the Agent participants. In your own card renderer, check it before you show a link: a person can also send a message of a custom type.
- **Streaming:** Each snapshot replaces the previous snapshot of the same kind. The client never caches a Stream. It clears the Stream on disconnect, or after 60 s without an update. To replace the Stream with a durable message, send that message with the same ID:

```swift
let streamId = UUID().uuidString
try client.streamMessage(channelId, streamId: streamId, kind: .text, text: "Working…")
_ = try await client.sendMessage(
    channelId: channelId, content: "Finished", clientMsgId: streamId
).task.value
```

## Offline storage, uploads, and networking

- **Cache:** `MessageCache` keeps 200 messages per channel for a maximum of 100 channels. Entries become stale after 24 h. The cache never stores signed attachment URLs.
- **Timeouts:** `ChatClientOptions` sets a default of 10 s to connect and 5 s to send.
- **Uploads:** `client.upload(channelId, fileName:mimeType:bytes:)` checks the file size and extension, then gets a presigned URL that is valid for 1 h. It uploads the bytes to storage and sends a file message. The gateway then copies the bytes to an immutable attachment key.
- **Media UI:** The screen includes Photos and Document pickers and downsampled image previews. `AVPlayer` plays video, and Quick Look opens PDF and office files. Signed URLs refresh automatically.
- **Custom `URLSession`:** For certificate pinning or proxy settings, inject a `URLSession` with your own `URLSessionDelegate`. Use HTTPS and WSS in production.

<details>
<summary>Identity resets, recovery, and delete-broadcast internals</summary>

- **Identity change:** An identity is `(baseURL, applicationId, userId)`. When the identity changes, the client clears its cache and cursors and closes the previous socket. Active REST and upload requests of the previous identity fail with `RequestSupersededError`. The client also emits `identity.reset` with the reason `switched`, `unauthorized`, or `signed_in`.
- **Refused tokens:** After a `4001` or HTTP `401`, the client calls `tokenProvider` one more time. If the gateway refuses the new token, or `tokenProvider` throws a `KithwireError` with code `4001`, the client becomes `unauthorized`. It then blocks REST until you call `connect()`.
- **Recovery:** To recover missed events, the client loads the latest 100 messages again, with a limited number of retries. HTTP `403` or `404` stops recovery for that channel but keeps its cached messages.
- **Deletes:** REST `DELETE` and WS `message.delete` both broadcast `{type: "message.deleted", id, channel_id}`. The gateway sends this event asynchronously through the outbox after the durable commit.

</details>

## Run and test locally

```sh
pnpm install --frozen-lockfile
node scripts/dev-credentials.mjs
docker compose up -d --wait postgres rustfs
pnpm db:migrate && pnpm rustfs:setup
pnpm --filter @kithwire/chat-core build
pnpm app:create demo Demo
pnpm example:services
# In another terminal:
pnpm seed
node scripts/native/prepare-samples.mjs
open examples/ios/KithwireSample.xcodeproj
xcodebuild -scheme Kithwire-Package -destination 'platform=iOS Simulator,name=<SIMULATOR_NAME>' test
```

- `swift test` runs the core tests on macOS. The UIKit tests run on the iOS Simulator. If `examples/seed-output.json` does not exist, the gateway integration tests skip automatically.
- The fixtures for rich-media QA use `ffmpeg`. Create them with `node scripts/native/seed-ui-fixtures.mjs`, then rebuild the sample.
- For the frames that the client and gateway exchange, see [Wire protocol](protocol.md).
