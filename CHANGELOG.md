# Changelog

All notable changes to Kithwire are documented here. Kithwire follows [Semantic Versioning](https://semver.org/) in lockstep across the gateway, Admin Console, and all client/server SDKs.

## Unreleased

### Added

- **Push notifications:** The gateway notifies Users who are offline of new Messages, through the Firebase project of each Application (Android, iOS, and web). See [Push notifications](docs/push-notifications.md).
  - **Console:** Application → **Push notifications** stores the Firebase service account, turns push on or off, shows the last error, and sends a test. It needs the new `push.manage` permission, which every Manager holds. Message text stays out of notifications until you turn it on, which also needs `messages.read`.
  - **Gateway:** Migration `023_push_notifications.sql`, the routes `POST /chat/v1/push/devices` and `POST /chat/v1/push/devices/unregister`, and the Admin API under `/admin/v1/applications/:app/push`. The private key is encrypted under the session signing keys, and `webhooks:secrets` now covers it too. A sender sets `metadata.push` to `false` to send a Message without a push. The gateway needs outbound HTTPS to `oauth2.googleapis.com` and `fcm.googleapis.com`.
  - **Client SDKs:** `registerPushDevice` and `unregisterPushDevice` on every client, and `KithwirePush` (Android, iOS) or `parseKithwirePush` (TypeScript) to read a push. Your app must disconnect while it is in the background, because a connected User gets no push.
  - **Server SDK:** `kithwire.push.get`, `save`, `remove`, and `test`.
- **iOS (`KithwireChat`, `KithwireChatUI`):**
  - Agent messages render as Markdown in the timeline, and as plain text without the syntax in channel list previews. Only http(s) links open, and VoiceOver offers each link as an action. Override `KithwireTextMessageCell.renderContent` to change it.
  - Suggested replies: an Agent message with `metadata.suggested_replies` shows them as outlined buttons in the primary colour while it is the newest message. `SuggestedReplies.of` gives the same list to a custom UI.
  - `KithwireChannelViewController.sendsHeld` lets a host hold sends, for example while an Agent answers.
  - `KithwireChannelViewController.messageMenuEnabled` turns off the long-press menu, `agentIds` is public to read, and `KithwireChannelModule.Input.rows` takes the host's own composer rows.
- **Android (`chat-core`, `chat-ui`):**
  - Agent messages render as Markdown (CommonMark) in the timeline, and as plain text without the syntax in channel list previews. Only unambiguous http(s) links open, and TalkBack offers each link as a row action. Override `MessageListAdapter.renderContent` to change it. `chat-ui` now depends on `org.commonmark:commonmark`.
  - Suggested replies: an Agent message with `metadata.suggested_replies` shows them as outlined buttons in the primary colour while it is the newest message. `SuggestedReplies.of` gives the same list to a custom UI.
  - `ChannelViewModel.sendsHeld` lets a host hold sends, for example while an Agent answers.

## [0.3.1] - 2026-12-23

### Changed

- **Channel list UI polish & Standard design-system parity:**
  - **iOS (`KithwireChatUI`):** Fixed `KithwireUnreadBadgeView` Auto Layout so single-digit pills stay compact (`22×22 pt` default) without stretching on short previews or compressing at AX5 Dynamic Type; replaced SwiftUI `.buttonStyle(.plain)` with an opaque pressed-row style preserving unread badge contrast (`5.21:1` Light / `6.93:1` Dark); fixed UIKit row selection highlight (`contentView.backgroundColor = .clear`); aligned UIKit and SwiftUI preview fonts, semibold badges, `72 pt` inset dividers, AX5 stacked timestamps, and outlined Retry buttons.
  - **Android (`chat-ui`, `chat-ui-compose`):** Replaced the boxed header `Refresh` button and floating total unread pill with a clean `56 dp` `Channels` header, native `SwipeRefreshLayout` pull-to-refresh in Views (populated and empty lists) + pure-Foundation touch-gated pull-to-refresh in Compose, TalkBack custom refresh actions, visible `2 dp` `kithwire_focus` keyboard focus rings, Standard human (`bubbleIncoming`/`primary`) and direct-agent (`text`/`surface`) avatar tokens, primary-tinted progress spinners, `72 dp` inset dividers, and unread preview text contrast. Internal layout IDs `R.id.kithwire_channel_list_refresh` and `R.id.kithwire_channel_list_unread_badge` were removed from `kithwire_fragment_channel_list.xml` (replaced by `R.id.kithwire_channel_list_swipe_refresh`); host apps should read `store.unreadState` for navigation/tab unread badges.
  - **React Web (`@kithwire/chat-react`, `examples/web`):** Centered standalone `<KithwireChannelList>` empty/loading/error overlays with `safe center`, added `box-sizing: border-box` on unread badges, matched the 1:1 `participantCount <= 2` direct-agent avatar rule across all SDKs, and replaced the oversized Web demo Appearance `<select>` with an accessible compact `Auto | Light | Dark` footer radiogroup.
  - **React Native (`@kithwire/chat-react-native`):** Aligned unread channel title weight to `600`.
  - **Verification skill (`.agents/skills/kithwire-verify/SKILL.md`):** Added mandatory Section 4 Visual Screenshot Verification across Light/Dark themes and screen states before merge or release.

## [0.3.0] - 2026-12-22

### Added

- **End-user channel list and unread counts:**
  - **Gateway:** Added `GET /chat/v1/channels` (keyset-paginated inbox ordered by latest activity, preview participants, last non-deleted message, per-channel unread counts capped at `99+`) and `GET /chat/v1/channels/unread` (bounded total unread summary), governed by the new `channel.list` policy action and per-channel `channel.read` filtering, backed by migration `022_inbox_indexes.sql`.
  - **Core (`@kithwire/chat-core`) & Conformance:** Added `listChannels`, `getUnreadSummary`, `ChannelSummary`, `ChannelListPage`, `UnreadSummary`, cross-SDK `channelListReducer` conformance vectors, and live `createChannelListController` / `createUnreadSummaryController`.
  - **React & React Native (`@kithwire/chat-react`, `@kithwire/chat-react-native`):** Added `useChannels`, `useTotalUnreadCount`, and `<KithwireChannelList>`.
  - **iOS (`KithwireChat`, `KithwireChatUI`):** Added `listChannels`, `getUnreadSummary`, `channelListReducer`, `KithwireChannelListStore`, `KithwireChannelListViewController` (UIKit), and `KithwireChannelListView` (SwiftUI).
  - **Android (`chat-core`, `chat-ui`, `chat-ui-compose`):** Added `listChannels`, `getUnreadSummary`, `channelListReducer`, `KithwireChannelListStore`, `KithwireChannelListFragment` (Views), and `KithwireChannelListScreen` (Jetpack Compose).

## [0.2.0] - 2026-12-22

### Initial public release

- **Gateway (`@kithwire/gateway`):** One Node.js 24 process serves WebSocket (`/ws`) and REST (`/chat/v1`, `/admin/v1`) on Effect 4, PostgreSQL 16, and S3-compatible object storage (RustFS for local development).
- **Admin Console (`@kithwire/console`):** Static Next.js UI served at `/console` with per-application RBAC (`viewer`, `moderator`, `manager`, `content_read`), scoped `kithwire_sk_` API keys, signed webhooks, and fail-closed audit logging on conversation reads.
- **Client SDKs:**
  - **React (`@kithwire/chat-react`):** Drop-in `<KithwireChannel>`, composable hooks, zero-specificity CSS tokens, light/dark/system themes, localization, file uploads, Agent Streams, and interactive Action Cards.
  - **React Native (`@kithwire/chat-react-native`):** TypeScript UIKit for iOS and Android with an MMKV-backed offline send queue, module overrides, and lazy native services.
  - **iOS (`KithwireChat`, `KithwireChatUI`):** Native Swift Package Manager targets for UIKit and SwiftUI on iOS 15+.
  - **Android (`io.github.kithwire:chat-core`, `chat-ui`, `chat-ui-compose`):** Native Kotlin libraries for Views and Jetpack Compose on API 24+ with OkHttp and coroutines.
- **Server SDK (`@kithwire/server`):** Zero-dependency TypeScript client for the Admin API and Web Crypto HMAC-SHA256 webhook signature verifier (`@kithwire/server/webhooks`).
- **AI Agents & Webhooks:** Ephemeral Agent Streams (`text`, `reasoning`, `activity`), Action Cards, per-user rate-limit multipliers, durable HMAC-SHA256 webhooks with SSRF protection, and a reference Eve adapter (`examples/eve-channel`).
- **Documentation site (`docs/site/`):** Searchable static site with light/dark product screenshots, integration guides, wire protocol spec, and OpenAPI-generated HTTP API reference.
