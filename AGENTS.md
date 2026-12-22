# AGENTS.md

This guide gives AI coding agents and contributors the scope, layout, invariants, and commands of Kithwire.

## Product Scope & Boundary

Kithwire is a generic, self-hosted framework for real-time messaging. Its scope is **channels**, **messages**, **participants**, **files**, **AI Agent Streams**, **Action Cards**, **signed webhooks**, and an **Admin Console**.

- Keep product domain rules out of the framework. Channel `type` and participant `role` are opaque strings that Kithwire never interprets.
- Use the terms in [CONTEXT.md](./CONTEXT.md).

## Repository Layout

| Path | Role |
|---|---|
| `packages/gateway` | Single-process Node.js 24 gateway on Effect 4: WebSocket `/ws`, Client REST `/chat/v1`, Admin API `/admin/v1`, Console files, and SQL migrations |
| `packages/console` | Static Next.js Admin Console that the gateway serves at `/console` |
| `packages/core` | `@kithwire/chat-core`: shared TypeScript protocol contract, WebSocket and REST client, reducers, offline send queue, and conformance fixtures |
| `packages/react` | `@kithwire/chat-react`: Web UIKit with `<KithwireChannel>`, hooks, and zero-specificity CSS tokens |
| `packages/react-native` | `@kithwire/chat-react-native`: React Native UIKit that Metro loads directly as TypeScript source |
| `packages/ios` | Swift Package Manager targets (`KithwireChat`, `KithwireChatUI`, iOS 15+) |
| `packages/android` | Kotlin Gradle modules (`chat-core`, `chat-ui`, `chat-ui-compose`, API 24+) |
| `packages/server` | `@kithwire/server`: zero-dependency client for the Admin API and verifier for webhook signatures |
| `examples/` | Sample apps for Web (Next.js 15), React Native, iOS, and Android, an Eve adapter, a load harness, and seed scripts |
| `docs/` | User guides, API references, wire protocol, design tokens, and the static site generator (`docs/site/`) |
| `deploy/` | Production Docker Compose stack (`deploy/docker-compose.yml` and `deploy/.env.example`) |
| `scripts/` | Dev and CI helpers, RustFS tools, design/conformance/native scripts, and `node --test` suites |

## Prerequisites

- **All work:** **Node.js 24.9.0+** (`.nvmrc`), **pnpm 9.15.4** (`packageManager`), and **Docker with Compose**.
- **Android:** **JDK 17** for Gradle, `avdmanager`, and the Android CLI tools.
- **iOS:** Xcode with an iOS Simulator runtime and CocoaPods. On Linux, Swift 6 runs the `KithwireChat` core tests.

## Architecture & Security Invariants

### Gateway (Effect 4 & PostgreSQL 16)
- **Effect 4 source of truth:** Effect 4 differs greatly from Effect 3. Before you write Effect code, run `pnpm effect:source`. It puts version `4.0.0`, which the `catalog:` in `pnpm-workspace.yaml` pins, in the gitignored `repos/effect`. Never import `effect/unstable/*` or add an unpinned Effect version range.
- **Durable fan-out:** Each message write commits atomically with its `message_outbox` row. A scoped dispatcher claims batches and sends `NOTIFY` on 256 fixed sharded topics (`msg_s00`–`msg_sff`). Four global topics carry other changes: `kithwire_membership`, `kithwire_auth`, `kithwire_control`, and `kithwire_users`. A connection never runs a dynamic `LISTEN` or `UNLISTEN`.
- **Postgres pooling:** One gateway uses 17 connections by default: 6 write, 4 read, 4 `LISTEN`, 1 outbox dispatcher, and 2 Console auth. The `LISTEN` lanes and the dispatcher need direct or session-pooled connections, never a transaction pooler.
- **Connection memory model:** An idle socket is a plain `ConnectionRecord` with one idempotent synchronous `release()`. Never keep a fiber, a scope, or setup context for each connection.
- **No `setTimeout`, `setInterval`, or `process.on`:** Only `index.ts` can use these in gateway source. The documented `setImmediate` yield in `db/listener-probe.ts` is the one other exception.

### Identity, Authorization & Audit
- **Three isolated credential planes:**
  1. **Users:** Users hold HS256 Kithwire session JWTs. The gateway validates `iss`, `aud`, and a `kid` from `SESSION_SIGNING_KEYS`. Send the token in `Authorization: Bearer` or `Sec-WebSocket-Protocol: kithwire-token.<jwt>`, never in a query string.
  2. **API keys:** Backends hold Application-scoped `kithwire_sk_` secrets. The database stores only a SHA-256 hash and a 15-char prefix, and `adminDecision` authorizes each request. No actor can grant, edit, roll, or revoke a key that holds grants the actor lacks.
  3. **Operators:** Operators hold Better Auth sessions, valid only on `/api/auth/*` and `/admin/v1/*`. Each Operator has per-Application roles (`viewer`, `moderator`, `manager`, `content_read`) or is a Deployment owner.
- **Fail-closed Content reads:** Every Admin API read of message history or an attachment URL writes `messages.read` to `audit_events` *before* it returns content. If the audit write fails, the read fails with `500`.
- **Rendering hints vs. access control:** `metadata.visible_to` is only a client hint for rendering. It is never an authorization boundary.
- **Secret hygiene:** `SESSION_SIGNING_KEYS`, `CONSOLE_AUTH_SECRET`, and `METRICS_BEARER_TOKEN` need at least 32 bytes and at least 8 distinct characters. They must not contain a published value from `packages/gateway/src/auth/secret-rules.ts`. Never commit real secrets, `.env` files, or seed output.
- **Webhooks:** The gateway signs each webhook with HMAC-SHA256 (`t=<unix>,v1=<hex>`). It applies the SSRF rules when you save a URL and again to every resolved IP at delivery. It never follows a redirect. AES-256-GCM seals the webhook secrets under the active `SESSION_SIGNING_KEYS`.

### Client SDKs & Admin Console
- **Protocol parity:** All four client SDKs implement one wire contract and pass the generated conformance fixtures in `packages/core/conformance/`. Wire payloads use `snake_case`. Validate them at the boundary, and never cast unvalidated JSON.
- **Auth lifecycle:** On `4001` or HTTP `401`, the client calls `getToken` once. A second refusal or a thrown `AuthError` sets the state to `unauthorized`, which blocks REST until `connect()`.
- **Agents & Streams:** Use only `Participant.isAgent` to select agent UI, never message metadata. Streams are ephemeral, and clients clear them on a disconnect or an idle timeout. A durable message with `clientMsgId = streamId` replaces the Stream in place. Never queue Card Actions offline.
- **Design tokens:** All four SDKs and the Console share the 14 palette roles in `docs/design/theme-source.json`. `pnpm design:check` verifies WCAG 2.2 AA contrast. Web SDK CSS uses zero-specificity `:where(...)` selectors and `--color-kithwire-*` variables.
- **Console cache & secret safety:**
  - Render the one-time secret dialogs (API keys and webhook secrets) above the conditional branches for empty and populated lists. If you do not, a list refetch can unmount an open secret.
  - When the Operator identity changes, keep only the exact `["me"]` query key. Never prefix-match `"me"`, because `"me"` is a valid Application ID.
- **Android compatibility:** The minimum is API 24. Guard API 26+ calls, such as `ValueAnimator.areAnimatorsEnabled()`, with a `Build.VERSION.SDK_INT` check. Keep the API 24 Robolectric tests.

## Generated Files (Never Edit By Hand)

Change the source and run the generator in the same commit. CI fails if the output does not match:

| Command | Source | Generated outputs |
|---|---|---|
| `pnpm conformance:generate` | `packages/core/src/protocol/`, gateway frame schemas, reducer | `packages/core/conformance/` + Swift & Kotlin test resources |
| `pnpm openapi:generate` | `packages/gateway/src/rest/api/` | `packages/gateway/openapi.json` |
| `pnpm design:generate` | `docs/design/theme-source.json` | Web/RN/iOS/Android/Console theme files + `docs/design/contrast-results.md` |

## Commands

```bash
# Fast verification (no Docker required)
pnpm verify:fast          # version + lint + typecheck + DB-free unit tests + design/conformance/OpenAPI checks
pnpm version:check        # verify lockstep SemVer across all JS/Android/iOS manifests
pnpm version:bump <ver>   # bump all manifests in lockstep and roll CHANGELOG.md
pnpm packages:verify      # pack all 4 npm packages and run clean-room ESM/CJS/TS smoke tests
pnpm lint                 # Biome across workspaces and scripts/
pnpm typecheck            # tsc across all packages + server doc snippet typecheck
pnpm test:unit            # DB-free Vitest unit tests
pnpm test:scripts         # node --test scripts/test/*.test.mjs scripts/native/*.test.mjs
pnpm docs:build           # Build static docs site (docs/site/dist/) and verify internal links/anchors
pnpm design:check         # Theme generation parity + 64 WCAG 2.2 AA contrast checks
pnpm conformance:check    # Wire protocol conformance parity
pnpm openapi:check        # OpenAPI spec parity

# Full build & integration tests (needs Docker Postgres 16 + RustFS)
pnpm build
pnpm test                 # Full Vitest suite (gateway integration tests DELETE domain tables!)

# Native SDKs
swift test                                                               # iOS core (macOS/Linux)
packages/android/gradlew -p packages/android :chat-core:test :chat-ui:testDebugUnitTest
scripts/native/check-format.sh swift                                     # Strict Swift format check
scripts/native/check-format.sh kotlin                                    # Kotlin format check
```

## Documentation & README Principles

Follow these six principles whenever writing or editing documentation:

1. **Strict separation by audience:**
   - **`README.md` (evaluating developers, 2-minute scan):** What Kithwire is, why use it, visual proof, fastest quickstart, SDK/guide index, high-level architecture + headline scale, status, and license. Keep internal DB mechanics (`message_outbox`, `NOTIFY` sharding, dispatcher internals), caveat dumps, and exhaustive config tables out.
   - **User docs (`docs/*.md`, Docs Site — developers integrating or self-hosting):** Installation, SDK usage, APIs, configuration, and production operations. Mention internal mechanisms only when they directly affect a user or operator decision (e.g., single-gateway topology or Postgres session-pooling requirements).
   - **Contributor docs (`docs/contributing/*.md` — people modifying Kithwire):** Internal architecture, outbox/dispatcher mechanics, testing, conventions, and known trade-offs.
2. **Outcome first, mechanism second (or omitted):** Lead with what the user gets or must do, not how Postgres or the gateway implements it.
3. **Honest, never defensive:** State limits and trade-offs plainly in one place. Every benchmark, limit, and behavior must match current code and measured runs.
4. **Plain, direct technical prose:** Use ASD-STE100 as discipline (short sentences, active voice, one instruction per step, consistent terms from [CONTEXT.md](./CONTEXT.md), zero marketing fluff) without robotic phrasing or unnatural circumlocutions.
5. **Show, don't narrate:** Prefer runnable, typechecked examples, tables, and diagrams over repetitive prose. Never repeat in prose what a diagram, table, or code snippet already shows.
6. **README shape:** Hero → Why Kithwire → Quickstart → Integrate / SDKs & Guides → Architecture & Scale → Status, Development & License.

## Testing & Documentation Rules

- **Outcome-driven tests:** Assert results that you can observe: wire frames, HTTP responses, Postgres rows, and rendered UI. Never mock Postgres or `LISTEN`/`NOTIFY` in gateway integration tests. Do not use fixed sleeps or conditional assertions.
- **Regression tests:** Every bug fix needs a test that fails without the fix.
- **Typechecked doc snippets:** `scripts/test/doc-snippets.test.mjs` compares TypeScript blocks, character for character, with compiled source files. It covers `README.md`, `docs/getting-started.md`, `docs/react-web-*.md`, `docs/react-native-*.md`, and the package READMEs. `packages/server/scripts/check-docs.mjs` compiles the server SDK examples.
- **SQL migrations:** Add a new numbered SQL file in `packages/gateway/sql/`. Never change a released migration.

## End-to-End Verification

For browser, Console, React Native, iOS, Android, accessibility, recovery, and release checks, load and follow [.agents/skills/kithwire-verify/SKILL.md](./.agents/skills/kithwire-verify/SKILL.md).
