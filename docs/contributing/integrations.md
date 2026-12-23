# External Integrations

## HTTP and WebSocket server

**Files:** `packages/gateway/src/ws/gateway-http-server.ts`, `web-socket-transport.ts`, `upgrade-handler.ts`, `connection-record.ts`, `socket-runtime.ts`, `upgrade-credentials.ts`, `handshake.ts`, `heartbeat-web-socket.ts`

- **Server.** One Node HTTP server listens on `PORT` (default 3100) for REST requests (through `NodeHttpServer.makeHandler`) and WebSocket upgrades. Its `WebSocketServer` is the `ws` library in `noServer` mode, with `HeartbeatWebSocket` sockets. `maxPayload` is `WS_MAX_PAYLOAD_BYTES` (default 64 KiB), and a larger frame closes the socket with 1009.
- **Upgrade path.** `upgrade-handler.ts` owns `/ws` upgrades directly. `WsUpgrades` destroys the socket of an upgrade to any other path.
- **Credential.** Clients connect to `/ws` with `Sec-WebSocket-Protocol: kithwire, kithwire-token.<JWT>`. The server selects only the `kithwire` subprotocol, never the token offer. `?token=` works only when `WS_ALLOW_QUERY_TOKEN=true`. Only a Kithwire Session is valid here: an API key fails session verification, and the server does not read Console cookies or `Authorization` headers.
- **Verification.** `handshakeRejection` refuses, in advance, each request that `ws` would refuse. A request without a credential gets 401 before the upgrade. `SessionAuth.verify` checks the session token and its row. A credential that is present but not valid upgrades, then closes with 4001.
- **Admission.** `ConnectionAdmission` permits 256 concurrent setups per process (`WS_MAX_CONCURRENT_SETUPS`). Past that limit, an upgrade gets 503 with `Retry-After: 1` before any session read.
- **Slots.** `ConnectionSlots` permits 5 concurrent connections per application-scoped user (`WS_MAX_CONNECTIONS_PER_USER`), and takes the slot before the upgrade. Past the limit, it answers HTTP 429, even when many connections open at the same moment. It answers 503 during shutdown.
- **Frames.** One connection runs at most 32 frames at once. At that limit, the record queues pending frames and pauses socket reads.
- **Heartbeat.** A transport fiber pings every 15 seconds (`GatewayTimings.pingIntervalMs`). At the next tick, the gateway closes a socket that sent no pong and no other byte, unless the gateway itself paused the reader. The socket then follows the normal close path.
- **Shutdown.** The gateway sends `connection.closing` to each client, waits `drainMs` (2 s), and closes with 1001. REST requests in flight complete, then the listener and pool close (see `architecture.md`).

## REST API

**Files:** `packages/gateway/src/rest/api/` (definitions), `packages/gateway/src/rest/server/` (handlers and middleware), `packages/gateway/openapi.json` (generated)

- **Groups.** `RestApi` is one `HttpApi`. Its Admin API groups (`/admin/v1`) cover deployment, application, API keys, webhooks, directory, and content. The other groups cover session, channels, messages, uploads, search, read receipts, and system.
- **Validation.** Strict `Schema` definitions decode params, query, and payloads, with limits from core `protocol/limits.ts` and `validation/schemas.ts`. An unknown query parameter or body property gets 400. The server refuses a body over 1 MiB.
- **OpenAPI.** `pnpm openapi:generate` writes the document. In CI, `pnpm openapi:check` fails if the document is stale.
- **Client routes.** The `Authorization` middleware requires a bearer session token and makes one `Access.require` call per request. `/session` uses `Authentication`. `/health` and `/metrics` are public.
- **Admin routes.** `/admin/v1/...` uses `AdminAuthorization`, with an API key or a Console session but never both. It runs `adminDecision` for each request, and audits mutations, refusals, and Content reads in `audit_events`.
- **Routes beside `HttpApi`.** Better Auth (`/api/auth/*`, `operator-auth-route.ts`) and the static Console (`/console`, `console-route.ts`) are not in `openapi.json`. Neither route exists when `CONSOLE_ENABLED=false`.
- **Errors.** Each non-2xx body is `{ "error": "..." }`, and a duplicate send (409) adds `id` and `created_at`. HttpApi encodes the errors that a handler declares. `error-responses.ts` maps all others: a request that does not decode (400), a wrong content type (415), an unknown route (404), and a defect (500).
- **File messages.** Only `POST /channels/:id/messages` can send a file message. It shares the WebSocket's message rate limits (429).
- **CORS for clients.** `cors.ts` applies the `CORS_ORIGINS` allowlist, or reflects any origin for `*`. It permits `GET, HEAD, POST, PATCH, DELETE` with credentials, and answers a preflight with 204.
- **CORS for the Console.** `/admin/v1` and `/api/auth` accept credentialed requests, `PUT` included, from trusted Console origins only. `CORS_ORIGINS` does not change this. The trusted origins are `CONSOLE_PUBLIC_URL`, `CONSOLE_TRUSTED_ORIGINS`, and, outside production, `http://localhost:3200`.

## WebSocket Transport (Client SDKs)

**Shared:** `packages/core/src/transport/websocket-transport.ts` (`WebSocketTransport`)

- Opens sockets through an injectable factory. The default, `createWebSocket`, wraps the global WHATWG `WebSocket` of browsers and React Native.
- Retries without limit, with full-jitter exponential backoff. Each delay is a random part of a ceiling that doubles from 1 s to 30 s. State changes go only through the connection table.
- Calls `tokenProvider()` before each reconnect, to refresh the JWT. A gateway 4001 earns one refresh, and an `AuthError` from the provider is final.
- Decodes each frame with `decodeServerFrame`, and sends refusals to `onFrameError`.
- Comes from `createKithwireClient` in each SDK. A host with its own transport calls `createKithwireClient` from `@kithwire/chat-core` instead.

## PostgreSQL

**Connection pool:** `packages/gateway/src/db/postgres-client.ts`

- `PgClient.layer` from `@effect/sql-pg` opens a write pool of `DB_POOL_MAX` (default 6) and a separate read-only pool of `DB_READ_POOL_MAX` (default 4). Both use an `int8` codec (`pg-codecs.ts`).
- The connection string comes from the `DATABASE_URL` env var.
- `repositoryCall` (`repository-call.ts`) limits each repository call to 10 s, and that includes the wait for a pooled connection.
- Better Auth has its own `pg` pool (max 2) from the same `DATABASE_URL`. The `OperatorAuth` layer owns it (`auth/operators/operator-auth.ts`), and it does not exist when `CONSOLE_ENABLED=false`.
- The default budget per gateway is 6 write + 4 read + 4 LISTEN + 1 dispatcher + 2 Operator = 17.

**LISTEN client:** `packages/gateway/src/db/pg-listener.ts` (`PgListener` Effect service). Session and shard recovery live in `listener-session.ts`, `listener-gap.ts`, and `membership-gap.ts`.

- Four LISTEN lanes run by default. Each lane pins one `PgConnection` from `@effect/sql-pg`, built from `DATABASE_URL` with its `application_name`. All `LISTEN` topics of a lane share that backend, so a channel never needs a connection of its own.
- The fixed `msg_s00`–`msg_sff` topics and the four global topics (`kithwire_membership`, `kithwire_auth`, `kithwire_control`, `kithwire_users`) stay open for the full gateway session. Connections and membership changes never send `LISTEN` or `UNLISTEN`.
- Probes read the database clock every 30 s, with a 2 s soft threshold and a 20 s hard liveness budget.
- After a failed probe or a stopped backend, the lane reconnects with backoff from 200 ms to 30 s. It then listens to its fixed topics again. Postgres does not keep the notifications sent in that gap, so clients recover them with sync.
- `kithwire_listener_topics` reports 260 fixed topics.
- If the first connection fails, startup fails.
- `openFeed` gives a scope-bound subscription to the `notifications` and `reconnects` streams.

**PG NOTIFY topics** (`fanout/notify-topics.ts`):

- `msg_s00`–`msg_sff`: Message inserts, edits, and deletes, through the durable outbox. Migration 012 moves pending rows to the shards and counts the shard topic in the payload budget.
- `kithwire_membership`: Participant inserts, updates, and removals (`sql/006_applications_and_sessions.sql`). The notifier listens to it.
- `kithwire_auth`: Session revocations and disabled users. `ws/session-revocation.ts` listens to it.
- `kithwire_control`: Policy, channel, and membership changes. `ws/capability-refresh.ts` listens to it.
- `kithwire_users`: Updates and deletes of a user's rate-limit multiplier. `rate-limit/user-rate-limits.ts` listens to it.

**PG NOTIFY fan-out:** `packages/gateway/src/fanout/notifier.ts` (layer), `message-fanout.ts`, `message-completion.ts`, `membership-fanout.ts`, `notification-payloads.ts`

- The notifier first drops message JSON for channels without a local member, then decodes the rest with the `Schema` of its trigger. If a payload does not decode, the notifier logs a warning with the channel and skips it.
- The DB trigger marks a payload over 7900 bytes with `truncated: true`. The gateway completes such a payload from the database row.
- Broadcast delivery (`ws/broadcast-delivery.ts`) does one batched authorization read, then calls `Connection.send` for each authorized recipient.

## RustFS / S3-Compatible Object Storage

**Config:** `packages/gateway/src/config.ts`

- Endpoint: `S3_ENDPOINT` (default `http://localhost:9000`).
- Credentials: `S3_ACCESS_KEY` and `S3_SECRET_KEY` (default `rustfsadmin` outside production, mandatory in production).
- Bucket: `S3_BUCKET` (default `kithwire-uploads`).

**Upload endpoint:** `packages/gateway/src/rest/api/uploads-api.ts`, `rest/server/uploads-handlers.ts`

`POST /channels/:channelId/uploads` takes `file_name`, `mime_type`, and `file_size`. It returns a presigned upload URL, the upload key (`uploads/apps/<app>/channels/<channel>/files/<uuid>.<ext>`), and an expiry of one hour. Each presign also writes a row in `upload_reservations` (migration 018).

`POST /channels/:channelId/messages` with `type: "file"` consumes that reservation (`rest/server/upload-confirmation.ts`). For each attachment, the gateway does this sequence:

1. `HeadObject` on the upload key reads the size and ETag.
2. `CopyObject` with `CopySourceIfMatch` copies the object to `apps/<app>/channels/<channel>/files/<uuid>.<ext>`. `MetadataDirective: REPLACE` stores the reserved type.
3. `HeadObject` checks the copy.
4. After the message commits, `DeleteObjects` removes the upload key.

The attachment row names the copy, with the size and type from the reservation. Download URLs sign only the copy.

**Limits and types:**

- A user can presign 30 uploads per minute (`RATE_LIMIT_UPLOADS_PER_USER_PER_MIN`). At one time, a user can hold 20 unconsumed, unexpired reservations (`UPLOAD_PENDING_MAX_PER_USER`) or 256 MiB (`UPLOAD_PENDING_MAX_BYTES_PER_USER`). Past any of these limits, the gateway answers 429.
- The permitted extensions are jpg, jpeg, png, gif, webp, heic, pdf, doc, docx, xls, xlsx, mp4, and mov (`validation/upload-policy.ts`, also exported to the native SDKs).
- The size limit follows the extension: 25 MiB for images and documents, and 100 MiB for video. The PUT signs `Content-Length`, so storage refuses a body of a different size with 403.
- Download URLs force the content type of the extension (`ResponseContentType`). File messages store that type too, whatever type the uploader declared.

**Cleanup:**

- `s3/upload-cleanup.ts` sends quiet `DeleteObjects` requests for reservations one hour past expiry. One request holds at most 600 keys: 100 reservations, each with one upload and up to five copies.
- It skips each key that an `attachments` row names, then deletes the completed rows. If storage reports a key in `Errors`, that reservation waits for a later sweep.
- The gateway does not clean up two kinds of object, so add bucket lifecycle rules for them. Expire noncurrent versions on a versioned bucket, because deletes go by key. Expire `uploads/` objects older than one day, because a late PUT leaves no reservation. No message serves a file from `uploads/`.

**Permissions:** The gateway needs `s3:PutObject`, `s3:GetObject`, and `s3:DeleteObject` on `uploads/*` and `apps/*`.

- On RustFS, a user with exactly that scope gets 404 for a HEAD of a missing key. A copy with a stale ETag gets 412. A bulk delete reports `AccessDenied` for each key outside the policy.
- AWS S3 answers 403 for a missing key, unless the credentials also hold `s3:ListBucket`.

**Service:** `ObjectStorage` (`packages/gateway/src/s3/object-storage.ts`) owns two AWS SDK `S3Client` instances and closes them with its layer. One signs URLs, and the other sends the gateway's own requests. With this split, a public signing endpoint never carries a HEAD, copy, or delete. A presign failure is a defect (500 on REST, 5000 on WS). A failed `head` or `copy` answers 503, and the next cleanup sweep repeats a failed `remove`.

## User profiles

**File:** `packages/gateway/src/user-profile/user-profiles.ts` (`UserProfiles` service)

- A profile is an application-scoped Kithwire user that a backend creates through the Admin API (`nickname`, `profile_url`). `IdentityRepository` reads it. If `nickname` is absent, the user id takes its place.
- The gateway makes no external lookup and keeps no cache. A user who is missing from Postgres is a defect.

## Firebase Cloud Messaging (push notifications)

**Files:** `packages/gateway/src/push/`, `db/push-configs.ts`, `db/push-devices.ts`, `db/push-deliveries.ts`, and `sql/023_push_notifications.sql`. The guide is `docs/push-notifications.md`.

- **Credentials.** Each Application has at most one Firebase service account (`push.manage`). The gateway seals the private key as it seals webhook secrets. No API returns it, and no log or audit row contains it.
- **Endpoints.** `oauth2.googleapis.com/token` for access tokens, and the FCM HTTP v1 API at `fcm.googleapis.com`. Both are constants in `config.ts`, and tests replace them.
- **Payload.** Android gets one data key, `kithwire`, at high priority. iOS and web get the same key and an alert.

## Webhooks (product receivers)

**Files:** `packages/gateway/src/webhooks/` (`delivery.ts`, `delivery-worker.ts`, `destination.ts`, `transport.ts`, `events.ts`, `signature.ts`, `secrets.ts`, `secret-rotation.ts`, `wake.ts`), `packages/gateway/scripts/webhook-secrets.ts`, `db/webhook-endpoints.ts`, `db/webhook-deliveries.ts`, and `sql/017_webhooks.sql`. The receiver's guide is `docs/webhooks.md`.

- **Endpoints.** An Application can have 20 endpoints. Each has a URL, subscribed events, `enabled`, `include_content`, and a sealed signing secret.
- **Secrets.** The gateway seals a secret with AES-256-GCM, under an HKDF of a session signing key. The lower-cased endpoint id is the associated data. Every 30 s, each gateway reseals secrets under the active key. Run `pnpm webhooks:secrets` before you retire a signing key.
- **Events.** Each change writes one `webhook_events` row. The outbox claim statement inserts message events (`fanout/message-outbox.ts`), with an id from `webhook_event_id(outbox id)`. Triggers insert Card Actions and membership changes in the transaction that makes the change (`enqueue_webhook_event`).
- **Expansion.** The worker expands each event into one `webhook_deliveries` row per endpoint that is due it. `webhook_events.endpoints` lists the endpoints that were enabled and subscribed at the time of the change. A row holds content only for an endpoint in `readers`, under a content grant that has not changed.
- **Claim.** One worker per gateway claims due rows per endpoint, oldest first, with `FOR UPDATE SKIP LOCKED`. A claim sets a new token and a lease of timeout + 20 s. One endpoint gets at most a quarter of `WEBHOOK_CONCURRENCY`.
- **Handoff and send.** Immediately before it sends, the worker checks the claim token, the enabled state, and the generation. If one changed, it releases the claim. The POST goes over `node:http(s)` with a pinned lookup, no redirects, and no keep-alive. `WEBHOOK_TIMEOUT_MS` covers the full sequence, and the worker records the outcome by claim token.
- **Retry and retention.** Retry delays double from 10 s to 6 h, with jitter. A row is dead after `WEBHOOK_MAX_ATTEMPTS` (12). A delivery that stays pending for `WEBHOOK_RETENTION_DAYS` (7) goes to dead letters as `expired`. Cleanup removes a completed row that long after completion.
- **Request.** The body is `{ id, type, application_id, created_at, data }`. The headers are `X-Kithwire-Signature: t=<s>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>`, `X-Kithwire-Event-Id`, `X-Kithwire-Event-Type`, and `X-Kithwire-Delivery-Attempt`. Without `include_content`, a message event carries only ids and routing fields, from an allowlist in `events.ts`.
- **Offline users.** `message.new` carries `offline_user_ids`: the readable members with no socket on the delivering gateway at delivery time.
- **Failures.** No sender ever waits for a receiver. A failure logs a bounded warning with a failure class, and never the payload, secret, or response.

**Destination rules** (`destination.ts`): The gateway checks a destination when you configure it, and checks the resolved addresses again at each delivery.

- A URL must use http(s), or https in production, and carry no credentials.
- Its addresses must be public. For IPv4, that excludes the special ranges. For IPv6, it means `2000::/3` minus Teredo, 6to4, and documentation. The IPv4 rules also apply to an IPv4-mapped IPv6 address.
- `WEBHOOK_ALLOW_PRIVATE_NETWORKS` adds only loopback, RFC 1918, `100.64/10`, and `fc00::/7`.
- Cloud metadata addresses stay blocked in both modes: Alibaba `100.100.100.200`, AWS `fd00:ec2::/32`, GCP `fd20:ce::254`, Oracle `fd00:c1::a9fe:a9fe`, and Azure WireServer `168.63.129.16`.
- Link-local, reserved, NAT64, 6to4, and Teredo addresses also stay blocked in both modes.

## Session, API key and Operator authentication

**Files:** `packages/gateway/src/auth/keys.ts`, `session-auth.ts`, `api-key-secret.ts`, `api-key-usage.ts`, `admin-access.ts`, `admin-actions.ts`, `secret-json.ts`, `auth/operators/`

**Sessions** identify Users.

- Kithwire issues HS256 JWTs (`jsonwebtoken` 9.x), signed with the active key in `SESSION_SIGNING_KEYS`. The header `kid` must be a string that names a key. `iss` must equal `kithwire`, and `aud` must equal `kithwire-client`. The session row must be active (`SessionRepository`).
- A client sends its session in the WebSocket subprotocol header, or in the REST `Bearer` header. `?token=` works only when `WS_ALLOW_QUERY_TOKEN=true`.

**API keys** identify backends.

- A backend sends `Authorization: Bearer kithwire_sk_<43 base64url chars>`. The key belongs to one Application and carries grants from `auth/admin-actions.ts`.
- Postgres stores only the SHA-256 hash and a 15-character prefix (`api_keys`). Each request reads the key on the read pool, with no cache, so a roll or revocation applies on all gateways from its commit.
- An unknown, malformed, revoked, or expired key gets the same 401 body. A key of another Application, or a missing grant, gets an audited 403. Expiry uses the database clock. Failed authentication logs at most one warning per 30 s per gateway.
- No key or Operator can create, update, roll, or revoke a key that exceeds its own actions. `ApiKeyUsage` writes `last_used_at` at most once per minute per key per gateway.
- Manage keys in the Console, through `/admin/v1/applications/:app/api-keys`, or with `pnpm apikey:create <app> <name> --grants … [--roll]`.

**Operator sign-in** identifies people in the Console.

- Better Auth (`better-auth` ~1.7.7) serves email and password sign-in at `/api/auth/*`, with `CONSOLE_AUTH_SECRET` and sign-up disabled. Its JSON uses camelCase.
- An Operator has one role per Application (`operator_roles`: viewer, moderator, or manager, plus `content_read`), or is the deployment owner. Startup creates the owner from `KITHWIRE_OWNER_EMAIL`, without a password.
- `operator:reset-password` prints a set-password link that is valid for 24 h (`/console/set-password/#token=…`), and no log records it. Invites and resets are links that you copy, because Kithwire has no SMTP. Each Operator has at most one active link.
- A Console session lasts 7 days. The Console's `get-session` calls extend it, but Admin API calls do not.
- A Console session never works on client routes or `/ws`. A Kithwire Session or API key never works on `/api/auth`.

**Secrets at load.** `decodeSecretJson` decodes `SESSION_SIGNING_KEYS` with `Schema`s, and `KeyedRecord` checks each key. The value stays `Redacted`, like `CONSOLE_AUTH_SECRET`. An error names the field, never the value.

## Rate Limiting

**Files:** `packages/gateway/src/rate-limit/limiter.ts` (`GcraLimiter`) and `rate-limiters.ts` (`RateLimiters` service, which reads time from the Effect `Clock`)

In-memory GCRA buckets keep one theoretical arrival time per key. They use no external store, so they do not limit across gateways. The limiter evicts refilled buckets every 1000 checks.

- **Messages:** 30/minute per application-scoped user (`RATE_LIMIT_MESSAGES_PER_USER_PER_MIN`) and 60/minute per channel (`RATE_LIMIT_MESSAGES_PER_CHANNEL_PER_MIN`). These limits cover `message.send` and REST `POST /channels/:id/messages`. Card Actions spend from the user bucket.
- **Stream frames:** 10/second per user (`RATE_LIMIT_STREAM_FRAMES_PER_USER_PER_SEC`).
- **Sync:** 1000/minute per user (`RATE_LIMIT_SYNC_CHANNELS_PER_USER_PER_MIN`), one unit for each channel in a `sync.request`.
- **Search and uploads:** 30/minute per user for full-text search (`RATE_LIMIT_SEARCHES_PER_USER_PER_MIN`), and the same for upload presigns (`RATE_LIMIT_UPLOADS_PER_USER_PER_MIN`).

The optional `rate_limit_multiplier` of a user (1–100) multiplies each per-user limit. Each refusal increments `kithwire_rate_limit_rejections_total`. The WebSocket answers 4029, and REST answers 429.

## Presence Tracking

**File:** `packages/gateway/src/presence/presence.ts` (`Presence` service)

- Presence stays in memory, with no Redis or other external state.
- When the last socket of a user closes, a `FiberMap` fiber starts the offline grace (`WS_HEARTBEAT_MS`, 30 seconds). A reconnect cancels it. The gateway marks the user offline only if no connection is open when the grace ends.
- `Connections` broadcasts `presence.update` frames to authorized channel members.

## Caching Layers

### React Native: MMKV

**Files:** `packages/react-native/src/cache/MMKVCacheAdapter.ts`, `message-cache.ts`

- `MMKVCacheAdapter` implements `CacheStorage` from `@kithwire/chat-core` over a `react-native-mmkv` instance, and throws `TypeError` without one. `MemoryCacheAdapter` from core keeps data in memory, and is the default for `createKithwireClient`.
- `MessageCache`, `OfflineQueue`, and the `kithwire_meta` record of the core client use the adapter.
- `MessageCache` takes its limits from its own constructor (default 200 messages per channel, 100 channels). It builds its LRU order from the stored keys and validates each entry. It reports a corrupt entry to `onCorrupt` before it discards that entry.

- **Message cache keys:** `kithwire_messages_<channelId>`
- **Meta key:** `kithwire_meta` stores `{ lastSyncTimestamp, userId }`. On connect, a record that is stale or belongs to a different user discards Kithwire storage.
- **Offline queue key:** `kithwire_queue` (defined in `packages/core/src/queue/offline-queue.ts`).
- **Stale threshold:** 24 hours (`cache.staleThresholdMs` in `packages/core/src/client/options.ts`). A reconnect rejects each queued send that is older.

### React Web: LocalStorage / Memory

**File:** `packages/react/src/cache/LocalStorageCacheAdapter.ts`

- `LocalStorageCacheAdapter` wraps the browser's `localStorage`, which you can replace, and reads it on each call. A failed call goes to `onError({ operation, key, cause })` (a console warning by default), and acts like an empty cache.
- `MemoryCacheAdapter` from core is the default storage for `createKithwireClient`.

## Logging and Observability

- **Logging:** An Effect logger writes one JSON object per line to stdout (`observability/json-logger.ts`). HTTP records carry `requestId`/`userId`, WS records carry `connId`/`userId`, and errors carry `cause`. If a cause can quote input, `logFailureCause` sanitizes it. No log contains a token (see `architecture.md`, "Gateway observability").
- **Metrics:** `GET /metrics` serves Prometheus text from `prom-client`, behind the `Metrics` service. It needs no Kithwire session. If you set `METRICS_BEARER_TOKEN`, the gateway compares the bearer in constant time and answers 401 on a mismatch. The output includes default process metrics, `kithwire_ws_frames_total`, `kithwire_ws_admissions_refused_total`, and `kithwire_ws_connection_setups`.
- **Health:** `GET /health` is liveness and reads no dependency. `GET /ready` (`rest/server/readiness.ts`) is readiness. It runs `SELECT 1` on the write and read pools, with 2 s for each, and checks `PgListener.established`. A failure answers 503 `{ error, failing }` and names `database_write`, `database_read`, or `listener`. Concurrent callers share one check, which stays valid for 1 s.
- Kithwire has no integration for distributed tracing or error tracking.

## CI/CD

`.github/workflows/ci.yml` runs on Node 24, pnpm 9.15.4, Postgres 16, and RustFS. Its jobs run in parallel:

- **Checks:** `conformance:check`, `openapi:check`, `design:check`, `docs:build`, script tests, lint, build, typecheck, and unit tests.
- **Gateway integration:** the integration suites in shards, with migrations and a seeded readiness check. `scripts/ci-credentials.mjs` exports `SESSION_SIGNING_KEYS` and `CONSOLE_AUTH_SECRET`.
- **Containers:** a Docker build without a push, then `scripts/test/rustfs-container.sh` and `scripts/test/rustfs-network.sh`.

`.github/workflows/pages.yml` runs `pnpm docs:build` on each push to `master`, and deploys `docs/site/dist` to GitHub Pages. `native.yml` tests the native SDKs, and `release.yml` validates SemVer tags and creates GitHub Releases.

## Docker

**Files:** `docker-compose.yml` is development infrastructure on loopback, and needs no `.env`. `deploy/docker-compose.yml` is the deployable stack, and reads its secrets from `deploy/.env`. See `docs/operations.md`.

| Service | Image | Ports | Volumes | File |
|---|---|---|---|---|
| `postgres` | `postgres:16` | `127.0.0.1:5432` (dev), none (deploy) | `pgdata:/var/lib/postgresql/data` | both |
| `rustfs` | built from `scripts/Rustfs.Dockerfile` (`server`, pinned `rustfs/rustfs:1.1.0`) | `127.0.0.1:9000`, `127.0.0.1:9001` (dev), `RUSTFS_BIND` loopback 9000 with console off (deploy) | `rustfsdata:/data` | both |
| `rustfs-init` | built from `scripts/Rustfs.Dockerfile` (`initializer`) | none | none | both (deploy also creates the gateway's bucket-scoped RustFS user with `scripts/rustfs-admin.mjs`) |
| `migrate` | gateway image, `kithwire db:migrate` | none | none | deploy |
| `gateway` | built from `packages/gateway/Dockerfile` | `GATEWAY_BIND` (loopback 3100) | none | deploy |

**Gateway image.** The multi-stage build pins the Node version of `.nvmrc` by digest (`scripts/gateway-image-pin.mjs`). A `console` stage builds the Console export, which the image keeps in `/console/out`. The container runs as the non-root user `node`, checks `/health`, and starts with `node dist/index.js`. It also carries the operator commands `kithwire db:migrate|db:gateway-role|app:create|apikey:create|operator:reset-password` and `kithwire webhooks:secrets`, bundled with tsup.

**Database roles.** In the deploy stack, `migrate` runs `kithwire db:migrate` and `kithwire db:gateway-role` as the schema owner, `kithwire`. The gateway then starts as `kithwire_gateway`, a role with DML on the tables and no other right (`packages/gateway/scripts/gateway-role.ts`).

**Settings.** The deploy stack needs these variables, and Compose stops and names one that is missing:

- `POSTGRES_PASSWORD` and `GATEWAY_DB_PASSWORD`.
- `RUSTFS_ROOT_USER` and `RUSTFS_ROOT_PASSWORD`.
- `S3_ACCESS_KEY`, `S3_SECRET_KEY`, and `S3_PUBLIC_ENDPOINT`.
- `SESSION_SIGNING_KEYS` and `CORS_ORIGINS`.

The stack also passes `CONSOLE_ENABLED`, `CONSOLE_AUTH_SECRET`, `KITHWIRE_OWNER_EMAIL`, `CONSOLE_PUBLIC_URL`, `CONSOLE_TRUSTED_ORIGINS`, `CONSOLE_TRUSTED_PROXIES`, and `METRICS_BEARER_TOKEN` to the gateway. The gateway reaches storage at `S3_ENDPOINT=http://rustfs:9000`, and signs presigned URLs for `S3_PUBLIC_ENDPOINT`.

The build context excludes load-test fixtures, load-test results, and the local Console export.

## Environment Variables Reference

Defaults live in `CONFIG_DEFAULTS` and `loadConfig` (`packages/gateway/src/config.ts`). `.env.example` lists every variable.

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `DATABASE_URL` | Yes | -- | PostgreSQL connection string |
| `SESSION_SIGNING_KEYS` | Yes | -- | JSON `{ "active": kid, "keys": { kid: key } }`. Each key follows the secret rule in `auth/secret-rules.ts` (32+ bytes, 8+ distinct characters, no published value) |
| `CONSOLE_AUTH_SECRET` | While Console is enabled | -- | Better Auth secret (`Redacted`). The same secret rule applies |
| `METRICS_BEARER_TOKEN` | No | -- | When set, the bearer token that `/metrics` requires (`Redacted`). The same secret rule applies |
| `S3_PUBLIC_ENDPOINT` | No | `S3_ENDPOINT` | Origin of presigned upload and download URLs (http(s), no credentials, query, or fragment) |
| `CONSOLE_ENABLED` | No | `true` | Accepts `true/false/1/0/yes/no/on/off` in any case. Any other value stops startup. False removes `/console`, `/api/auth`, and the Operator pool, and `/admin/v1` then accepts API keys only |
| `KITHWIRE_OWNER_EMAIL` | No | -- | Email of the deployment owner. If no owner exists, startup creates or promotes this Operator, without a password or logged link. Get the link with `operator:reset-password` |
| `CONSOLE_PUBLIC_URL` | No | derived per request | Better Auth base URL, origin of set-password links, and trusted origin (http(s)) |
| `CONSOLE_TRUSTED_ORIGINS` | No | -- | More Console origins, separated by commas. Outside production, the gateway adds `http://localhost:3200` |
| `CONSOLE_DIR` | No | `../console/out` beside gateway package | Directory of the Console export (absolute, or relative to cwd). If it is missing, the gateway logs one warning and answers 404 on `/console` |
| `S3_ENDPOINT` | No | `http://localhost:9000` | RustFS or S3 endpoint |
| `S3_ACCESS_KEY` | Production | `rustfsadmin` | RustFS or S3 access key |
| `S3_SECRET_KEY` | Production | `rustfsadmin` | RustFS or S3 secret key |
| `S3_BUCKET` | No | `kithwire-uploads` | Storage bucket name |
| `PORT` | No | `3100` | Gateway HTTP port |
| `NODE_ENV` | No | -- | `production` requires explicit S3 credentials. It also refuses all cross-origin requests when `CORS_ORIGINS` is unset |
| `CORS_ORIGINS` | No | localhost:3000 origins outside production, empty in production | Origins separated by commas, or `*` |
| `DB_POOL_MAX` | No | `6` | Size of the pool for durable writes |
| `DB_READ_POOL_MAX` | No | `4` | Size of the reserved read-only pool on the primary |
| `WS_MAX_CONNECTIONS_PER_USER` | No | `5` | Concurrent sockets per user |
| `WS_MAX_CONCURRENT_SETUPS` | No | `256` | Concurrent setups per process. Past the limit, the gateway answers 503 with `Retry-After` |
| `WS_HEARTBEAT_MS` | No | `30000` | Grace period before presence goes offline |
| `WS_STREAM_EXPIRY_MS` | No | `60000` | Time before a silent Stream expires |
| `WS_ALLOW_QUERY_TOKEN` | No | `false` | Accepts the legacy `?token=` WebSocket credential |
| `WS_MAX_PAYLOAD_BYTES` | No | `65536` | Largest WebSocket frame. A larger one closes the socket with 1009 |
| `RATE_LIMIT_MESSAGES_PER_USER_PER_MIN` | No | `30` | Messages and Card Actions per user |
| `RATE_LIMIT_MESSAGES_PER_CHANNEL_PER_MIN` | No | `60` | Messages per channel |
| `RATE_LIMIT_STREAM_FRAMES_PER_USER_PER_SEC` | No | `10` | Stream frames per user |
| `RATE_LIMIT_SYNC_CHANNELS_PER_USER_PER_MIN` | No | `1000` | Channels that a user names in `sync.request` |
| `CHANNEL_MAX_MEMBERS` | No | `100` | Active members per channel. Past the limit, an add gets 400 `ChannelFull` |
| `LISTENER_CONNECTIONS` | No | `4` | Postgres connections for the LISTEN lanes |
| `LISTENER_BACKLOG` | No | `10000` | Unread notifications per listener consumer. An overflow sends a sync close to the affected recipients |
| `LISTENER_PROBE_INTERVAL_MS` / `_TIMEOUT_MS` / `_HARD_TIMEOUT_MS` | No | `30000` / `2000` / `20000` | Interval between listener probes, soft warning threshold, and hard liveness budget |
| `HTTP_LISTEN_BACKLOG` | No | `4096` | Size of the TCP accept queue for Node's HTTP server |
| `WS_MAX_SETUPS_PER_SECOND` | No | `200` | WebSocket setups per second per process (burst 32) |
| `AUTHORIZATION_SNAPSHOTS` / `_CHANNELS` / `_MEMBERS` | No | `on` / `30000` / `500000` | Switch for authorization snapshots, and their capacity in channels and members |
| `CONSOLE_TRUSTED_PROXIES` | No | -- | Reverse-proxy IPs or CIDRs, separated by commas. Console sign-in trusts their `X-Forwarded-For` |
| `RATE_LIMIT_SEARCHES_PER_USER_PER_MIN` / `RATE_LIMIT_UPLOADS_PER_USER_PER_MIN` | No | `30` / `30` | Full-text searches and upload presigns per user |
| `UPLOAD_PENDING_MAX_PER_USER` / `UPLOAD_PENDING_MAX_BYTES_PER_USER` | No | `20` / `268435456` | Unconsumed upload reservations per user, and their total declared bytes |
| `WEBHOOK_CONCURRENCY` / `_TIMEOUT_MS` / `_MAX_ATTEMPTS` / `_RETENTION_DAYS` / `_ALLOW_PRIVATE_NETWORKS` | No | `16` / `10000` / `12` / `7` / `false` | Requests in flight, time limit per request, maximum tries, retention window, and access to private networks |
