# @kithwire/gateway

This package is the Node.js gateway of the Kithwire chat framework. It serves WebSocket and REST clients from Postgres, and it uses PG LISTEN/NOTIFY to deliver events in real time.

The gateway is one Effect 4 program. A single HTTP server handles the REST API (`HttpApi`) and the `/ws` upgrade. Each service is an Effect layer, and a shutdown releases the layers in reverse order.

Before you change the gateway, read [architecture](../../docs/contributing/architecture.md) and the "Effect" section of [conventions](../../docs/contributing/conventions.md). Run `pnpm effect:source`, then look up each Effect API in `repos/effect`. Do not guess an API.

## Setup

Use Node 24.9.0 or later and pnpm 9.15.4. Run these commands from the repository root:

```bash
pnpm install --frozen-lockfile
node scripts/dev-credentials.mjs   # writes .env, or generates the credentials an existing .env lacks
# Validate without writing: node scripts/dev-credentials.mjs --check
# Production: ../../docs/operations.md and deploy/docker-compose.yml.
docker compose up -d --wait postgres rustfs  # development infrastructure, loopback only
pnpm db:migrate
pnpm rustfs:setup
pnpm dev
```

To run the example apps and their session backend, follow [getting started](../../docs/getting-started.md).

## Configuration

One rule applies to every secret: the keys in `SESSION_SIGNING_KEYS`, `CONSOLE_AUTH_SECRET`, and `METRICS_BEARER_TOKEN`. The rule is in `src/auth/secret-rules.ts`:

- A secret has at least 32 bytes.
- It has at least 8 different characters.
- It contains no placeholder or fixture value that this repository publishes.

The command `openssl rand -hex 32` makes a valid secret. If a secret breaks the rule, the gateway does not start. The error names the setting and never shows the value. `.env.example` leaves the required secrets empty.

| Variable | Description | Default |
|----------|-------------|---------|
| `DATABASE_URL` | PostgreSQL connection string. In production, connect as the gateway's own role, which cannot change the schema (`pnpm db:gateway-role`; [operations](../../docs/operations.md#settings)). | required |
| `SESSION_SIGNING_KEYS` | JSON with the active kid and each key by kid. The secret rule applies to each key. For rotation, see [operations](../../docs/operations.md#secret-and-credential-rotation). | required |
| `CONSOLE_ENABLED` | `true`/`false`, `1`/`0`, `yes`/`no`, or `on`/`off`, in any case. Any other value stops startup. When disabled, the gateway has no `/console`, no `/api/auth`, and no Operator pool, and `/admin/v1` accepts only API keys. | true |
| `CONSOLE_AUTH_SECRET` | Secret for Operator sessions. The secret rule applies. | required while the Console is enabled |
| `KITHWIRE_OWNER_EMAIL` | Email of the first Deployment owner. The gateway creates this owner, without a password, when none exists. It never logs a link. To print one, run `pnpm operator:reset-password <email>` (`kithwire operator:reset-password` in the image). | unset |
| `CONSOLE_PUBLIC_URL` | Public http(s) URL of the deployment. It sets the Better Auth base URL, the origin of set-password links, and the trusted Console origin. | derived from each request |
| `CONSOLE_TRUSTED_ORIGINS` | Comma-separated http(s) origins that can call `/admin/v1` and `/api/auth` with credentials. Outside production, the gateway also trusts `http://localhost:3200`. | unset |
| `CONSOLE_TRUSTED_PROXIES` | Comma-separated IPv4/IPv6 addresses or CIDR ranges of reverse proxies. The gateway believes `X-Forwarded-For` and `X-Forwarded-Proto` only from these proxies, and it limits Operator sign-in by the client address that results. An invalid entry stops startup. | unset (no forwarded header trusted) |
| `CONSOLE_DIR` | Path to the static export of the Console, absolute or relative to the working directory. | `../console/out` beside the gateway package |
| `PORT` | HTTP and WebSocket port. | 3100 |
| `METRICS_BEARER_TOKEN` | When set, `GET /metrics` needs `Authorization: Bearer <token>` and returns 401 without it. The secret rule applies. When unset, `/metrics` is open, so restrict it at the ingress. | unset |
| `S3_ENDPOINT` | S3/RustFS endpoint: an http(s) URL without credentials, query, or fragment. | http://localhost:9000 |
| `S3_PUBLIC_ENDPOINT` | Origin at which clients reach storage. The gateway signs upload and download URLs for this host. SigV4 signs the host, so storage refuses a URL for any other origin. Set this variable when the gateway reaches storage at a private address. | `S3_ENDPOINT` |
| `S3_ACCESS_KEY` | S3 access key. | rustfsadmin |
| `S3_SECRET_KEY` | S3 secret key. | rustfsadmin |
| `S3_BUCKET` | Name of the upload bucket. | kithwire-uploads |
| `NODE_ENV` | With `production`, the gateway needs explicit S3 credentials. | unset |
| `CORS_ORIGINS` | Comma-separated origins, or `*`. When unset, the gateway allows `localhost:3000` outside production and no origin in production. | see left |
| `DB_POOL_MAX` | Size of the Postgres write pool. | 6 |
| `DB_READ_POOL_MAX` | Size of the read-only pool for sessions, authorization, delivery, profiles, history, search, and API key lookup. | 4 |
| `HTTP_LISTEN_BACKLOG` | Listen backlog of the shared REST and WebSocket socket. The kernel limit `somaxconn` caps it. | 4096 |
| `AUTHORIZATION_SNAPSHOTS` | `on` caches policy and channel membership, and notifications invalidate the cache. `off` reads Postgres each time. | on |
| `AUTHORIZATION_SNAPSHOT_CHANNELS` | Maximum number of channels in the snapshot cache. | 30000 |
| `AUTHORIZATION_SNAPSHOT_MEMBERS` | Maximum number of members across all cached channels. | 500000 |
| `WS_MAX_CONNECTIONS_PER_USER` | Maximum concurrent sockets per user. | 5 |
| `WS_MAX_CONCURRENT_SETUPS` | Maximum connection setups in progress per process. Above it, an upgrade returns 503 with `Retry-After`. | 256 |
| `WS_MAX_SETUPS_PER_SECOND` | Rate of connection setups for the process, with a burst of at most 32. Above it, an upgrade returns 503 with `Retry-After`. | 200 |
| `WS_HEARTBEAT_MS` | Grace period before a disconnected user shows as offline. | 30000 |
| `WS_STREAM_EXPIRY_MS` | Time after which a silent Stream expires. | 60000 |
| `WS_ALLOW_QUERY_TOKEN` | Permits the legacy `?token=` form of WebSocket authentication. | false |
| `WS_MAX_PAYLOAD_BYTES` | Largest WebSocket frame. A larger frame closes the socket with code 1009. | 65536 |
| `RATE_LIMIT_MESSAGES_PER_USER_PER_MIN` | Messages and Card Actions per user per minute. The GCRA bucket holds the full limit and refills over one minute. | 30 |
| `RATE_LIMIT_MESSAGES_PER_CHANNEL_PER_MIN` | Messages per channel per minute. | 60 |
| `RATE_LIMIT_STREAM_FRAMES_PER_USER_PER_SEC` | Stream frames per user per second. | 10 |
| `RATE_LIMIT_SYNC_CHANNELS_PER_USER_PER_MIN` | Channels that a user names in `sync.request` per minute. | 1000 |
| `RATE_LIMIT_SEARCHES_PER_USER_PER_MIN` | REST message searches per user per minute. Above it, a search returns 429. A search that passes its 2 s statement timeout returns 503. | 30 |
| `RATE_LIMIT_UPLOADS_PER_USER_PER_MIN` | Upload reservations (presigned URLs) per user per minute. Above it, a request returns 429. | 30 |
| `UPLOAD_PENDING_MAX_PER_USER` | Maximum upload reservations per user that are not consumed and not expired. | 20 |
| `UPLOAD_PENDING_MAX_BYTES_PER_USER` | Maximum total of the declared bytes in those reservations per user. | 268435456 |
| `CHANNEL_MAX_MEMBERS` | Maximum active members per channel. Above it, a request returns 400 with `{ error, max_members }`. | 100 |
| `LISTENER_CONNECTIONS` | Number of pinned LISTEN connections, at most 256. They divide the 256 message shard topics between them. | 4 |
| `LISTENER_PROBE_INTERVAL_MS` | Interval between liveness probes on each LISTEN connection. | 30000 |
| `LISTENER_PROBE_TIMEOUT_MS` | Time after which a probe counts as slow. | 2000 |
| `LISTENER_PROBE_HARD_TIMEOUT_MS` | Time after which the gateway replaces a connection that does not answer its probe. It must be at least the slow threshold. | 20000 |
| `LISTENER_BACKLOG` | Unread notifications per listener consumer. Above it, the affected channels get a sync close. | 10000 |
| `WEBHOOK_ALLOW_PRIVATE_NETWORKS` | Permits webhook destinations on loopback and private addresses, and plain http in production. The gateway always refuses link-local and metadata addresses. | false |
| `WEBHOOK_MAX_ATTEMPTS` | Number of tries before a webhook delivery becomes a dead letter. The default covers three to six hours. | 12 |
| `WEBHOOK_TIMEOUT_MS` | Maximum duration of one webhook request. | 10000 |
| `WEBHOOK_CONCURRENCY` | Concurrent webhook requests per gateway. One endpoint gets at most a quarter of them. | 16 |
| `WEBHOOK_RETENTION_DAYS` | Number of days that the gateway keeps delivered, dead, and held webhook deliveries. | 7 |

## API

### WebSocket: `ws://host/ws`

Send the session token in the `Sec-WebSocket-Protocol` header as `kithwire, kithwire-token.<JWT>`. The gateway negotiates only `kithwire`, so the token never appears in a response. The `?token=` form works only with `WS_ALLOW_QUERY_TOKEN=true`.

The gateway refuses a connection in these cases:

| Condition | Response |
|---|---|
| The request has no credentials. | HTTP 401 |
| The session is invalid. | The upgrade completes, then the socket closes with 4001 |
| The user has more than `WS_MAX_CONNECTIONS_PER_USER` sockets. | HTTP 429 |
| More than `WS_MAX_CONCURRENT_SETUPS` setups are in progress, or the gateway is in shutdown. | HTTP 503 with `Retry-After` |

The gateway authorizes every frame against Postgres or a current snapshot of it (`AUTHORIZATION_SNAPSHOTS`). Send file messages over REST, not over the socket.

Client frames are `message.send`, `message.update`, `message.delete`, `typing.start/stop`, `stream.update/end`, `card.action`, `read.update`, and `sync.request`.

Server frames include these groups:

- Messages: `message.ack/new/updated/deleted` and `sync.response`.
- Channel and members: `participant.joined/updated/left`, `presence.update`, and `channel.capabilities`.
- Streams and cards: `stream.updated/ended` and `card.actioned/ack`.
- Connection: `connection.established/closing` and `error`.

For the full contract, see [protocol](../../docs/protocol.md).

### REST

Client routes need a Kithwire session (`Authorization: Bearer <JWT>`). The entries from `/admin/v1/...` onward state their own credentials.

- `POST /channels` — Creates a channel with its participants.
- `GET`/`PATCH /channels/:id` — Gets or updates a channel.
- `POST /channels/:id/participants`, `DELETE /channels/:id/participants/:userId` — Adds or removes a participant.
- `GET /channels/:id/messages` — Returns message history in pages, by cursor.
- `POST /channels/:id/messages` — Sends a message over REST.
- `PATCH`/`DELETE /channels/:id/messages/:messageId` — Edits or deletes your own message.
- `POST /channels/:id/uploads` — Returns a presigned upload URL.
- `GET /channels/:id/messages/search?q=` — Searches message text. The limit is 30/min per user (429), and a search that passes the 2 s timeout returns 503.
- `GET`/`POST /channels/:id/read` — Reads or updates read receipts.
- `GET /session` — Returns the identity of the active session.
- `/admin/v1/...` — The Admin API: applications, policy, API keys, webhooks, users, sessions, channels, members, history, moderation, and audit. It accepts a Console session or an API key (`Authorization: Bearer kithwire_sk_...`). A key works only on `/admin/v1/applications/:app/...`.
- `/api/auth/*` — Operator sign-in through Better Auth. It is not in `openapi.json`.
- `/console` — The static files of the Console. They are not in `openapi.json`.
- `GET /health` — Liveness. Returns 200 while the process serves HTTP. Public.
- `GET /ready` — Readiness. Returns 200 `{ "status": "ready" }` when both database pools answer within 2 s and every LISTEN lane is up. If not, it returns 503 `{ "error", "failing": ["database_write" | "database_read" | "listener", ...] }`. Concurrent callers share one check, and the gateway reuses its result for 1 s. Public.
- `GET /metrics` — Prometheus metrics as text. Public unless `METRICS_BEARER_TOKEN` is set.

Every non-2xx response has the body `{ "error": "..." }`. Some responses add fields or share a limit:

- A repeated `client_msg_id` returns 409 with the `id` and `created_at` of the stored message.
- A request that puts a channel above `CHANNEL_MAX_MEMBERS` returns 400 with `max_members`.
- Message sends over REST share the rate limits of the WebSocket (429).

The `HttpApi` groups in `src/rest/api/` define the routes, and `src/rest/server/` holds the handlers. `pnpm openapi:generate` writes `openapi.json` from these groups, and `pnpm openapi:check` verifies it.

## Logs

The gateway writes one JSON object per line to stdout. Every record has `level`, `timestamp`, `message`, `spans`, and `fiberId`. Error records add `cause`.

HTTP records add `userId` and `requestId`. The request id comes from the `X-Request-Id` header, or the gateway makes one. Audit rows of the Admin API store the same id. WebSocket records add `connId` and `userId`.

The gateway never logs a token. For process metrics and `kithwire_ws_frames_total{type,result}`, read `/metrics`.

## Testing

Run these commands from the repository root. Inside `packages/gateway`, omit the `--filter` option.

```bash
pnpm --filter @kithwire/gateway test:unit     # DB-free unit tests (no Docker required)
pnpm --filter @kithwire/gateway test          # Unit, property and integration tests (needs running Postgres and RustFS)
pnpm --filter @kithwire/gateway test:fuzz     # Nightly fuzz suites: chaos, raw framing, handshake, stateful model (FUZZ_NIGHTLY=1)
pnpm --filter @kithwire/gateway schemathesis  # Schemathesis against openapi.json (Docker)
```

By default, property tests and fuzzers use a fixed seed and a small budget. For a long run, use `FUZZ_RUNS=20000 FUZZ_SEED=random pnpm test`.

### Integration test environment

Start Postgres and RustFS before you run `pnpm test`. Set `TEST_DATABASE_URL` to a disposable database, because the suites clear its tables. The default is `postgres://kithwire:kithwire@localhost:5432/kithwire`. The role must be a superuser, because the delivery fixture skips triggers and renames tables.

Each suite starts the real gateway through `test/helpers/gateway.ts` on a port that the OS assigns. Service tests use `@effect/vitest`, with `TestClock` for timers. If the database does not answer within 1 second, the probe fails and reports the URL without its password. Turbo never caches gateway tests, because the state of live services can change between runs.

### Migrations

Run `DATABASE_URL=postgres://... pnpm db:migrate` from the repository root. The command applies the SQL files in `packages/gateway/sql/` in lexical order, each in its own transaction. It records each file in `schema_migrations` and skips recorded files on later runs. A session advisory lock lets only one run proceed at a time.

## Identities and permissions

Three kinds of caller use the gateway, each with its own credentials:

- **Users** hold Kithwire sessions, which work on client routes. `GET /session` returns the active identity.
- **Backends** call `/admin/v1` with scoped `kithwire_sk_` API keys ([server SDK](../../docs/server-sdk.md)).
- **Operators** sign in to `/console` through Better Auth ([Console guide](../../docs/console.md)).

The default `server_managed` policy lets only the backend manage channels. Each Application has its own users, and the gateway stores their profiles.

Products learn of activity through signed, durable [webhooks](../../docs/webhooks.md). The gateway sends [push notifications](../../docs/push-notifications.md) to offline Users through the Firebase project of each Application. To send them from your backend instead, use `offline_user_ids` in the `message.new` event.

While the database is healthy, a revocation takes effect within 60 seconds. A presigned download URL expires after 1 hour.
