# Testing

Two commands cover daily work:

- `pnpm verify:fast` is the DB-free inner loop: lint, typecheck, unit tests, design and contrast checks, docs build, conformance, and OpenAPI checks.
- `pnpm test` (`turbo run test`) is the full Vitest suite across all workspaces.

Turbo never caches gateway tests. It can cache the other workspaces, unless you pass `--force`.

## Suite overview

| Package | Scope |
|---|---|
| `@kithwire/chat-core` | Client, session rules, recovery, transport, decoder, reducer, collections, conformance vectors, and helpers for cards, URLs, attachments, and the timeline. Property and model tests cover the state machines, normalizer, decoder (against an independent oracle and the fuzz corpus), reducer, recovery, and offline queue. They also cover `ChatClientImpl` under `fc.scheduler`, the transport path through the state table, the timeline, web URLs, and attachment URL expiry. |
| `@kithwire/gateway` | DB-free unit suites for config, validation, and auth (`test:unit`, parallel, no Docker). `@effect/vitest` service tests for repositories, `PgListener`, timers under `TestClock`, and delivery and authorization on real Postgres with statement counts. Black-box suites over HTTP, WebSocket, Postgres, and RustFS. Property tests, fuzzers, and the opt-in probes `MEMORY_BUDGET=1` and `NOTIFICATION_CPU=1`. |
| `@kithwire/chat-react-native` | Hooks over the core controllers, the bounded message cache (model test), platform services, components under `react-test-renderer`, and render fuzzing. |
| `@kithwire/chat-react` | Hooks over the core controllers, components (rendered, not walked as element trees), cards, uploads, localisation, and render fuzzing with its regressions. |
| `@kithwire/console` | Typed Admin API client, cursor history, and rendering that depends on permissions, under jsdom and Node without a gateway. Covers the shell, sidebar, API keys, webhooks (the secret stays out of the mutation cache), channel detail, and conversation. |
| `@kithwire/server` | Unit suites over an injected `fetch` and a manual clock: options, abort, timeouts, retries, pagination, timestamps, errors, and guards. Compile-time contracts (`types.test.ts`), guards across the ESM and CJS builds (`test/dual-package.test.ts`), `@kithwire/server/webhooks` on Web Crypto (`test/webhooks-edge.test.ts`), and integration with a real gateway (`test/integration/admin-api.test.ts`). |
| Examples & scripts | `@kithwire/example-eve-channel` (with webhook mode and claim store), `@kithwire/load`, `@kithwire/example-{shared,react-native,scripts,web}`, and `pnpm test:scripts` (`scripts/test/*.test.mjs`, `scripts/native/*.test.mjs`). All example unit tests run on a fresh clone without `pnpm seed`. |
| Native SDKs | Android `chat-core` and `chat-ui` on Robolectric, through Gradle with JDK 17. iOS `KithwireChat` with `swift test`. On macOS, `xcodebuild` adds `ResyncRecoveryTests`, `SetupRecoveryTests`, and `KithwireChatUI`. |

**Authorization snapshots.** These tests run against real Postgres.

- `authorization-snapshots.test.ts` covers ingress revocation, failed misses, races, reconnects, and `TestClock` sweeps, with blocked closes among them.
- `fanout-performance`, `state-delivery-recovery`, and `live-sessions-performance` run in both snapshot modes.
- `snapshot-statements.test.ts` alternates the two modes over production frame paths and real HTTP history requests. With warm snapshots, the statement counts fall as follows:
  - Message: 10 to 2.
  - Stream and typing: 6 to 0.
  - Read receipt: 9 to 3.
  - History: 6 to 3.
- `message-fanout-race`, `snapshot-delivery-race`, `capability-refresh-outage`, `snapshot-member-budget`, and `key-generations` cover the remaining races and limits.
- `record-deadline` expects 503 before the upgrade and 1011 after it.
- The fast-check cache model suspends reads while other reads, invalidations, and clears run.

## Admin API and Console checks

These suites test the real gateway on real Postgres. Every test gateway serves the fixture export `test/fixtures/console`.

**API keys and Admin API**

- `api-keys` runs the key lifecycle across two gateways. Both refuse a rolled or revoked key from the next request. The suite also covers expiry, 403 for the wrong application, grant limits, cursor pages, and `pnpm apikey:create --roll`.
- `api-key-usage` checks `last_used_at` under `TestClock`.
- `admin-authentication`, `admin-applications`, `admin-directory`, and `admin-channels` cover credentials and the CRUD endpoints.
- `admin-audit` expects a row with its actor for each mutation and refusal, and no row for an admitted read.
- `admin-content` covers history, attachment URLs against RustFS, deletes through the outbox, and the audit log. It also checks that the server records Content reads, deduplicates them for 10 minutes, and fails closed.
- `channel-activity` and `admin-channel-order` check the single-statement activity upsert and the order of channels.

**Operators and Console**

- `operator-sessions` covers Better Auth sign-in, CSRF, CORS, and the separation of credentials across `/api/auth`, client routes, and `/ws`.
- `operator-roles` covers the roles.
- `operator-bootstrap` covers the owner bootstrap across two gateways, `pnpm operator:reset-password`, and `CONSOLE_ENABLED=false`.
- `console-files` covers headers, script hashes, caching, the fallback page, and path traversal.

**Properties**

- `admin-access.properties` covers the catalog, the roles, and `adminDecision`.
- `admin-isolation.properties` proves that no path of one Application answers with the data of another.

**Gateway role.** `integration/gateway-role` runs `packages/gateway/scripts/gateway-role.ts` against the test database.

- The role holds no attributes and owns nothing. Postgres refuses it DDL, TRUNCATE, trigger edits, and writes to the migration record.
- The role can use a table that a later migration adds. Each run of the script sets the password again.
- The script refuses the migrating role and any privileged role.
- The suite then starts the gateway as that role. It tests `/ready`, messages over WebSocket and REST, a presigned upload, and Admin API calls from an API key and an Operator.

**Secrets.** `committed-secrets` scans `git ls-files` for values assigned to guarded settings, and for literals that look like secrets. `secretProblem` must refuse each one. For this reason, tests generate their secrets with `randomBytes`.

**Readiness.** `readiness` holds a cached successful probe under `TestClock` and drops a lane. The answer must name `listener`.

## Connection ownership checks

`startTestGateway` always starts the record implementation. The helpers have no connection-owner parameter and no environment override.

- `registered-record.ts` drives real registration and frame handlers through a programmed socket, with an explicit close. `connection-lifecycle` and `frame-starter` cover the outcomes.
- `record-deadline` replaces the old deadline seam for request routes.
- The handshake suite keeps its assertions for resets, HTTP bodies, refusals, and the shutdown cutoff.

To test the memory budget, run `MEMORY_BUDGET=1 pnpm --filter @kithwire/gateway test test/record-memory.test.ts`. The fixture opens 2,000 real sockets and forces garbage collection. The limits are 5 KiB/socket while open, 0.5 KiB/socket after close, and zero retained records.

For the nightly fuzz suites, run `pnpm --filter @kithwire/gateway test:fuzz`.

## Run locally

```bash
pnpm install --frozen-lockfile
node scripts/dev-credentials.mjs     # SESSION_SIGNING_KEYS and CONSOLE_AUTH_SECRET in .env (appended to an existing one)
docker compose up -d --wait postgres rustfs
pnpm db:migrate
pnpm rustfs:setup
pnpm --filter @kithwire/chat-core build
pnpm app:create demo Demo
pnpm example:services &              # gateway + session backend, for pnpm seed
pnpm seed                            # creates or rolls the `examples` API key (backend-api-key.json); seed-output.json and seed-public.json, needed by the example web build and runtime samples
pnpm lint
pnpm build
pnpm typecheck                       # tests included (tsconfig.test.json)
pnpm test
pnpm conformance:check
pnpm openapi:check
```

Build before you typecheck or test, because the workspaces need the declaration files. Do not run a cleaning build while other checks read its output. The examples and root scripts import gateway source by relative path, and Turbo does not hash those imports. Verify them with `--force`.

**Test database.** Gateway tests delete the data in the domain tables, so use a disposable database.

1. Use a superuser role, because the delivery fixture sets `session_replication_role` and renames tables.
2. Set `TEST_DATABASE_URL` to the database. The default is `postgres://kithwire:kithwire@localhost:5432/kithwire`.
3. Set `DATABASE_URL` to the same database, because the migration command reads it.
4. Run `pnpm db:migrate`.

`test/helpers/database.ts` probes Postgres with one-second connection and query timeouts. If the database does not answer, the run fails with an error that hides the password. Tests never skip silently.

**Test gateway.** Integration suites start the real gateway through `startTestGateway()` in `test/helpers/gateway.ts`, and clear tables with `resetDatabase()`.

- `startTestGateway()` is the only place that builds the test `Config`. It runs `src/gateway.ts` on `127.0.0.1` port 0, with a short drain and captured logs.
- The OS assigns each port, so concurrent runs need only separate databases.
- Local RustFS stays on port 9000. To use another S3 server, set these variables:
  - `TEST_S3_ENDPOINT` (default `http://localhost:9000`).
  - `TEST_S3_ACCESS_KEY` and `TEST_S3_SECRET_KEY` (default `rustfsadmin`).
  - `TEST_S3_BUCKET` (default `kithwire-uploads`).
- The `@kithwire/gateway#test` Turbo task passes all `TEST_*` variables through.

**Vitest projects.** The gateway's `vitest.config.ts` defines two projects:

- `unit` runs the 43 DB-free suites in parallel (`pool: "threads"`, `fileParallelism: true`). Run it alone with `pnpm --filter @kithwire/gateway test:unit`.
- `integration` runs the Postgres and RustFS suites one file at a time (`fileParallelism: false`), because each suite clears shared tables. It excludes `test/fuzz/*.nightly.fuzz.test.ts` unless `FUZZ_NIGHTLY` is set.

**Upload suites.** These suites use real RustFS.

- `test/helpers/uploads.ts` presigns an upload, sends the PUT to the presigned URL, and posts the file message.
- `test/helpers/object-store.ts` reads, lists, and writes the bucket directly. Tests use it to inspect storage and to plant objects that no presigned URL accepts.
- `test/integration/upload-finalization.test.ts` runs against the live gateway. It covers valid attachments, upload races, budgets, and tenants. It also checks the bytes that an attachment serves after a second write to its upload URL.
- `test/upload-confirmation.test.ts` and `test/upload-cleanup.test.ts` drive confirmation and cleanup over `servicesLayer` (`test/helpers/upload-reservations.ts`). They wrap `ObjectStorage` with `Effect.provideService` only to put a fault at one exact moment, such as between HEAD and copy.

Upload expiry follows the database clock, so these suites age the rows in SQL (`age`). `TestClock` starts at the epoch and drives only the cleanup interval. Do not call `TestClock.setTime(Date.now())` over that layer, because the call does not return within the 20 s test timeout.

## Fuzzing and property tests

Tiers L1–L6 cover unit and property tests, model checks, fuzzing, OpenAPI contract checks, and native conformance.

**Budgets.** `fuzzParameters(defaultRuns)` (`@kithwire/chat-core/testing`) returns `{ seed, numRuns }` for fast-check.

- By default, the seed is fixed and each property has a small run count.
- For a long run, set `FUZZ_RUNS` and `FUZZ_SEED` (an integer or `random`), as in `FUZZ_RUNS=20000 FUZZ_SEED=random pnpm test`. An invalid value throws.
- `fuzzTimeout()` returns the Vitest default, or 30 minutes when `FUZZ_RUNS` is set.
- Turbo hashes `FUZZ_*`, so it never reuses the results of another budget.

**Regressions.** Add every shrunk counterexample as a named case beside its property. For examples, see `web-url.test.ts`, `session-reset.test.ts`, `sync-continuation.test.ts`, `render.regressions.test.tsx`, and `stored-text.test.ts`.

**L1, client logic (core, SDK caches).**

- `*.properties.test.ts` and `*.model.test.ts` in `packages/core/src/__tests__/` cover these areas:
  - State machines, normalizer, decoder, reducer, recovery, and Card Actions.
  - Timelines across time zones, web URLs against WHATWG `URL`, and attachment URL expiry.
  - Reasons for sync recovery, and transport paths.
- `chat-client.model.test.ts` drives the real `ChatClientImpl` over a stub transport, with `fc.scheduler` and manual timers.
- React Native adds `message-cache.model.test.ts`.

**L2, rendering.** `render.properties.test.tsx` in both SDKs renders arbitrary message lists (`@kithwire/chat-core/testing/arbitraries`). No list can throw or cause a React warning, and a duplicate key counts as a warning. Every link and source must be http(s).

**L3, gateway units.**

- `test/frame-decoder.properties.test.ts` compares `decodeFrame` with plain Ajv.
- `test/auth.properties.test.ts` covers session tokens, API key secrets, and policy monotonicity.
- `test/admin-access.properties.test.ts` covers the action catalog, the roles, and `adminDecision`.
- `test/upgrade-handshake.test.ts` compares generated handshakes with `ws`.
- `test/notify-truncation.properties.test.ts` checks the 7,900-byte boundary on real Postgres.

**L4, black box.** Two fuzzers are part of every run:

- `test/fuzz/frames.fuzz.test.ts` sends generated and mutated frames over a real socket. Each frame gets at most one reply, which echoes the `ref` and never carries 5000. A refused frame writes nothing, and the socket stays open.
- `test/fuzz/rest.fuzz.test.ts` expects 404 for ids of another application, and checks ownership. REST and WebSocket must accept the same message bodies.

The nightly suites run with `pnpm --filter @kithwire/gateway test:fuzz` (`FUZZ_NIGHTLY=1`). Set their budget with `FUZZ_RUNS`. No code reads `GATEWAY_FUZZ_RUNS` since the removal of the nightly workflow.

- `frames-chaos` runs the frame fuzzer behind a TCP proxy that delays and freezes Postgres.
- `raw-framing` writes RFC 6455 frames with `test/helpers/raw-ws.ts`.
- `handshake` checks the set of statuses and the return of every slot. No token can appear in an answer or a log.
- `model` compares two applications with a pure model of the database and of each client's view.

**L5, REST contract.** `pnpm --filter @kithwire/gateway schemathesis` (Docker) creates a user, session, and channel through the Admin API with `KITHWIRE_API_KEY`. It then runs Schemathesis against `openapi.json`.

- The hooks in `packages/gateway/scripts/schemathesis/hooks.py` send the API key on `/admin` routes and the session token on client routes.
- `run.ts` lists each excluded check with its reason.
- `test/openapi.test.ts` guards the patterns in the document and catches undocumented responses.

**L6, native.** `pnpm conformance:generate` writes `fuzz-corpus.json`: 404 server-frame texts, each with the verdict of `decodeServerFrame` (`scripts/native/fuzz-corpus.ts`).

- `core` checks that the generated server-frame schemas agree with the decoder (`server-frame-contract.test.ts`).
- `FuzzCorpusTest` (Kotlin) and `FuzzCorpusTests` (Swift) must reach the same verdicts. Each refusal gives one error event, and the socket stays open.

## Locations and helpers

**Core and SDK tests** live in `src/__tests__/*.test.ts(x)`.

- Core keeps its own doubles in `src/__tests__/support/` (`stub-transport.ts`, `fake-sockets.ts`, `memory-storage.ts`, `fetch-stub.ts`, `manual-timers.ts`). Inject dependencies through `ClientDeps` and `WebSocketTransportDeps`. Never install them as globals.
- SDK and collection tests use `FakeChatClient` from `@kithwire/chat-core/testing`, which implements the whole `ChatClient`:
  - It records what the SDK sent: connect, history, sends, typing, card actions, `upload.request`, and `file.send`.
  - It plays server events with `emit(...)`, holds replies with `holdPages`/`holdSends`, and counts `subscribers(...)`.
- The same entry exports `makeMessage` and `flush`.
- Assert outcomes that a user or a server can observe: text, roles, links, frames, and requests. Do not assert mock calls or styles.

**Gateway tests** live in `test/*.test.ts`, `test/*.properties.test.ts`, `test/fuzz/`, and `test/integration/*.test.ts`. Their helpers live in `test/helpers/`:

- Setup: `database.ts`, `gateway.ts`, `jwt.ts`, and `legacy-schema.ts` (old rows, then every migration).
- Identities:
  - `identity-fixture.ts` and `identity-layer.ts` provide the applications alpha and beta.
  - `admin-console.ts` exports `Caller` and `APPLICATIONS` (alpha and beta).
  - `admin-auth.ts` exports `adminPath`, `provisionApiKey`, `fullAccessKey`, `adminHeaders`, `adminFetch`, and `randomApiKeySecret`.
  - `operators.ts` exports `insertOperator`, `setPassword`, `signIn`, `signedInOperator`, and `consoleFetch`.
- Postgres fixtures and probes:
  - `delivery-fixture.ts` seeds Postgres and builds the real repositories, `Access`, and `Connections`. It needs a superuser.
  - `membership-fixture.ts` adds `rejoin` and `setUpSocket`.
  - `statement-probe.ts` records each statement by repository method through `Statement.CurrentTransformer`. A hook can run before the nth statement of a method.
  - `idle.ts` waits until background SQL settles.
- Network:
  - `tcp-proxy.ts` puts a proxy in front of Postgres (`setLatency`, `freezeOpenConnections`).
  - `raw-ws.ts` exports `connectRaw` and `encodeRawFrame`, and `ws-client.ts` exports `waitForMessage`, `roundTrip`, and `expectNoFrame`.
  - `frame-arbitraries.ts` generates frames, and `test-connection.ts` is a `Connection` in memory that records them.
- Other: `rest-channels.ts`, `metrics.ts`, `webhook-fixture.ts`, `webhook-receiver.ts`, and `effect-logs.ts` (captured logs with annotations).

**Time and silence.** Never assert silence after a fixed sleep. Assert it after a round trip on the same socket, or after a refused frame that the gateway handles last. Use `TestClock` for logic that depends on time: typing expiry, Stream expiry, rate windows, the 60 s revocation sweep, and the repository timeout.

**Suite lifecycle.** In integration suites, `beforeAll` probes Postgres, clears tables, and calls `startTestGateway()`, usually with a 15-second timeout. `afterAll` calls `stop()`, which is the real graceful shutdown. The gateway sends `connection.established` only after it holds its LISTENs, so a test can send immediately after that frame.

**Transport suites**

- `test/ws-setup-race.test.ts`, `test/listener-liveness.test.ts`, and `test/heartbeat.test.ts` guard against regressions in setup races, listener liveness, and heartbeat close.
- `test/ws-transport.test.ts` tests the transport through the real gateway:
  - The user limit under simultaneous connects, and refusal of paths other than `/ws`.
  - Frames sent during setup, the frame bound of each connection, and the 64 KiB frame cap.
  - Shutdown with a frame in flight, a client that never answers the close frame, and an invalid frame to a socket that closes.
- `test/pg-listener.test.ts` drives `PgListener` against real Postgres with `@effect/vitest` (`it.live`):
  - 500 channels on one backend, and release of shared channels.
  - Reconnect after `pg_terminate_backend`, and a channel first listened to after a reconnect.
  - A first connection that fails.
- `test/frame-metrics.test.ts` reads `kithwire_ws_frames_total` from `/metrics`.

**REST suites**

- `test/rest-responses.test.ts`, `test/rest-validation.test.ts`, `test/rest-rate-limit.test.ts`, `test/client-msg-id.test.ts`, and `test/message-content.test.ts` assert the REST wire.
- `test/wire-ids.test.ts` checks that BIGINT ids stay JSON numbers over REST and WebSocket.

**Webhook suites** send to a real HTTP receiver in the test process (`test/helpers/webhook-receiver.ts`). The receiver records the raw body and headers of each request, then answers a status or hangs. Its `verifiesSignature` does not share code with the gateway's signer.

- `webhook-delivery.test.ts` and `webhook-restart.test.ts` run the real gateway. They cover these cases:
  - A Channel with every member offline, and two gateways that deliver each event once.
  - Content only with `include_content`, and Application isolation.
  - A restart between the event and its delivery, and a backend that replies over REST with no socket.
- `webhook-worker.test.ts` drives retries, dead letters, timeouts, and leases with `TestClock` (`test/helpers/webhook-fixture.ts`). A fake `WebhookResolver` simulates DNS rebinding. Step the clock one second at a time, with `fixture.idle` between steps, because each poll runs real SQL.
- `webhook-subscription.test.ts` tests the subscription boundary across endpoint edits and open transactions (`fixture.commit`, `fixture.record`, `fixture.expand`).
- `webhook-claims.test.ts` covers claim tokens, due order, the timeout of a whole try, and the time in the signature. It also changes an endpoint during the lookup, between claim and request (`scriptedResolver().during`).
- `webhook-maintenance.test.ts` covers expiry, pruning, gauges, and resealing. `webhook-secrets-cli.test.ts` runs `pnpm webhooks:secrets`.
- `webhook-statements.test.ts` pins the statement counts.
- `webhook-units.test.ts` covers the signature vector, secrets, event allowlist, address tables, and retry schedule.
- `admin-webhooks.test.ts` covers the Admin API, its authority, and its audit. `webhooks-page.test.tsx` covers the Console against a fake Admin API.

**Push suites** send to a fake Firebase in the test process (`test/helpers/fake-firebase.ts`). It checks the signed assertion and the access token, records each push, and answers a scripted refusal.

- `push-units.test.ts` covers the notification text, the FCM message per platform, credential parsing, sealing, and the retry schedule.
- `push-notifications.test.ts` runs the real gateway. It covers device registration, who gets a push, retries, expiry, the Admin API, its authority, and its audit.
- The `pushes` vectors in the conformance fixtures hold the four `KithwirePush` parsers to one behavior.

**Delivery and authorization suites** run on the delivery fixture: `fanout-performance`, `presence-performance`, `live-sessions-performance`, `webhook-statements`, `state-delivery-recovery`, `terminal-stream-delivery`, and `session-revocation`. Their changes are real `UPDATE`s, and their failures are real too: a renamed table answers 42P01. They assert read bounds as the repository methods that ran.

## CI and manual verification

**Hosted checks.** `.github/workflows/ci.yml` runs on pushes and pull requests with Node 24 (`.nvmrc`) and pnpm 9.15.4. Its jobs run in parallel:

- Static checks, lint, build, typecheck, and unit tests.
- Sharded gateway integration tests on Postgres 16 and RustFS, with migrations and the readiness of a seeded gateway.
- Container checks: a Docker build without a push, `scripts/test/rustfs-container.sh`, and `scripts/test/rustfs-network.sh`.

`native.yml` runs the Android and iOS suites against a seeded gateway.

**Separate databases.** CI uses two databases:

- `DATABASE_URL` points to `kithwire`, which the seeded gateway uses.
- `TEST_DATABASE_URL` points to the disposable `kithwire_test`. CI migrates it with `DATABASE_URL="$TEST_DATABASE_URL"`.

The serial `integration` project isolates test files only from each other. A gateway that runs against the test database still drains the outbox and races the assertions. For local runs, use a test database that no other gateway uses.

**Long fuzz runs.** Run `FUZZ_RUNS=20000 FUZZ_SEED=random pnpm test` or `pnpm --filter @kithwire/gateway test:fuzz`. To repeat a failure, set `FUZZ_SEED=<seed>`.

**Container stack.** `scripts/test/rustfs-container.sh` tests `deploy/docker-compose.yml` with new secrets on each run. It creates the bucket and its credential twice, then runs the migrations and `db:gateway-role` twice. Inside the gateway container, `scripts/test/rustfs-compose-client.mjs` then makes these checks:

- **Health:** `/ready` and `/health` answer.
- **Database role:** The session is `kithwire_gateway`, with no attributes and no objects of its own. Postgres refuses it DDL, TRUNCATE, and writes to the migration record.
- **Messages:** An API key issues sessions, and a WebSocket `message.send` reaches the other member. A presigned upload arrives as a file message, and search finds the text.
- **Operator:** The owner sets a password from the link of `kithwire operator:reset-password`, signs in, and lists Channels in the Admin API. The Console export is available.
- **Storage:**
  - A HEAD of a missing key answers 404, and a PUT under `uploads/` succeeds.
  - A conditional copy to `apps/` succeeds, and a stale ETag answers 412.
  - GET, list, and bulk delete succeed.
  - RustFS refuses keys outside the two prefixes and outside the bucket.
  - The CORS preflight of a browser upload succeeds.

Last, the script checks that the gateway log holds neither the link nor its token.

**Network exposure.** `scripts/test/rustfs-network.sh` tests real server networking and Compose readiness with disposable fixtures. Before it starts a container, it runs two scripts:

- `scripts/test/compose-exposure.mjs` checks both Compose files:
  - The development file publishes on loopback only.
  - The deployable file refuses each missing required setting by name.
  - It publishes neither Postgres nor the RustFS console, and its gateway does not connect as the schema owner.
- `scripts/test/build-context.mjs` checks that `.dockerignore` excludes every credential and backup path in `scripts/test/private-paths.mjs`. `private-paths.test.mjs` makes the same check for `.gitignore`.

`docs/operations.md` describes the backup, restore, key-rotation, and readiness procedures verified against this stack.

**Manual checks.** There is no coverage configuration or threshold. SDK component tests do not prove browser layout or interaction. Test UI changes in the sample apps, with real browsers and simulators: multi-user chat, cards, streams, uploads, and accessibility (see `.agents/skills/kithwire-verify/SKILL.md`).
