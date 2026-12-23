# Technology Stack

## Runtime and Language

- **Language:** TypeScript 5.7+ in strict mode, in every package.
- **TypeScript config:** Each package extends `tsconfig.base.json` at the repo root (`target: ES2022`, `module: ESNext`, `moduleResolution: bundler`, `noUncheckedIndexedAccess: true`, `isolatedModules: true`).
- **Node.js:** Node 24 LTS. The root `engines` field requires `>=24.9.0`, and `.nvmrc` pins the version that CI uses. Vitest 5 needs Node 22.12+.
- **Package manager:** pnpm 9.15.4 (`packageManager` field in `package.json`).
- **node-linker:** `hoisted` (`.npmrc`), because Metro and React Native need it.

## Monorepo

Turbo 2.9+ (`turbo.json`) orchestrates the build.

- `core` builds before `gateway`, `react-native`, `react`, and `console`.
- Turbo caches the `build`, `test`, `lint`, and `typecheck` tasks, with outputs in `dist/**`. It never caches `@kithwire/gateway#test`. The `dev` task is `persistent` (watch mode) and has no cache.
- `FUZZ_RUNS`, `FUZZ_SEED`, and `FUZZ_NIGHTLY` are global env vars, so Turbo does not reuse a result from a different fuzz budget.
- Turbo does not track the examples that import gateway source by relative path. Verify them with `--force`.

## Packages and their Stack

### `@kithwire/chat-core` (`packages/core/`)

- A pure TypeScript library with no framework at runtime. Its only dependency is `uuid`.
- **Build tool:** tsup 8.x, which writes ESM (`dist/index.mjs`), CJS (`dist/index.js`), and `.d.ts`.
- **Exports:** The `exports` map in `package.json` serves ESM and CJS for three entries: `.`, `./testing` (fake client, fuzz parameters), and `./testing/arbitraries` (fast-check generators). `fast-check` 4.10.2 is an optional peer dependency, outside the bundle.
- **Test runner:** Vitest 5.x, with fast-check 4.10.2 for property and model tests. Ajv compares the generated schemas for server frames with the decoder.
- `gateway` and `react` consume the compiled package. `react-native` consumes the source through Metro.

### `@kithwire/gateway` (`packages/gateway/`)

- **Framework:** Effect 4. `effect`, `@effect/platform-node`, `@effect/sql-pg`, and `@effect/vitest` share one exact version (`4.0.0`, the first stable release). The pnpm `catalog:` in `pnpm-workspace.yaml` declares it once, together with `@effect/language-service` for the editor plugin. `pnpm effect:source` fetches the matching source into the gitignored `repos/effect`.
- **HTTP:** `NodeHttpServer` from `@effect/platform-node` runs one server for REST and WebSocket upgrades. Import it from the `@effect/platform-node/NodeHttpServer` subpath, because the package root also loads a Redis client. REST is an `HttpApi` (`effect/http-api`) with `Schema` params, query, and payloads.
- **WebSocket:** `ws` 8.x in `noServer` mode, under `NodeHttpServer`. `HeartbeatWebSocket` extends its socket class to record pongs and to cork the writes of each tick.
- **Frame validation:** `ajv` 8.x over `frameSchemas` (`validation/schemas.ts`). `scripts/native/conformance.ts` exports the same schemas to the native SDKs. Other checks cover storable text, metadata size, and nesting depth.
- **OpenAPI:** `packages/gateway/scripts/openapi.ts` writes `OpenApi.fromApi(RestApi)` to `packages/gateway/openapi.json`. Schemathesis (Docker image `schemathesis/schemathesis:stable`) fuzzes the gateway against that file (`packages/gateway/scripts/schemathesis/`).
- **Database client:** `@effect/sql-pg` runs the write pool (`DB_POOL_MAX`, default 6), the read-only pool (`DB_READ_POOL_MAX`, default 4), and one async-commit dispatcher. An `int8` codec keeps BIGINT ids as numbers.
- **Second Postgres client:** `pg` 8.13.x serves `packages/gateway/scripts/migrate.ts`, test fixtures, and Better Auth's Operator pool (max 2). `auth/operators/operator-auth.ts` is the only runtime source that imports it.
- **JWT:** `jsonwebtoken` 9.x signs HS256 Kithwire sessions (`auth/keys.ts`). A token has a string `kid` from `SESSION_SIGNING_KEYS`, issuer `kithwire`, audience `kithwire-client`, and the claims `app`, `sub`, and `sid`.
- **API keys:** Backends authenticate with an Application API key (`Bearer kithwire_sk_…`). Postgres stores only its SHA-256 hash (`auth/api-key-secret.ts`).
- **Operator auth:** `better-auth` ~1.7.7 (email and password, sign-up disabled, telemetry off) runs at `/api/auth/*`, entirely inside `src/auth/operators/`.
- **Object storage client:** `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` do real S3 signing behind `ObjectStorage`.
- **Metrics:** `prom-client` 15.x, behind `Metrics`, with its default process metrics.
- **UUID:** `uuid` 11.x (`v4`) makes the storage keys of uploads.
- **Logging:** An Effect logger writes one JSON object per line to stdout (`observability/json-logger.ts`).
- **Console serving:** Effect's `HttpStaticServer` serves the Console export at `/console` (`rest/server/console-route.ts`, `console-headers.ts`).
- **Environment loading:** `dotenv` 17.x loads `.env` from cwd and from `../../.env`.
- **Build tool:** tsup 8.x, with ESM output only (`dist/index.js`, `"type": "module"`).
- **Dev runner:** `tsx` 4.x in watch mode.
- **Test runner:** Vitest 5.x with `@effect/vitest` (`it.effect`, `it.live`, `layer`, `TestClock`). Property tests and fuzzers use fast-check 4.10.2.

### `@kithwire/chat-react-native` (`packages/react-native/`)

- **Framework:** React 18+ as a peer dependency. The dev dependency is React 19.
- **Bundler:** Metro, with no build step. `main` points directly to `./src/index.ts`, and the host app bundles the TypeScript source.
- **UUID:** `uuid` 11.x.
- **Test runner:** Vitest 5.x and `react-test-renderer`, with fast-check 4.10.2 for the cache model and render fuzzing.
- **Types:** `@types/react` 19.x.

### `@kithwire/chat-react` (`packages/react/`)

- **Framework:** React 18+ and React DOM as peer dependencies. The dev dependencies are React 19 and React DOM 19.
- **Dialogs and menus:** Base UI. A host can override the theme on the provider, and the override also applies to overlays in portals.
- **Styling:** Plain CSS with low specificity (`src/styles/theme.css`, `components.css`), shipped as `styles.css` with `:where(...)` rules. `--color-kithwire-*` custom properties set the theme.
- **State management:** Hooks wrap the core controllers (`createChannelMessages`, `createChannelStreams`, `trackChannel`) with `useSyncExternalStore`. The SDK has no store of its own.
- **Build tool:** tsup 8.x, which writes ESM, CJS, and `.d.ts` with `react` and `react-dom` external. The package exports `./styles.css` beside the JS.
- **JSX transform:** `react-jsx`, so components need no `React` import.
- **Test runner:** Vitest 5.x with fast-check 4.10.2. Render fuzzing goes through `renderToStaticMarkup` and React's reconciler.

### `@kithwire/console` (`packages/console/`)

- **Framework:** Next.js 15 static export (`output: "export"`, `basePath: "/console"`, `trailingSlash`), with React 19 and TanStack Query 5. The UI uses Tailwind 4, shadcn/ui, Base UI primitives, and the `better-auth/react` client.
- **Server:** None. The Console calls only `/admin/v1` and `/api/auth`, with `credentials: "include"`.
- **Build:** `pnpm console:build` writes `packages/console/out`, which the gateway serves. `pnpm console:dev` runs `next dev` on `:3200` against the gateway on `:3100`.
- **Test runner:** Vitest 5.x with Testing Library and jsdom.

### `@kithwire/server` (`packages/server/`)

- A typed Admin API client and an HMAC webhook verifier, with no dependencies. The verifier (`@kithwire/server/webhooks`) uses Web Crypto, so it also runs at the edge.
- **Generated types:** `openapi-typescript` generates `src/generated/admin-api.ts` from `packages/gateway/openapi.json`.
- **Build tool:** tsup 8.x, which writes ESM, CJS, and `.d.ts`.

### Native SDKs (`packages/ios/`, `packages/android/`)

- **iOS (`packages/ios/`):** Swift 6 and Swift Package Manager, for iOS 15+. The products are `KithwireChat` (core) and `KithwireChatUI` (UIKit and SwiftUI).
- **Android (`packages/android/`):** Kotlin and Gradle, for API 24+ on JDK 17. The modules are `chat-core`, `chat-ui` (Views), and `chat-ui-compose` (Jetpack Compose).

## Load harness: `@kithwire/load` (`examples/load/`)

- Runs on Node 24 with worker threads, `ws`, and `pg` (for `--direct-sql` provisioning and `pg_stat_activity`). Its types come from `@kithwire/chat-core`.
- Imports only `issueSessionToken`, `SigningKeys`, and `decodeSecretJson` from gateway source. To provision through the service API, it sends `KITHWIRE_API_KEY`.
- Has its own log-linear latency histogram, delivery ledger, and Prometheus scraper, and writes reports in JSON and Markdown.

## Database

- **Database:** PostgreSQL 16.
- **Schema migrations:** `pnpm db:migrate` (`packages/gateway/scripts/migrate.ts`) runs the plain SQL files in `packages/gateway/sql/` in lexical order. Each migration runs in one transaction, under an advisory lock, and records its name in `schema_migrations`:
  1. `001_schema.sql`: The 5 first tables: `channels`, `channel_participants`, `messages`, `read_receipts`, and `attachments`.
  2. `002_triggers.sql`: PL/pgSQL triggers that send `NOTIFY` on message inserts and participant changes.
  3. `003_indexes.sql`: Indexes, with GIN full-text search.
  4. `004_message_update_trigger.sql`, `005_message_update_trigger_truncate.sql`: Fan-out of `message.updated`, with the 8KB NOTIFY guard.
  5. `006_applications_and_sessions.sql`: `applications`, `users`, `sessions`, `service_nonces` (which 013 drops), `audit_events`, policy, and application ids on channels and participants. Also the triggers for `kithwire_membership`, `kithwire_auth`, and `kithwire_control`.
  6. `007_client_msg_id_per_sender.sql`: `client_msg_id` unique per (channel, sender), and an index on `attachments(message_id)`.
  7. `008_application_ids_required.sql`: Removes the `'default'` application id default from channels and participants.
  8. `009_message_search_vector.sql`: The `btree_gin` extension, the stored generated column `messages.search_vector`, and `GIN (channel_id, search_vector)` in place of `idx_messages_fts`. The migration role must have the right to create the extension. The table rewrite holds an exclusive lock on `messages` until it commits.
  9. `010_message_outbox.sql`: Durable event snapshots, prebuilt notification payloads, an atomic claim/delete/NOTIFY dispatch, and autovacuum settings for the queue.
  10. `011_listener_dispatch_watermarks.sql`, `012_sharded_notify_topics.sql`: Dispatch watermarks for recovery after a listener loss, and the 256 shard topics `msg_s00`–`msg_sff`.
  11. `013_api_keys.sql`: `api_keys` (SHA-256 `secret_hash`, 15-char `prefix`, `grants`, and a name that is unique among the unrevoked keys of an application). Adds `actor_type`/`actor_id` to `audit_events`, and drops `service_nonces`.
  12. `014_operators.sql`: Better Auth's `operators`, `operator_sessions`, `operator_accounts`, and `operator_verifications`, plus `operators.is_owner`, `operators.disabled_at`, and `operator_roles`.
  13. `015_channel_activity.sql`: `channel_activity`, the last created Message per channel. The migration backfills it, and the outbox dispatcher upserts it.
  14. `016_admin_list_indexes.sql`: Indexes for Admin lists: channels by application and creation, sessions by user and creation, and `lower(id)`/`lower(nickname)` prefix search.
  15. `017_webhooks.sql`: `webhook_endpoints`, `webhook_events`, and `webhook_deliveries`, with their SQL functions and triggers. Drops `applications.push_url`.
  16. `018_upload_reservations.sql`: Upload reservations, pending budgets per user, and immutable copy keys for attachments.
  17. `019_user_rate_limit_multiplier.sql`, `020_validate_user_rate_limit_multiplier.sql`: The `rate_limit_multiplier` of each user (1–100), and the `kithwire_users` trigger.
  18. `021_membership_change_watermarks.sql`: Timestamps and xids of participant changes, membership activations, and deletion watermarks. Recovery after a listener loss reads them.
  19. `022_inbox_indexes.sql`: Indexes for the channel list and unread counts of end users.
  20. `023_push_notifications.sql`: `push_configs` (one sealed Firebase service account per Application), `push_devices`, `push_events`, and `push_deliveries`, with the functions `wants_push` and `shown_to`.
- **No ORM:** The repositories in `packages/gateway/src/db/` run raw, parameterised SQL through `@effect/sql-pg`. A `Schema` per table decodes each row.
- **Real-time:** PG `LISTEN`/`NOTIFY` runs over four pinned `@effect/sql-pg` connections by default (`PgListener` in `packages/gateway/src/db/pg-listener.ts`).
  - The topics are 256 fixed message shards (`msg_s00`–`msg_sff`, by first UUID byte), plus `kithwire_membership`, `kithwire_auth`, `kithwire_control`, and `kithwire_users` (migration 019).
  - The payload guard truncates at 7900 bytes, which is the 8KB PG limit minus room for the topic name.
- **Full-text search:** `plainto_tsquery('english', q)` runs against the stored `messages.search_vector` (`to_tsvector('english', COALESCE(content, ''))`), through `GIN (channel_id, search_vector)` (`btree_gin`). Message reads list `MESSAGE_COLUMNS`, so the vector never leaves Postgres.
- **Data types:** `UUID` (channel IDs, `gen_random_uuid()`), `BIGSERIAL` (message IDs), `JSONB` (metadata columns), and `TIMESTAMPTZ`.

## Object Storage

- **Object store:** RustFS 1.1.0 (S3-compatible, Apache 2.0). The `server` target of `scripts/Rustfs.Dockerfile` pins the `rustfs/rustfs:1.1.0` image. It uses ports `9000` (API) and `9001` (console).
- **Storage keys:** `uploads/apps/<applicationId>/channels/<channelId>/files/<uuid>.<ext>` holds a pending upload. `apps/<applicationId>/channels/<channelId>/files/<uuid>.<ext>` holds an immutable attachment (`s3/storage-keys.ts`).
- **Presigned URLs:** `POST /channels/:channelId/uploads` returns a URL that the AWS SDK signs locally (`s3/object-storage.ts`).

## Infrastructure

**Docker Compose.** The repository has two Compose files (`docs/operations.md`).

- `docker-compose.yml` is local development infrastructure on `127.0.0.1`, and needs no `.env` file:
  - `postgres` (`postgres:16`, port 5432, volume `pgdata`).
  - `rustfs` (`scripts/Rustfs.Dockerfile` `server`, ports 9000 and 9001, volume `rustfsdata`, CORS through `RUSTFS_CORS_ALLOWED_ORIGINS`).
  - `rustfs-init` (`initializer`), which creates the bucket.
- `deploy/docker-compose.yml` is the deployable stack (project `kithwire-deployment`, settings in `deploy/.env`), and has no default secrets:
  - `postgres`, not published.
  - `rustfs`, on loopback with its console off.
  - `rustfs-init`, which creates the bucket and the gateway's RustFS user.
  - `migrate` (`kithwire db:migrate`).
  - `gateway` (`packages/gateway/Dockerfile`, loopback 3100).

**Gateway image.** The multi-stage build uses the exact Node version of `.nvmrc` at a pinned digest (`ARG NODE_IMAGE=node:<.nvmrc>-alpine@sha256:…`). `scripts/gateway-image-pin.mjs` generates and checks that line.

- A `console` stage builds the Console export, and the image keeps it in `/console/out`.
- The container runs as the non-root user `node`, and starts with `CMD ["node", "dist/index.js"]`. Its health check reads `/health` for liveness. Use `/ready` to route traffic.
- It carries `kithwire db:migrate|db:gateway-role|app:create|apikey:create|operator:reset-password|webhooks:secrets` (`packages/gateway/scripts/kithwire`). tsup bundles those scripts into `/app/scripts`.
- `pnpm deploy --prod --no-optional --config.node-linker=isolated` installs the locked production dependencies. Under the hoisted linker, `deploy` ignores `pnpm-lock.yaml`.

**Default gateway port:** 3100. The web example uses 3000.

## TypeScript Compiler Options (base)

From `tsconfig.base.json`:

| Option | Value |
|---|---|
| `target` | `ES2022` |
| `module` | `ESNext` |
| `moduleResolution` | `bundler` |
| `strict` | `true` |
| `noUncheckedIndexedAccess` | `true` |
| `noUnusedLocals` | `true` |
| `noUnusedParameters` | `true` |
| `isolatedModules` | `true` |
| `declaration` + `declarationMap` | `true` |
| `sourceMap` | `true` |

React packages set `noUnusedLocals` and `noUnusedParameters` to `false` in their local `tsconfig.json`.

## Build Outputs

- `packages/core/dist/`: ESM, CJS, and DTS (root and `testing` entries).
- `packages/gateway/dist/`: ESM only, for the Node server.
- `packages/react/dist/`: ESM, CJS, DTS, and `styles.css`.
- `packages/react-native/`: No dist output, because Metro consumes the source.
- `packages/console/out/`: The static Console export, which the gateway serves at `/console`.
- `packages/server/dist/`: ESM, CJS, and DTS (`@kithwire/server` and `@kithwire/server/webhooks`).
