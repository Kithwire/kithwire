# Changelog

All notable changes to Kithwire are documented here. Kithwire follows [Semantic Versioning](https://semver.org/) in lockstep across the gateway, Admin Console, and all client/server SDKs.

## Unreleased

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
