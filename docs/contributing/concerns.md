# Known Limitations & Architectural Trade-offs

This page records the limits, trade-offs, and deferred work in the Kithwire gateway, SDKs, Admin Console, and webhooks. Read it before you size a deployment or design around a guarantee.

## Gateway & Scaling

- **Single-process topology:** Kithwire supports one gateway process in production. Two gateways on the same Postgres both deliver persisted messages, but they share no memory. Each process keeps its own presence, typing indicators, rate limits, authorization snapshots, connection registry, and ephemeral AI agent Streams. [Self-hosting & operations](../operations.md) explains what a second gateway changes.
- **Post-commit outbox overhead:** The durable outbox adds WAL and vacuum load, and a pending row never expires.
  - Safety polling averages ~5.7 claims/s and 1 recovery check/s per gateway. Each gateway observes at most 10,000 pending IDs for recovery.
  - Delivery is asynchronous, and its order is best effort. A database crash can replay outbox deletions, so client reducers deduplicate by message ID.
  - A gateway opens at most 17 Postgres connections by default, or 15 when the Console and Better Auth are off.
- **LISTEN liveness & notification order:** The gateway fans out each `NOTIFY` in its own fiber. If one lookup takes longer than another, two messages can arrive out of order.
  - Listener probes (`LISTENER_PROBE_INTERVAL_MS=30000`, soft `2000`, hard `20000`) find a dead lane within ~50 s. Independently, a 60 s session sweep limits how long a missed revocation or removal can last.
  - A recovered lane resyncs the local channels and participants that changed after its last checkpoint, minus 2 s.
  - The gateway closes sockets instead if direct SQL deletes participants, or if one window holds more than 10,000 changes.
- **Authorization snapshot bounds:** The cache holds at most 500,000 member entries, 30,000 channels, 100 members per channel, and 1,000 policies by default. It never stores an ID that does not exist. `CHANNEL_MAX_MEMBERS` (default 100) applies only to additions, so a lower value removes no existing member.
- **Backpressure & setup admission:** When all 32 frame slots of a socket are full, the gateway pauses its reader. Heartbeats count that socket as alive until its frames drain, and the 10 s repository timeout limits that wait. `WS_MAX_CONCURRENT_SETUPS` (256) and `WS_MAX_SETUPS_PER_SECOND` (200/s, burst 32) shed load inside the gateway route only. HTTP parsing and proxy queues need their own limits.
- **Full-text search storage:** The stored `messages.search_vector` column makes the heap of the message table approximately two times larger. New rows stay in the GIN pending list until autovacuum merges them. A 2 s statement timeout limits each search.
- **Creator admin default:** `ChannelRepository.create` makes every client that creates a channel an admin of that channel.

## Storage & Uploads

- **Soft-deleted attachment retention:** A message deletion is a soft delete. The `attachments` row and the stored S3 object stay, so history, audit, and Admin attachment URLs continue to work. Kithwire has no automatic hard deletion. Your product must supply the retention policy.
- **Stray upload objects & bucket versioning:** Cleanup removes an unconsumed upload reservation and its object one hour after expiry. A `PUT` that completes later leaves an object under `uploads/` that no row names. Add an S3 or RustFS lifecycle rule that expires `uploads/` after 1 day. On a versioned bucket, add a second rule that expires noncurrent versions.
- **Upload copy overhead & budgets:** Each file message copies its upload to an immutable attachment key, with a limit of `MAX_UPLOAD_COPIES = 5` tries. That copy costs four more DB statements and four more storage requests than a text message. User budgets count declared pending bytes only, and no limit applies to total attached storage.

## AI Agents & Streams

- **Process-local Streams:** `Streams` (`ws/streams.ts`) keeps expiry timers and fan-out in memory. A gateway restart drops every active Stream. Clients clear the placeholder when they disconnect or when the Stream expires.
- **Shared per-user rate limits:** `RateLimiters.message` keeps one 30/min bucket per user for all channels and Card Actions. A message that the channel bucket refuses still spends from the bucket of its sender. For a high-volume agent, set a `rate_limit_multiplier` (1–100) with `PUT /admin/v1/applications/:app/users/:userId`. That request needs the `users.rate_limits` grant.
- **No participant `system` messages:** `message.send` and the client REST `POST` accept only `text`, `file`, and `custom`. Files go through REST only.
- **Card Action ordering:** The gateway broadcasts `card.actioned` directly, but a database trigger starts `message.updated`. Either one can arrive first. SDKs reconcile optimistic state by `user_id` + `at`, and again on reconnect.
- **Eve adapter (`examples/eve-channel`):** Socket mode needs one long-lived process, because Stream state and the map of open inputs stay in memory. Webhook mode supports many replicas if the caller supplies a store for event claims. The default Stream budget of 8 frames/s fits inside the gateway's 10/s bucket (`RATE_LIMIT_STREAM_FRAMES_PER_USER_PER_SEC`).

## Webhooks

- **At-least-once, best-effort order:** A receiver can get the same event more than once, and order within a channel is best effort. `offline_user_ids` lists the users who have no socket on the gateway that delivers the event. The list is exact with one gateway. With more than one, it can include users who are online elsewhere.
- **Application-scoped endpoints:** An endpoint subscribes to a full Application, with no filter by channel or agent. Each claim cycle polls every enabled endpoint once, which costs ~2 DB queries/s per idle gateway. This design fits hundreds of endpoints, not thousands.
- **Secret rotation & IPv6:** A rolled webhook secret signs the next request immediately, so verifiers must accept the old and new secrets for a short time. Before you retire a session signing key, reseal the webhook secrets and Firebase private keys with `pnpm webhooks:secrets`. SSRF validation refuses NAT64 addresses.

## Push notifications

- **Offline means no socket on this gateway:** With more than one gateway, a User who is connected elsewhere also gets a push. An app that stays connected in the background gets none, so the host app must disconnect. No SDK does this automatically.
- **No history:** A push row leaves the database when Firebase accepts it, when no attempt is left, or after 1 hour. Operators see only the last success and the last error of each Application.
- **Firebase only:** The gateway has no direct APNs or Web Push transport. iOS needs the Firebase SDK in the app and an APNs key in the Firebase project.
- **Not tested against live FCM:** The suites use a fake Firebase (`test/helpers/fake-firebase.ts`).

## Admin Console, Auth & Deployment

- **Operator auth & Better Auth env vars:** Better Auth reads `BETTER_AUTH_SECRETS`, `BETTER_AUTH_URL`, `BETTER_AUTH_TRUSTED_ORIGINS`, and `BETTER_AUTH_TELEMETRY` directly from the environment. Kithwire does not validate them. Leave them unset, and configure Kithwire with the documented `CONSOLE_*` variables.
- **Per-process sign-in rate limit:** Better Auth accepts 3 sign-in requests per 10 s from one IP address or IPv6 `/64`. Each gateway process counts in its own memory. The key is the TCP peer, or the `X-Forwarded-For` address behind `CONSOLE_TRUSTED_PROXIES`.
- **Console CSP hashes cached at startup:** The gateway reads the CSP script hashes once, at startup. Restart it after you rebuild the Console.
- **No built-in email delivery:** Operator invites and password resets produce one-time links (`pnpm operator:reset-password`). Give each link to its Operator through a channel that you trust.
- **Audit semantics & retention:** Content reads (`messages.read`) fail closed: if the audit insert fails, the read fails. Audit rows for mutations and refusals are best effort, because the gateway writes them after the handler completes. `audit_events` grows without limit, so prune or archive its rows with SQL.
- **API keys are uncached:** Each Admin API request checks the SHA-256 hash of its key on the read pool. A roll or revocation takes effect immediately.
- **Unauthenticated operational endpoints:** `GET /health` and `GET /ready` need no credential. `GET /metrics` needs one only when you set `METRICS_BEARER_TOKEN`. Restrict all three at your ingress or proxy.
- **Deployment defaults:** `deploy/docker-compose.yml` binds to loopback only. You must supply TLS, a reverse proxy, `S3_PUBLIC_ENDPOINT`, CORS, and `CONSOLE_PUBLIC_URL`.

## Client SDKs & Testing

- **Offline cache scope:** A client instance replays unacknowledged sends after a short disconnect. The native `MessageCache` is a utility that the host must call. It does not store each channel automatically.
- **Certificate pinning:** The native transports have no built-in certificate pinning. On iOS, you can inject a custom `URLSession` with your own delegate.
- **Native test environments:** UIKit (`KithwireChatUI`) and the Network.framework loopback suites need macOS and the Xcode Simulator. We have no iOS test results yet from a physical device against a live gateway.
- **Database test isolation:** Gateway integration tests clear the domain tables and run in series. Give them a dedicated, disposable database.
- **Cross-SDK conformance:** Four client implementations can drift apart. `pnpm conformance:check` compares their shared reducer vectors, frame schemas, native policy, and the 404-entry fuzz corpus.

## Out of Scope / Deferred Product Features

- **Planned for future releases:** Kithwire plans these features but does not include them:
  - Message reactions, `@mentions`, and threaded reply views.
  - Presence, rate limits, and Streams shared between gateways.
- **Out of scope by design:** Kithwire has no end-to-end encryption, voice or video calls, or built-in transactional email. The gateway and the database can read each message. `metadata.visible_to` is a hint for the UI, not access control.
