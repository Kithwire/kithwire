# Conventions

## Naming Patterns

### Files

- **Source files**: Use `kebab-case.ts` for files that do not hold a class (`connection-state.ts`, `message-grouping.ts`, `offline-queue.ts`).
- **Class files**: Use `PascalCase.ts` when a file exports one primary class (`MMKVCacheAdapter.ts`, `LocalStorageCacheAdapter.ts`).
- **React components**: Use `PascalCase.tsx`, and group components in subdirectories (`TextBubble.tsx`, `ConnectionStatusBanner.tsx`).
- **Module index files**: Put the barrel at the root of the directory, as `index.ts` or `index.tsx`.
- **Test files**: Use the `*.test.ts` suffix. Core, React Native, and React tests go in `__tests__/`. Gateway tests go in `test/`.
  - `*.properties.test.ts` marks property tests, and `*.model.test.ts` marks model tests.
  - `*.fuzz.test.ts` and `*.nightly.fuzz.test.ts` mark the gateway fuzzers.

### Functions

- Use `camelCase` for all functions.
- **Factory functions**: Use the `create` prefix (`createPubSub()`, `createChannelMessages()`, `createChatFragment()`).
- **Gateway Effect constructors**: Use the `make` prefix for an Effect that yields its services and returns a handler or service body (`makeMessageSendHandler`). Use the `*Layer` suffix for a layer value (`notifierLayer`, `jsonLoggerLayer`).
- **Hooks**: Use the `use` prefix (`useMessages()`, `useKithwireChat()`).
- **Handlers**: Use the `handle` prefix (`handleServerFrame()`).
- **Boolean functions**: Use the `is`, `has`, or `check` prefix (`isParticipant()`).
- **State transitions**: Use the `next` prefix (`nextConnectionState()`, `nextMessageState()`).

### Classes

Use `PascalCase` for all classes. The suffix states the role of the class:

- `Impl` for the implementation of an interface (`ChatClientImpl`).
- `Adapter` for a storage wrapper (`MMKVCacheAdapter`, `LocalStorageCacheAdapter`).
- `Transport` for a WebSocket class (`WebSocketTransport`).
- `Provider` for a React context provider (`ChatProvider`, `ThemeProvider`).

### Types and Interfaces

- Use `PascalCase` for all types.
- Use `interface` for structural types (`Config`, `ConnectionMeta`, `CacheStorage`).
- Use `type` for unions and aliases (`SendingStatus`, `ClientFrame`, `ServerFrame`).
- Use the `Events` suffix for event maps (`ChatEvents`).
- Use the `Props` suffix for component props (`KithwireChatProviderProps`).
- Use `as const` on error code objects, so that each code is a literal type.

## Import and Export Patterns

- Use named exports and imports. Default exports are for framework page entry points and tool config files only.
- Use the `type` keyword for type-only imports: `import type { Config } from "../config"`.
- Refer to workspace packages by their `@kithwire/` scope.
- Export each public API through the `src/index.ts` barrel of its package.
- Re-export types with the `export type { ... }` syntax.

## Error Handling

### Gateway (server-side)

- **WS errors**: A handler refuses a frame when it fails with a `ProtocolError` (`ws/protocol-errors.ts`). Only `errorFrame` turns that error into an `error` frame.
- **Error codes**: `packages/core/src/protocol/errors.ts` is the single definition of the wire codes. Each protocol error class carries its code from that file.
- **Defects**: Any other failure in a handler is a defect. `FrameReceiver` logs its cause with the connection and user ids, then answers 5000.
- **REST errors**: Fail with a typed error from `rest/api/rest-errors.ts`, and never throw in a handler. HttpApi encodes each error as `{ error: "message" }` with its HTTP status.
  - The errors are `BadRequest`, `Unauthorized`, `Forbidden`, `NotFound`, `TooManyRequests`, `ServiceUnavailable`, `DuplicateMessage`, `ChannelFull`, and `Conflict`.
  - `Conflict` (409) means that an Application id, an Operator email, or the name of an unrevoked API key already exists.
  - `rest/server/error-responses.ts` gives the same shape to requests that do not decode, wrong content types, and defects.
- **External calls**: A non-fatal call, such as a webhook delivery, does not fail the request that caused it. The gateway records and logs its error, and never swallows it.

### Client-side (SDKs)

- Decode each server frame with `decodeServerFrame`. Never cast one. If a frame does not decode, report it through `Transport.onFrameError` or `ChatClient.onProtocolError`, and keep the socket open.
- Reject with a typed error (`client/errors.ts`). Callers branch on the error class or on the gateway's `code`, never on the message text.
- Isolate subscribers and frame handlers from each other. Send their exceptions to the injected `reportError`.
- Keep the default timeouts: 10 seconds to connect and 5 seconds to send a message.
- Report storage that you cannot read through `reportError`, `onCorrupt`, or `onError`, then drop it. Never replace it with a silent default.
- Refuse unknown values of a closed wire set (message types, Stream kinds, capabilities) at the boundary. The UI shows its fallback for an unknown message type.
- Guard each context hook, `useDialog` included, with `if (!ctx) throw new Error("... must be used within ...")`.

## Protocol Field Naming

- **Wire protocol (WS/REST)**: Use `snake_case` (`channel_id`, `client_msg_id`, `sender_id`).
- **TypeScript domain types**: Use `camelCase` (`channelId`, `clientMsgId`, `senderId`).
- **Database columns**: Use `snake_case`, the PostgreSQL convention.

Convert names at the boundary, in the frame handlers.

## Code Formatting (Biome; `pnpm lint`)

- Indent with 2 spaces.
- Use double quotes for strings.
- End each statement with a semicolon.
- Put a trailing comma in multi-line constructs.
- Use the K&R brace style.
- Do not write JSDoc or TSDoc blocks.

## Comment Conventions

- Separate sections with `// --- Section name ---`.
- Write an inline comment only when the intent is not clear from the code.
- Do not write a silent catch block in gateway code (see "Fail fast" below).

## Generic Constraints

- Use `Record<string, any>`, not `Record<string, unknown>`. Under `noUncheckedIndexedAccess: true`, an interface does not satisfy `Record<string, unknown>`.

## Quality Principles

These principles apply to all code in the repository, and reviews check them. When you change code that breaks one, correct it in the same change.

- **Self-documenting code.** If a comment explains what a name, type, test, or signature must say, rename or retype instead. Keep the comments that remain short, and point to the place that enforces the fact (`// 8KB NOTIFY limit: sql/002_triggers.sql`).
- **Single responsibility.** Aim for ~50 lines per function, a cognitive complexity of 15, and ~250 lines per source file. Biome warns on the first two (`pnpm lint`). A few more lines are acceptable, so split along a real seam and not to satisfy the number. Do not add a catch-all module such as `utils.ts` or `helpers.ts` to `src/`.
- **DRY.** Keep one definition for each contract, check, constant, and fixture. Search for an existing helper before you add one. If you add a temporary workaround, state the condition that removes it.
- **Fail fast.** Validate at each boundary: frames, REST, environment, database rows, and external responses. Never turn an error into `null` or a silent default, and never invent a value for missing input. Give a field with a fixed set of values a literal union, not `string`.
- **Minimize side effects.** Pass dependencies into a module. Do not keep mutable state or singletons at module level. Read the environment only in config, and keep I/O, logging, and clock reads out of domain logic.
- **Testability.** Assert outcomes that a caller can see: frames on the wire, HTTP responses, and Postgres rows. Do not assert collaborator calls or source text. In integration tests, wait for an event, or poll a condition until a deadline. Never use a fixed sleep or a conditional assertion.

## Effect (gateway)

The gateway is one Effect 4 program (`effect@4.0.0`). Most blog posts and training data describe Effect 3, which is different.

### Look it up, never guess

1. Run `pnpm effect:source`. It fetches the Effect source for the catalog version into the gitignored `repos/effect`.
2. Before you use an Effect API, find it in `repos/effect` and copy the pattern. Search in this order:
   - `repos/effect/LLMS.md`.
   - `repos/effect/ai-docs/src/**`, for curated examples of services, errors, resources, testing, SQL, and the HTTP server.
   - The module source and its tests (`packages/effect/src/**`, `packages/effect/test/**`, `packages/sql/pg/**`, `packages/platform/node/**`, `packages/vitest/**`).
3. If an API is not in `repos/effect`, it does not exist in our version.

### Versions and imports

- Take every Effect package from the pnpm `catalog:` in `pnpm-workspace.yaml`, at one exact version. Never add an Effect package with a version range.
- Take each new 4.x release in one PR:
  1. Bump the catalog.
  2. Run `pnpm effect:source`.
  3. Read the `effect`, `@effect/sql-pg`, and `@effect/platform-node` changelogs.
  4. Run the full gateway suite.
- Import from `effect`, `effect/<module>` (`effect/sql`, `effect/http`, `effect/http-api`, `effect/socket`), `@effect/platform-node`, `@effect/sql-pg`, and `@effect/vitest`. Never import `effect/unstable/*`.
- Import `@effect/platform-node` through its `NodeHttpServer` and `NodeRuntime` subpaths. The package root also loads a Redis client.

### Shape of the code

Each rule names a file to copy from.

- **Services**: Write a service as a `Context.Service` class with the identifier `"@kithwire/gateway/<path>/<Name>"` and a `static readonly layer`. Construct it with `Name.of({...})`, as `ws/connection-slots.ts` does. If a service has a variant without dependencies, expose it as `layerNoDeps`. Wire services once, in `gateway-layer.ts`. Wire the server, REST, transport, and logger once, in `gateway-program.ts`.
- **Functions**: Write a function that returns an Effect with `Effect.fn("<Service>.<method>")`. Do not wrap `Effect.gen` in a plain function. A handler is a `make*` Effect that yields its services once and returns the function (`ws/handlers/message-send.ts`, `rest/server/channels-handlers.ts`).
  - On hot paths, use `Effect.fnUntraced`. `Effect.fn` captures a stack trace and opens a span, which costs ~6 µs per call against ~0.4 µs.
  - Hot paths per frame are `ws/broadcast-delivery.ts`, `FrameReceiver.handle`, `decodeFrame`, the dispatcher, `Access.require`, and the `message.send`, Stream, typing, and read handlers.
  - Other hot paths are `fanout/message-fanout.ts` and its callees, `ws/connection-setup.ts`, `ws/connection-registration.ts`, and `db/listener-session.ts` (`subscribeTopic`).
  - Keep `Effect.fn` on repository methods. `test/helpers/statement-probe.ts` uses the repository span to attribute each statement.
  - Never capture a setup context in cleanup that lasts as long as the connection, because records release synchronously. Gateway-scoped finalizers and active fibers keep their contexts until they complete.
- **Authorization races**: An authorization race is an expected, typed failure, never an `Effect.die`. Capture only the channel read, the policy read of its application, and the flush epoch. Then retry on fresh, uncached Postgres rows, and do not publish the raced value. Socket write guards still fence queued delivery.
  - Eviction is not invalidation. Mutation handlers invalidate snapshots after the repository transaction commits.
  - Capability refresh requeues fence and guard changes only. Channels that it cannot read wait for listener recovery.
  - Tombstone cleanup must keep its margin of two sweeps plus setup.
- **Errors**: Define a `Schema.TaggedError` class, or a `Schema.Error` with `httpApiStatus` for REST. A protocol error takes its wire code from `packages/core/src/protocol/errors.ts` (`ws/protocol-errors.ts`), the only definition of the codes.
  - Map errors to frames or HTTP responses in one place per transport (`errorFrame`, `rest/server/error-responses.ts`).
  - Declare in a repository only the failures that a caller handles. `repositoryCall` (`db/repository-call.ts`) turns all others into defects, limits each call to 10 s, and sends the cause to the log.
  - If a cause can quote input (SQL errors, request lines), log it through `logFailureCause` (`observability/failure-cause.ts`).
- **Database**: Write one repository service per table family (`db/channels.ts`). Use a row `Schema`, `SqlSchema` queries with the `sql` template, `Option` for a row that can be absent, and `RETURNING *` on mutations. Run one statement per query.
  - List `MESSAGE_COLUMNS` in message queries, not `*`, because `messages` also stores the generated `search_vector` (`db/message-row.ts`).
  - Pass JSON parameters with `sql.json(...)`.
  - The registry codec in the Postgres layer decodes `int8`, so ids stay JavaScript numbers (`db/pg-codecs.ts`).
- **REST**: Write REST as an `HttpApi` with one group per area. The group in `rest/api/` declares `Schema` params, query, payload, success, and errors. Its handlers go in `rest/server/` (`rest/api/channels-api.ts` with `rest/server/channels-handlers.ts`). Declare `query` on each endpoint, so that HttpApi refuses unknown parameters.
- **Admin API**: Put the endpoint on an `admin-*-api.ts` group under `/admin/v1`, and add its action to `ADMIN_ENDPOINT_ACTIONS` (`rest/server/admin-request.ts`). An endpoint without an action does not compile. `adminDecision` (`auth/admin-access.ts`) is the only decision, so never check a grant or role in a handler.
  - The middleware audits mutations and refusals. A handler that serves Content records the Content read before it reads (`rest/server/admin-content-handlers.ts`).
  - Lists answer `{ items, next_cursor }` through `rest/api/admin-pages.ts` and `rest/server/admin-cursors.ts` (`rest/server/admin-directory-handlers.ts`).
  - Add a new key-grantable action to `auth/admin-actions.ts`. If a role must hold it, add it to `ROLE_ACTIONS` also.
  - As one exception, history and search can return a JSON `HttpServerResponse` built from validated rows (`rest/server/message-read-responses.ts`). Byte-equality tests against the success schema and an unchanged OpenAPI document guard it. These handlers and the attachment enrichment use `Effect.fnUntraced`, but the repository spans stay traced.
- **Resources and timers**: Give each resource and timer an owner scope. Use `Effect.acquireRelease`, `Layer.effect` with finalizers, `FiberMap` or `FiberSet` for keyed timers (`ws/typing.ts`), and `Effect.forkScoped` for background loops (`db/pg-listener.ts`).
  - A connection releases through one idempotent, synchronous `ConnectionRecord.release()`. No `Effect.acquireRelease` or `Effect.addFinalizer` that lasts as long as a connection can capture setup context. Setup permits and gateway resources stay scoped.
  - Do not use `setTimeout`, `setInterval`, or `process.on` in gateway source outside `index.ts`.
  - `pollListenerIo` (`db/listener-probe.ts`) is the exception. Its two cancellable `setImmediate` yields guarantee a libuv poll between them, which Effect 4 `yieldNow` does not. Keep its deadlines on the Effect Clock, and replace it when Effect supplies an I/O-poll primitive.
  - Finalizers are uninterruptible. Listener retirement closes the transport before it joins the readers (`db/listener-session.ts`).
- **Config**: Read config once, through `Config` in `config.ts`, with defaults in `CONFIG_DEFAULTS`. Do not read `process.env` anywhere else. Decode secrets with a `Schema` (`auth/secret-json.ts`), and keep them `Redacted` until use. Better Auth reads some `BETTER_AUTH_*` variables itself (`concerns.md`), so pass it every option from `Config` in `auth/operators/operator-auth-options.ts`.
- **Better Auth**: Keep Better Auth inside `src/auth/operators/`, the only gateway runtime source that imports `pg`. The `OperatorAuth` layer owns that pool. `OperatorAuth` (`operator-auth.ts`) wraps the Promise API with `Effect.tryPromise`, and the rest of the gateway sees an Operator only as an `OperatorActor`.
- **Schemas**: `Schema.Record` silently drops each key that its key schema refuses. Use `KeyedRecord` when every key must be valid. A pattern reaches `openapi.json` only from a regular expression with the `u` flag. After you change `RestApi`, run `pnpm openapi:generate`.
- **Time**: Read time through `Clock`, `Effect.sleep`, and `Schedule`, so that tests can use `TestClock`.
- **Effect edges**: Call `runPromise` and `runFork` only at one of these edges:
  - `index.ts`, which runs `NodeRuntime.runMain` over `Layer.launch`.
  - `startGateway` in `gateway.ts`, the Promise entry for tests.
  - `SocketRuntime` in `ws/socket-runtime.ts`, the bridge from WebSocket callbacks through one layer-owned `FiberSet`.
- **Record connections**: After setup, an idle connection keeps no fiber, scope, copied context, suspended generator, or span. Only its record and plain registry entries stay in memory, and its id is a flat string. No other model of connection ownership exists.
  - To verify the budget, run `MEMORY_BUDGET=1 pnpm --filter @kithwire/gateway test test/record-memory.test.ts`.
  - The test opens 2,000 real sockets. It permits at most 5 KiB/socket, 0.5 KiB/socket after close, and zero retained records.
- **Logs**: Use `Effect.log*` with `Effect.annotateLogs`. The logger lifts `requestId`, `connId`, and `userId` to the top level (`observability/json-logger.ts`). Never log a token, an API key secret, or a set-password token or link. This rule has no exception: `operator:reset-password` prints its link to the caller's terminal, with the token in the URL fragment.
- **Frame validation**: Keep Ajv over `frameSchemas`, inside `Effect.try` (`ws/frame-decoder.ts`). Native conformance exports those schemas, so do not rewrite them in `Schema`.

### Tests

- Use `@effect/vitest`: `it.effect` for effects, `it.live` for real time or real connections, `layer(...)` for a shared layer, and `TestClock.adjust` for timers. Copy from `test/ws-timers.test.ts`, `test/connection-lifecycle.test.ts`, `test/pg-listener.test.ts`, and `ai-docs/src/09_testing/**`.
- Run integration tests against the real gateway program, real Postgres, and real RustFS through `test/helpers/gateway.ts`. Never mock Postgres.
- For delivery tests at service level, seed real rows with `test/helpers/delivery-fixture.ts`. Assert statement counts by repository method with `test/helpers/statement-probe.ts`. A hook ahead of a statement puts a change inside a read that is in flight, and a renamed table injects a failure.
- Replace a handler through the `FrameHandlers` service, never with `vi.mock`.
- Give property tests `fuzzParameters(defaultRuns)` and `fuzzTimeout()` from `@kithwire/chat-core/testing`. Keep each shrunk counterexample as a named regression test.
