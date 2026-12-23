# Architecture

## System Type

Kithwire Chat is a self-hosted **real-time messaging framework**, built as a **pnpm monorepo**. It has these parts:

- A standalone **Node.js gateway service** (`packages/gateway`). Clients connect to it.
- Two **TypeScript client SDKs** (`packages/react-native`, `packages/react`). They embed directly in host apps.
- A **shared core library** (`packages/core`). It holds the protocol contract, the client, and the framework-free logic for the gateway, TypeScript SDKs, and Console.
- **Native SDKs** (`packages/ios`, `packages/android`). They implement the same wire contract independently, and generated conformance files keep them aligned.
- A **Node server SDK** (`packages/server`, `@kithwire/server`). It gives backends a typed Admin API client and an HMAC webhook verifier.
- The **Console** (`packages/console`). The gateway serves this static Next.js export at `/console`, and Operators use it to manage Applications over the Admin API (`/admin/v1`).

The gateway is one server process, not a cluster of microservices. No message broker sits between it and Postgres, because PG LISTEN/NOTIFY does the fan-out.

## Core Architectural Pattern

The gateway is **one Effect program**. `gatewayProgram` (`packages/gateway/src/gateway-program.ts`) composes the HTTP server, REST routes, WebSocket transport, services, and logger into one layer. `src/index.ts` starts that layer with `Layer.launch` under `NodeRuntime.runMain`. Tests call `startGateway` (`src/gateway.ts`), which builds it in a scope of its own. `src/gateway-layer.ts` wires each service once.

The code has seven layers:

1. **HTTP ingress**
   - `ws/gateway-http-server.ts` owns the one Node server and sends REST through `NodeHttpServer.makeHandler`.
   - `ws/upgrade-handler.ts` handles `/ws` upgrades directly.
   - `rest/server/rest-routes.ts` mounts REST, CORS, error responses, and the HTTP fallback for `/ws`. It also mounts Better Auth (`/api/auth/*`, `operator-auth-route.ts`) and the Console files (`/console`, `console-route.ts`).
   - `ws/web-socket-transport.ts` runs the heartbeat and the shutdown drain.
2. **REST**
   - `rest/api/*-api.ts` declares the `HttpApi` groups, with a `Schema` for params, query, payload, success, and errors.
   - `rest/server/authorization-layer.ts` (client routes) and `admin-authorization-layer.ts` (`/admin/v1`) authorize each request once.
   - `rest/server/*-handlers.ts` holds one `Effect.fn` handler per endpoint.
3. **Authorization**
   - `auth/access.ts` makes the one decision for client requests, frames, and deliveries, over `auth/policy.ts`.
   - `auth/admin-access.ts` (`adminDecision`) makes the one decision for Admin API requests, over the action catalog in `auth/admin-actions.ts`.
   - `auth/session-auth.ts`, `auth/keys.ts`, `auth/api-key-secret.ts`, and `auth/operators/` prove who the caller is.
4. **Connection ownership and frame dispatch**
   - `ws/connection-setup.ts`, `connection-registration.ts`, `connection-record.ts`, and `socket-runtime.ts` give each connection one explicit record on one shared runtime.
   - `frame-receiver.ts`, `frame-dispatcher.ts`, and `frame-handlers.ts` decode, authorize, and dispatch frames.
5. **Domain handlers:** `ws/handlers/` holds one `Effect.fn` handler per frame type.
6. **Database access:** `db/*.ts` holds one `Context.Service` repository per table family, over `@effect/sql-pg`. Durable writes use the `DB_POOL_MAX` pool (default 6). Read-only authorization, profile, history, and delivery queries use the `DB_READ_POOL_MAX` pool (default 4).
7. **Async fan-out and delivery:** `fanout/notifier.ts` is a fiber that reads notifications from `PgListener`. `ws/broadcast-delivery.ts` and `ws/state-delivery-recovery.ts` authorize each recipient and recover missed frames.

The client SDKs render from **core controllers**:

- `ChatClient` (`packages/core/src/client/types.ts`) is the central contract. `ChatClientImpl` composes small collaborators: pending acknowledgements, sync cursors, recovery, Stream expiry, the server frame table, and session rules. Hosts and tests can inject its clock, timers, ids, `fetch`, and sockets.
- `Transport` (`packages/core/src/transport/types.ts`) abstracts the WebSocket. `WebSocketTransport` validates each server frame with `decodeServerFrame` before it passes the frame on.
- A typed `PubSub` (`packages/core/src/pubsub/index.ts`) sends client events to subscribers, and calls each one in isolation.
- `createChannelMessages`, `createChannelStreams`, and `trackChannel` (core `collection/` and `channel/`) own the state of one channel. The SDK hooks are thin wrappers over them, built on `useSyncExternalStore` and `useEffect`.
- `nextConnectionState` and `nextMessageState` (`packages/core/src/client/`) are the state machines that control each transition.

## Request Lifecycle

### WebSocket Connection

1. **Open.** The client opens `ws://<host>/ws` with `Sec-WebSocket-Protocol: kithwire, kithwire-token.<JWT>`. The gateway reads a query token only when `WS_ALLOW_QUERY_TOKEN` is on.
2. **Upgrade.** `gateway-http-server.ts` accepts WebSocket upgrades only. A request with any other `Upgrade` value stays ordinary HTTP, with its body intact. `WsUpgrades` validates the handshake, rejects paths outside `/ws`, reads the credential, and negotiates only `kithwire`.
   - A request without a credential gets 401.
   - A malformed HTTP upgrade to `/ws` gets 400, and the gateway does not log its credential.
   - An ordinary GET to `/ws` gets 404.
   - A frame over the payload limit closes the socket with 1009.
3. **Admission.** `SocketRuntime` runs `ConnectionSetup.accept` in a short setup fiber.
   - Admission limits the rate and the number of concurrent setups, and answers 503 with `Retry-After` past either limit.
   - Authentication checks the persisted session. An invalid credential upgrades, then closes with 4001.
   - `ConnectionSlots.take` reserves the user's slot atomically. It answers 429 when no slot is free, and 503 while the gateway stops.
   - If the raw socket closes, setup stops, even during a blocked authentication.
4. **Registration.** `ConnectionRecord` attaches its message and close callbacks immediately after the upgrade. Registration then does this sequence:
   1. Add an expiry entry and load the user's memberships.
   2. Add the record to `Connections`, then read the memberships again to reconcile that socket.
   3. Send `connection.established`, accept frames, and announce presence.

   Setup then ends. An idle connection is a record and plain registry entries, with no Effect scope, fiber, or captured context.
5. **Expiry.** `SessionExpiry` uses one deadline heap and one fiber for all sockets, and closes an expired session with 4001 `session_expired`. Startup subscribes to all 256 message shards, so connections and memberships never add a subscription.
6. **Release.** One idempotent, synchronous `release()` returns the slot first. It then unregisters the socket, removes its expiry entry, and interrupts active frames, newest first. Shared goodbye fibers clean up typing, Streams, and offline presence independently. The heartbeat tracks the socket until TCP close. At shutdown, the gateway drains its clients, then waits for slots and sockets inside a three-second cutoff.
7. **Failure.** A partial setup releases only what it acquired. A setup defect logs a sanitized cause and closes with 1011, which clients can retry. The setup deadline answers 503 before the upgrade, or closes with 1011 after it, and never sends a late HTTP response. Frames that arrive during setup wait in the record's queue.

Four global topics stay open for the life of the gateway, not per socket:

- `kithwire_membership`: The notifier (`membership-fanout.ts`) updates the registry and sends `participant.joined`, `participant.updated`, or `participant.left` with the stored row. `membership-recovery.ts` reconciles the changes it missed. `membership-order.ts` puts those in order with live changes, per membership.
- `kithwire_auth`: `ws/session-revocation.ts` closes the sockets of revoked sessions and disabled users with 4001. It also sweeps after each listener reconnect and every 60 s.
- `kithwire_control`: `ws/capability-refresh.ts` sends `channel.capabilities` after a policy, channel, or membership change. It coalesces those changes per application.
- `kithwire_users`: `rate-limit/user-rate-limits.ts` drops the cached rate-limit multiplier of the changed User. A reconnect or a missed notification drops all of them.

### Incoming WS Frame (Message Send)

1. **Schedule.** `ConnectionRecord` starts each frame on the one `SocketRuntime` FiberSet runtime. At most 32 handlers run per connection. At 32 pending frames the record pauses socket reads, which gives TCP backpressure. A release interrupts active handlers and discards pending frames.

   Typing and Stream frames run in order through `FrameReceiver`. While a Stream snapshot waits, a newer one of the same channel, Stream, and kind replaces it.
2. **Decode.** `FrameReceiver.handle` (`packages/gateway/src/ws/frame-receiver.ts`) decodes the text with `decodeFrame` (`ws/frame-decoder.ts`): a JSON parse, then Ajv `validFrame`.
   - `validFrame` is a type guard to core's `ClientFrame`. It enforces the 10 KB and 32-level cap on `metadata` and Card Action `data`.
   - Each string, keys included, must be well-formed UTF-16 without NUL.
   - The decoder normalizes ids to numbers once.
   - Each frame increments `kithwire_ws_frames_total{type,result}`. The type is `invalid` if the frame does not decode. The result is `ok` or the error code.
3. **Authorize.** `frame-dispatcher.ts` calls `Access.require(principal, FRAME_ACTION[type], target)`, then passes the frame to its handler in `FrameHandlers`.
   - The session must be active, and the user must be a member of a channel in the same application. The channel must be readable or writable, and the policy must grant the action.
   - A frame that names a message also checks the message. `message.update` and `message.delete` on the message of another user need the wider action.
   - A typing, Stream, or read frame that cannot reach the channel drops silently.
   - `sync.request` uses one `Access.delivery` decision for all its channels, and drops the channels that the session cannot read.
4. **Handle.** `MessageSendHandler` (`packages/gateway/src/ws/handlers/message-send.ts`) does these steps:
   - It refuses with 4000 a message without text, content over 5000 UTF-16 units, or the reserved `metadata._actions` key. It also refuses file messages and attachments, because REST binds uploads to their message.
   - It checks `RateLimiters.message`, and answers 4029 past a limit. The GCRA buckets default to 30/min per application-scoped user and 60/min per channel (`RATE_LIMIT_MESSAGES_PER_*`).
   - It checks that `parent_id` belongs to the channel (`ResourceBindings`).
   - It calls `MessageRepository.insert`, which stores the message and its outbox event in one durable transaction. The scoped dispatcher announces the event after commit.
   - It sends `message.ack`. If the sender already stored that `client_msg_id` in the channel, it answers 4090 with the stored `id` and `created_at`.
5. **Refuse.** A refusal is a `ProtocolError` (`ws/protocol-errors.ts`) that carries its wire code, and `errorFrame` turns it into the `error` frame. Any other failure is a defect. The gateway logs its cause with the connection and user ids, and answers 5000.

### PG NOTIFY Fan-Out

**Outbox.** Each message write appends its event snapshot and a SQL-built payload to `message_outbox`, in the same durable transaction (migration 010). The commit then sends one coalesced local wake. Scoped dispatchers claim up to 100 rows with `FOR UPDATE SKIP LOCKED`. One statement deletes those rows and sends their NOTIFY, on a dedicated async-commit connection. A jittered poll every 100–250 ms finds rows from direct SQL and crashed writers.

**Topics and size.** Migration 012 moves pending and new outbox rows to shard-only topics before gateways start. One SQL rule truncates each payload at 7,900 bytes of UTF-8, topic included.

**Stuck rows.** The dispatcher never uses a high-water message ID to skip work. Once per second, each gateway checks a limited, rotating cohort of pending IDs. Only an ID that stays pending for five seconds of observation triggers `1011 sync:<channel>`. A failed read increments a counter, writes a log line, and resets the observations, but closes no socket.

**Lost lanes.** After a real LISTEN loss, one batched query reads the dispatch watermarks and pending rows. Its result names the exact channels that changed, and recovery resyncs those. If that evidence is unreadable, recovery resyncs every local channel in the shards of the recovered lane.

**Activity.** The claim statement also upserts `channel_activity` once per channel in the batch (migration 015). It counts created messages only, and never moves a channel backwards. Admin channel lists can sort by activity without another write.

**Cost.** A warm send stays at 2 statements, and a dispatch at 1. By default, one gateway opens 17 Postgres connections: 6 writes, 4 reads, 4 listeners, 1 dispatcher, and 2 for Operators. The last two exist only while the Console is on. Fifty gateways need 850 connections plus probes (17 × 50).

1. `PgListener` (`packages/gateway/src/db/pg-listener.ts`) divides 256 fixed shard topics and four global topics across `LISTENER_CONNECTIONS` (4) pinned backends. The first UUID byte modulo the lane count selects the lane.
   - Probes start immediately, then wait `LISTENER_PROBE_INTERVAL_MS` (30000) after each answer. `LISTENER_PROBE_TIMEOUT_MS` (2000) is a soft threshold: a slow answer keeps the lane, and the gateway logs and measures the delay.
   - `LISTENER_PROBE_HARD_TIMEOUT_MS` (20000) is the budget for a lane that does not answer. An expired wait yields to I/O before the gateway judges it. Each unanswered slice spends its nominal duration, even when it runs late, and any notification resets the budget.
   - A good probe records the database time and the oldest active transaction ID. After a reconnect, migration 011 markers and pending rows prove which channels changed after that checkpoint, minus 2 s. The transaction ID covers late commits.
   - The `kithwire_membership` lane also reads the participant pairs that migration 021 marked in the same window. The notifier reconciles the pairs it holds locally with their stored rows. Other global topics and backlog overflow use their own fallback.
2. The notifier fiber (`packages/gateway/src/fanout/notifier.ts`) parses the message JSON and drops channels that are absent from `Connections`. It then decodes the payload with the `Schema` of its trigger (`notification-payloads.ts`). If a payload does not decode, the notifier logs a warning with the channel and skips it. Message notifications go to `message-fanout.ts`:
   - The trigger sets `truncated: true` on a payload over 7900 bytes. `message-completion.ts` then reads the full row and its attachments.
   - `UserProfiles.getProfile` reads the sender from the Kithwire users in Postgres. File messages get presigned attachment URLs.
   - `Connections.broadcastToChannel` gives the frame to `ws/broadcast-delivery.ts`, which makes one `Access.delivery` decision for all recipient sockets. That decision uses shared snapshots, or persisted reads on a miss or with snapshots off.
   - `ws/recipient-decision.ts` then selects `send | revoke | retry | skip` per socket. If authorization changed during the broadcast, the gateway reads it once more.
   - The gateway encodes a frame once, on its first write, and all recipients share that `EncodedFrame` (`Connection.sendEncoded`). A recipient gets its own encoding only when it needs a different frame, such as the join it missed in place of `participant.updated`.
   - If a recipient still misses a persisted frame, its socket closes with 1011 and reason `sync:<channelId>`, so that its client syncs the channel. This includes recipients whose authorization is unreadable.
   - `StateDeliveryRecovery`, over the pure `RecoveryBook`, keeps and retries state frames (participant, read, typing, presence). The gateway drops a transient frame and logs it.
   - Fan-out does not handle members without a socket. The push worker notifies their devices, and products learn of the message from its `message.new` webhook, where the delivering gateway fills `offline_user_ids` (see Webhooks and Push notifications below).

### Webhooks

Products learn about activity through signed, durable webhooks. No part of this path depends on a socket.

1. **Record.** The outbox claim statement also inserts one `webhook_events` row for each claimed outbox row whose Application has an enabled endpoint that subscribes to the event. It does this for `message.new`, `message.updated`, and `message.deleted`.
   - `webhook_interest` decides which endpoints are interested, and whether to build the content half.
   - The row takes `event_id = webhook_event_id(outbox id)`, and the statement then signals `WebhookWake`.
   - The statement never writes one row per endpoint, because that would put endpoints × batch work in the announce path.
   - Card Actions (`trg_card_action_webhook`) and membership changes (`notify_membership_change`) call `enqueue_webhook_event` in their own transactions.
   - An Application without endpoints writes nothing.
2. **Expand.** The worker of each gateway (`webhooks/delivery-worker.ts`) waits for a wake, or for a jittered poll of 500–1000 ms. `WebhookDeliveryRepository.expand` then turns events into deliveries.
   - One statement expands up to 100 events with `FOR UPDATE SKIP LOCKED`, and deletes them.
   - At most `EXPAND_BATCHES_PER_TURN` (10) statements run before each claim, so constant intake cannot starve sending. A turn that stops at this limit starts the next one immediately.
   - Expansion writes one `webhook_deliveries` row for each endpoint that is due the event. The event's `endpoints` column lists those endpoints as `<id>:<enable_grant>`, from the snapshot of the recording statement.
   - The endpoint must still have that grant and still subscribe. If someone disables and enables it before expansion, it does not get the event.
   - A row holds content only for an endpoint in the event's `readers`, under a content grant that has not changed. `WebhookEndpointRepository.update` increments the content grant when `include_content` turns on, and the enable grant when `enabled` does. It also increments `generation`, and so does a secret roll.
3. **Claim.** For each enabled endpoint, a `LATERAL` query selects due rows with `FOR UPDATE SKIP LOCKED`, oldest first.
   - `next_attempt_at` holds a real time from expansion onward, so a due retry does not wait behind newer events.
   - `endpointConcurrency` gives each endpoint one quarter of `WEBHOOK_CONCURRENCY`. The query subtracts the requests this gateway already has in flight, and counts them by claim token.
   - The claim increments `attempts`, sets a new `claim_token`, and moves `next_attempt_at` to the end of the lease (timeout + 20 s). If the gateway stops during a request, the row becomes due again at that time, and no work is lost.
4. **Send.** `WebhookDelivery.deliver` prepares the request, then hands it off.
   - It opens the sealed secret. `WebhookDestinations.vet` resolves the destination, checks each address, and pins the result.
   - For `message.new`, it reads the readable members of the Channel and removes those with a local socket. The remainder is `offline_user_ids`.
   - `renderEventData` renders the event from an allowlist. It includes content only if the claim says that the endpoint is due it.
   - One `handoff` statement confirms that the claim token is current and that the endpoint is enabled and of the same generation. If not, the worker releases the claim unspent (`released`) and sends nothing.
   - The worker then signs the body with the current timestamp and POSTs it. `WEBHOOK_TIMEOUT_MS` covers the full sequence, name resolution included.
5. **Outcome.** The worker settles a delivery by claim token, so a late request cannot change a row that another claim now owns.
   - A 2xx answer marks the row `delivered`.
   - Any other outcome records a failure class and the time of the next try. `retryDelayMs` doubles from 10 s to 6 h, with jitter over the upper half.
   - The row becomes `dead` when `attempts` reaches `WEBHOOK_MAX_ATTEMPTS`.
   - An Admin API redelivery returns the row to pending, due immediately, with the same event id.
6. **Maintenance.** Every 30 s, `makeWebhookMaintenance` does this work:
   - It dead-letters as `expired` each row that stayed pending for `WEBHOOK_RETENTION_DAYS`, measured from `queued_at`. It never deletes a pending row.
   - It deletes delivered and dead rows that long after `completed_at`.
   - It reseals under the active signing key each secret that a configured key opens (`secret-rotation.ts`).
   - It reads the gauges `kithwire_webhook_deliveries_pending` and `kithwire_webhook_events_unexpanded`, each capped at 100,000.
   - It reads `kithwire_webhook_events_oldest_age_seconds` from the `recorded_at` of the next event, not from the time receivers see. Past `EXPANSION_LAG_WARNING` (1 min), it logs a bounded warning. It never prunes such events.
   - It counts `kithwire_webhook_secrets_unrotated` after the reseal pass. The reseal is a compare-and-set, so a secret that another gateway seals under an old key in that time keeps the gauge above zero.

`rest/api/admin-webhooks-api.ts` declares the Admin API for endpoints (`webhooks.manage`). In `admin-webhook-handlers.ts`, only an actor that also holds `messages.read` can keep or turn on `include_content`. The handlers audit each successful create, update, roll, delete, and redeliver, with the endpoint, destination host, content flag, and enabled state. A create locks the Application row, so the 20-endpoint limit holds under concurrency. The list returns every endpoint.

### Push notifications

The push path has the same shape as the webhook path, in tables of its own.

1. **Record.** The outbox claim statement inserts one `push_events` row for each new message of an Application whose push is on, unless its metadata has `push: false`. The row names the message and copies no content.
2. **Expand.** The worker of each gateway (`push/delivery-worker.ts`) waits for `PushWake`, or for a jittered poll of 500–1000 ms. It replaces each event with one `push_deliveries` row per device. The devices are those of members who can read the channel, have not read the message, and have no socket on this gateway.
3. **Claim.** A claim takes due rows with `FOR UPDATE SKIP LOCKED`, sets a new token, and a lease of 30 s. It joins the message, the device, and the credentials again. Thus an edit, a deletion, a read, a revoked session, or a change of the configuration before the claim takes effect.
4. **Send.** `push/notification.ts` builds the text and the FCM message. `FcmClient` signs the OAuth assertion with the service account, and sends to the endpoints in `Config.pushEndpoints`. It ignores the `token_uri` of the uploaded file, so an Operator cannot send the assertion elsewhere.
5. **Outcome.** An accepted push leaves the table. A failure sets the next attempt (10 s, doubled, or `Retry-After`), up to 6 attempts. `UNREGISTERED` deletes the device.
6. **Maintenance.** Every 30 s, the worker removes pushes older than 1 h, reseals credentials under the active signing key, and reads the gauges.

`auth/sealed-secrets.ts` and `auth/secret-rotation.ts` hold the AES-256-GCM sealing and resealing that webhook secrets and push credentials share.

### WebSocket heartbeat

**Groups.** The `WebSocketServer` creates each socket as a `HeartbeatWebSocket` (`ws/heartbeat-web-socket.ts`). This `ws` subclass records the pong and the TCP bytes that it read after each ping. Setup registers the socket in `HeartbeatSockets` until TCP close. One transport fiber repeats `HeartbeatSockets.ping`, which judges one group from `heartbeat-schedule.ts` at a time.

The 15 s interval has 512 groups, ~29.3 ms apart. A new socket joins a group with the fewest members, and upcoming-ping order breaks ties. A group holds at most `ceil(peak concurrent sockets / 512)` entries, which is 30 entries at 15,000 sockets. Registration scans at most 512 small groups, so the heartbeat never touches the full population at once.

**Timing.** Each group has one deadline on the monotonic clock. The gateway resets it to the end of the slice plus the interval, which gives each socket a full response window. A due group always yields through an Effect sleep of at least 1 ms, even after a stall. No synchronous catch-up sweep and no per-socket timer exist. Short test intervals use at most one group per millisecond. A tick copies the members of its group before it writes, and a removal leaves the others in place, so churn cannot disturb the traversal.

**Liveness.** A socket is alive if one of these is true:

- It answered the previous ping.
- The gateway read a byte from it after that ping. A pong can wait behind other frames.
- The gateway paused its reader, because all 32 frame slots are full.

The gateway pings live sockets and closes the others. That close goes through the normal path and cleans up presence, Streams, and the registry. A permanent `error` listener stops an invalid frame on a closing socket from crashing the process. Native SDKs also ping the gateway every 15 s.

**Write order.** `send` and `ping` cork the TCP socket on the first frame of a tick, and a microtask uncorks it when that synchronous run ends. The frames of one socket leave in one write, in order, and a close flushes them first. While TCP needs to drain, data and pings share one `StreamWriteQueue`. Pings stay FIFO there and never replace a Stream snapshot. Both the queue drain and the close flush keep the original opcode.

**Tests.** `test/socket-corking.test.ts` guards the use of `_socket`, an internal field of `ws`. `heartbeat-slicing.test.ts` uses `TestClock` and real `ws` framing to check group size, cadence, dead-client deadlines, and cancellation. Suites on real TCP cover paused readers, drain, and the shutdown cutoff.

### Composition and shutdown order

`gateway-layer.ts` wires the services from the bottom up:

- **Base and pools:** `GatewayConfig`, `Metrics`, `OutboxWake`, and the write and read `PgClient` pools.
- **Repositories:** `IdentityRepository`, `AdminAuditLog`, `ApiKeyRepository`, `ApplicationRepository`, `AdminChannelRepository`, `AdminUserRepository`, `OperatorRepository`, and `SessionRepository`. The others cover channels, participants, messages, attachments, and read receipts.
- **Auth and state:** `ObjectStorage`, `RateLimiters`, `UserProfiles`, `AuthorizationSnapshots`, `RevokedSessions`, and `OperatorAuth`. `OperatorAuth` holds Better Auth and its own `pg` pool (max 2), and is absent with `CONSOLE_ENABLED=false`.
- **Decisions:** `SessionAuth`, `Access`, `ResourceBindings`, `ApiKeyUsage`, and the owner bootstrap. `ApiKeyUsage` writes `last_used_at` at most once per minute per key, from a `FiberSet` that its layer owns.
- **Real-time:** `PgListener`, `Connections`, the timer services (`Presence`, `Typing`, `Streams`, `SessionExpiry`), and `FrameHandlers`.
- **Top:** the outbox dispatcher, the notifier, session revocation, capability refresh, `ConnectionAdmission`, and `ConnectionSlots`.
- **Webhooks, also at the top:** `WebhookWake`, `WebhookEndpointRepository`, `WebhookDeliveryRepository`, `WebhookResolver`, `WebhookDestinations`, `WebhookTransport`, `WebhookDelivery`, and the worker.

`gateway-program.ts` stacks the servers on those services: `gatewayHttpServerLayer`, then `WsUpgrades` with `ConnectionSetup` and `SocketRuntime`. The REST server follows (`HttpRouter.serve`, `withRequestContext`, 1 MiB body limit), then the WebSocket transport. The JSON logger sits below all of them.

Layers release from the top down, so a stop has a fixed order. SIGTERM, SIGINT, or SIGHUP starts it. Outside production, so does the close of stdin, for `tsx watch`. A stop by signal exits 0.

1. The transport drains.
   1. `ConnectionSlots` stops admission, and new upgrades get 503.
   2. `Connections.announceShutdown` sends `connection.closing` to each client.
   3. The gateway waits `drainMs` on the Effect Clock, or not at all when nobody is connected.
   4. `closeAll` closes each socket with 1001, 8 at a time. Records release their slots and start shared cleanup.
   5. A socket that does not answer the close frame in 3 s is cut off.
2. The HTTP server stops accepting requests and completes those in flight.
3. The notifier, `PgListener`, the Operator pool, and the query pools close. The database stays available until then.

`startGateway` builds the same layer with `Layer.buildWithScope`. It returns the bound port and an idempotent `stop()`. If a start fails, for example on a port in use or an unreachable LISTEN connection, it releases the layers it built.

### Authorization snapshots

`AuthorizationSnapshots` owns the reads of application policy, and the atomic reads of channel status, members, and admins. Its rules keep a cached decision as safe as a fresh one.

**Fences.** `GenerationCache` fences a pending read by its own key and the flush epoch, never by an unrelated invalidation. A request captures its policy and channel. A delivery captures each channel independently. If its own key races, the reader decides on uncached Postgres rows instead. Socket write guards keep the recovery of persisted frames independent.

`KeyGenerations` counts invalidations in a deterministic, capped map, and a clear changes the epoch. Warm reads add no entry, and LRU eviction does not invalidate a live fence.

**Capacity.** Only positive values count: 1,000 policies, `AUTHORIZATION_SNAPSHOT_CHANNELS` channels (default 30,000), and `AUTHORIZATION_SNAPSHOT_MEMBERS` members (default 500,000 in total, 100 per channel). A negative, oversized, failed, or raced miss cannot evict a positive value.

**Invalidation.** Client and Admin mutation handlers invalidate after commit. Notification ingress invalidates changes from other gateways. Capability refresh requeues a fence or guard change after 100 ms, while a failed read waits for a listener reconnect or a feed-loss refresh. After two races, the fan-out application lookup falls back to an uncached channel read.

**Revocation.** `RevokedSessions` records session and user tombstones as `kithwire_auth` notifications arrive. Connection indexes limit the denial to the affected principals. New REST principals still read their session.

Each numbered sweep flushes the snapshots and marks invalid principals. Only then does it append deduplicated closes, so a slow writer cannot delay it. After a failure, only a successful sweep that started later restores the session fast path. Tombstones and overflow stay until two successful sweeps start at least 30 s apart.

**Setup deadline.** `ws/setup-deadline.ts` starts before authentication and covers both upgrade and registration, with the margin from `auth/setup-limits.ts`. An event-loop stall can delay the timer past pruning, and the next 60 s sweep repairs that case. Overflow logs a warning and forces database reads, but the gateway continues to track new notifications. `/metrics` exports the tombstone count and the overflow status.

**Off mode.** `AUTHORIZATION_SNAPSHOTS=off` restores persisted authorization. The gateway then ignores local denial markers and skips the generation bump at membership ingress. Sweep closes run directly, and log their defects so that the periodic sweep survives. The setup deadline and the capability requeue apply only in `on` mode.

**Cost.** Ownership, mutation rows, references, profiles, and offline webhook recipients always read Postgres. Statement probes confirm the warm counts: message 10 → 2, Stream/typing 6 → 0, read receipt 9 → 3, and REST history 6 → 3. At 500,000 members, flat UUID ids keep ~51 MiB of heap (~108 bytes/member). Limits on entries and members are not a strict limit on bytes.

### REST Request

1. **Context.** `withRequestContext` (`observability/request-context.ts`) takes the caller's `X-Request-Id`, cut to 128 chars, or generates one.
   - It annotates each log line of the request with that id and `userId`. Admin audit rows store the same id.
   - It ends the request with one `Sent HTTP response` record: method, path, and status, never the query string.
   - `CorsLayer` and `ErrorResponsesLayer` wrap every route.
2. **Authorize.** Client channel routes run behind the `Authorization` middleware (`rest/api/authorization.ts`, `rest/server/authorization-layer.ts`).
   - The middleware decodes the bearer token, and reads the channel, message, and member with the schemas of the endpoint.
   - It maps the endpoint to a policy action through `ACTIONS`, which compiles only when it covers every endpoint. It then calls `Access.require` once.
   - A request without a token gets 401. A refusal gets 401, 403, or 404. An allowed request gets `CurrentUser` and `GrantedCapabilities`.
   - `/session` uses `Authentication`. `/admin/v1/...` uses `AdminAuthorization`, or `DeploymentAuthorization` for deployment endpoints. `/health` and `/metrics` (`SystemApi`) have no middleware.
3. **Decode.** HttpApi decodes params, query, and payload with strict `Schema`s (`rest/api/wire-schemas.ts`). The limits come from core `protocol/limits.ts` and `validation/schemas.ts`.
   - An unknown query param or body field is a 400 `{ error }` that names the location. So is a history page with both `before` and `after`.
   - An unsupported content type gets 415.
4. **Handle.** The handler (`rest/server/*-handlers.ts`) applies what the earlier steps cannot see. It checks the rate limits on message `POST` and search, and the body rules it shares with the WebSocket (`validation/schemas.ts`). It then calls the repository.
   - HttpApi encodes each declared failure from `rest/api/rest-errors.ts` with its status: `BadRequest`, `Unauthorized`, `Forbidden`, `NotFound`, `TooManyRequests`, `ServiceUnavailable`, or `DuplicateMessage`.
   - Any other failure is a defect. The gateway logs its sanitized cause and answers 500.

### Admin API

`/admin/v1` serves backends (API keys) and the Console (Operators) through one authorization pipeline.

1. **Map the call.** `AdminAuthorizationLayer` (`rest/server/admin-authorization-layer.ts`) reads the call (`admin-request.ts`). `ADMIN_ENDPOINT_ACTIONS` gives each endpoint its catalog action, and the code does not compile if one is missing. `me` and `listApplications` use `console.read`, a marker outside the catalog that any Operator passes. A path with an invalid identifier fails before the gateway reads a credential.
2. **Resolve one actor.** `makeResolveActor` (`admin-actor.ts`) accepts one of two credentials:
   - A `Bearer kithwire_sk_…` API key, checked by SHA-256 on the read pool for each request, with no cache.
   - A Console session cookie that Better Auth proves. One read-pool query then loads the owner flag and roles.

   Both credentials together get 400, and neither gets 401. All bad, revoked, or expired keys share one 401 body, and a disabled Operator gets 401.
3. **Check the origin.** Each cookie request, GET included, must prove that it comes from the Console. A cross-site page could otherwise forge a Content-read or refusal row. The gateway accepts one of these signals:
   - An `Origin` that equals the expected origin or a trusted Console origin. The expected scheme comes from `CONSOLE_PUBLIC_URL`, from TLS, or from `X-Forwarded-Proto: https` behind a trusted proxy.
   - Without `Origin`, `Sec-Fetch-Site: same-origin`.
   - Without either header, `x-kithwire-console`. Browsers omit both over plain HTTP outside localhost.

   Any other cookie request gets 403. The gateway logs a rejection that occurs before it proves the actor, but does not audit it.
4. **Decide.** `adminDecision(actor, action, applicationId)` (`auth/admin-access.ts`) makes the decision. A wrong Application or a missing grant gets 403.
   - A key acts only on its own Application, inside its grants.
   - An Operator acts by role: viewer, moderator, or manager. `content_read` adds `messages.read`.
   - The deployment owner holds each catalog action, `sessions.issue` included, plus the owner-only `applications.create` and `operators.manage`.
   - API key handlers limit the requested grants, and the current grants of a target key, to the actions that the actor holds. The update and roll statements carry a `grants <@ within` guard.
5. **Audit.** `admin-audit.ts`, over `AdminAuditLog` (`db/admin-audit-log.ts`), records each mutation and each refusal of an authenticated actor. The row holds `actor_type` (`operator` or `api_key`) and the request id.
   - The write is best effort, after the handler. If it fails, the gateway logs the failure and the answer stands. A crash before the write loses the row.
   - An interrupted request records `deny`, although its change can have committed.
   - A create adds the new id to the target. The gateway files a cross-Application refusal under the key's own Application, or in the deployment log (`application_id` NULL), never under the probed one.
   - Permitted reads of lists and metadata leave no row. Content reads do: each history or attachment URL request inserts a `messages.read` allow row before it reads.
   - Content reads deduplicate for 10 minutes per actor, target, and Application, on the database clock. If the insert fails, the read fails.
   - The owner-only `GET /admin/v1/audit-events` lists the deployment rows.
6. **Page.** Lists accept `?cursor=&limit=` (default 50, max 100) and return `{ items, next_cursor }`. A cursor is opaque base64url (`admin-cursors.ts`, `rest/api/admin-pages.ts`). A cursor that the gateway did not write gets 400, and so does an audit id that is not a safe integer. History keeps `before`, `after`, and `limit`.

**Better Auth and the Console.** Better Auth (`/api/auth/*`, `operator-auth-route.ts`) and the Console (`/console`, `console-route.ts`, `console-headers.ts`) sit beside `HttpApi`, outside `openapi.json`. The auth route drops `Authorization`, and Better Auth reads only its own cookie. A Kithwire Session or API key never reaches it, and a Console session never works on client routes or `/ws`.

**Owner bootstrap.** If no owner exists at startup, `auth/operators/owner-bootstrap.ts` creates or promotes `KITHWIRE_OWNER_EMAIL` under an advisory lock. It sets no password and logs no link. `operator:reset-password` prints `/console/set-password/#token=…`. The page reads the token from `location.hash`, clears the address, and sends the token only in the POST body.

**Static files.** The Console route serves `CONSOLE_DIR` through `HttpStaticServer`, with ETag/304 and ranges.

- A path without an extension redirects with 308 to its trailing slash. An unknown page gets `404.html` with status 404. A miss under `/_next/` or a path traversal gets 404.
- Hashed assets are immutable, and pages use `no-cache`. The CSP lists the SHA-256 of each inline script, which the gateway reads once at startup.
- `CONSOLE_ENABLED` turns off with `false/0/no/off` in any case, and an unknown value stops startup. When it is off, neither route nor the Operator pool exists, and `/admin/v1` accepts API keys only.

## Key Abstractions and Their Responsibilities

| Abstraction | File | Responsibility |
|---|---|---|
| `ChatClient` interface | `packages/core/src/client/types.ts` | The SDK contract for connection, channels, messages, uploads (`requestUpload`, `sendFileMessage`), and events (`onProtocolError` included) |
| `ChatClientImpl` | `packages/core/src/client/chat-client-impl.ts` | Extends `ChatEventSource`. Composes `PendingAcks`, `SyncCursors`, `RecoveryJournal`, `RecoveryCoordinator`, `StreamExpiry`, `ReadOutbox`, `handleServerFrame`, `session.ts`, and `outgoing.ts` |
| `Transport` interface | `packages/core/src/transport/types.ts` | The WebSocket contract: connect, `send` (which reports if the frame left), `onFrame`, `onFrameError`, `onRecoveryHint`, and `onStateChange` |
| `decodeServerFrame` | `packages/core/src/protocol/decode-server-frame.ts`, `server-frame-shapes.ts` | Validates each server frame against its shape, a mapped type over `ServerFrame`. Never throws. Returns `FrameDecodeError` with `not_json`, `unknown_type`, or `malformed` |
| Message collection | `packages/core/src/collection/` | `messageReducer`, `createChannelMessages`, and `createChannelStreams` |
| `gatewayProgram` | `packages/gateway/src/gateway-program.ts` | The full gateway as one layer, where layer order is shutdown order. `index.ts` starts it in production, and `startGateway` (`gateway.ts`) starts it in tests |
| `RestApi` | `packages/gateway/src/rest/api/api.ts` | An `HttpApi` of 16 groups: eight for the Admin API (deployment, admin, application, directory, content, API keys, webhooks, push), seven for clients, and one for the system. `openapi.json` comes from it |
| `Authorization`, `Authentication`, `CurrentUser`, `GrantedCapabilities` | `packages/gateway/src/rest/api/authorization.ts`, `rest/server/authorization-layer.ts` | The client middleware. Authorizes each request once, from its decoded route |
| `AdminAuthorization`, `DeploymentAuthorization` | `packages/gateway/src/rest/api/admin-authorization.ts`, `rest/server/admin-authorization-layer.ts`, `admin-actor.ts`, `admin-request.ts`, `admin-audit.ts` | The Admin API middleware. Resolves one actor (API key or Console session), finds the action in `ADMIN_ENDPOINT_ACTIONS`, runs `adminDecision`, and audits the result |
| `adminDecision`, action catalog | `packages/gateway/src/auth/admin-access.ts`, `admin-actions.ts` | `AdminActor` (`ApiKeyActor` \| `OperatorActor`), `KEY_GRANTABLE_ACTIONS`, the owner-only actions, and the actions of each role |
| `OperatorAuth`, owner bootstrap | `packages/gateway/src/auth/operators/` | Better Auth (email and password, sign-up off) over its own `pg` pool, and the set-password links. Creates the owner from `KITHWIRE_OWNER_EMAIL` without a password or a logged link |
| `ApiKeyUsage` | `packages/gateway/src/auth/api-key-usage.ts` | Writes `last_used_at` at most once per minute per key per gateway, off the request path. Evicts the oldest entry when its map is full |
| Console route | `packages/gateway/src/rest/server/console-route.ts`, `console-headers.ts` | Serves the static Console export at `/console`, with cache and security headers |
| `Access` | `packages/gateway/src/auth/access.ts` | `require(principal, action, AccessTarget)`, `delivery(principals, channelIds)`, `deliveryDecision`, `sessionIsActive`, and `memberCapabilities` |
| `ErrorResponsesLayer`, `CorsLayer` | `packages/gateway/src/rest/server/error-responses.ts`, `cors.ts` | Global REST middleware. Maps requests that do not decode (400), wrong content types (415), and defects (500) to `{ error }`. Applies `CORS_ORIGINS` |
| Repositories | `packages/gateway/src/db/*.ts` | One repository per table family, from `IdentityRepository` through `WebhookDeliveryRepository`. `repositoryCall` turns unexpected failures into defects, limits each call to 10 s, and measures it |
| `ConnectionSlots` | `packages/gateway/src/ws/connection-slots.ts` | Reserves a per-user slot atomically before the upgrade. Stops admission at shutdown, and opens a `Latch` when every slot is back |
| `HeartbeatSockets` | `packages/gateway/src/ws/heartbeat-web-socket.ts` | The `ws` subclass with write corking per tick, the set of open sockets, `ping` (liveness by pong, inbound bytes, or a paused reader), and `terminateAll` |
| `ConnectionAdmission` | `packages/gateway/src/ws/connection-admission.ts` | Limits the setup rate (`WS_MAX_SETUPS_PER_SECOND`, burst 32) and the number of concurrent setups (`WS_MAX_CONCURRENT_SETUPS`) per process. Answers 503 with `Retry-After` past either limit |
| Logger | `packages/gateway/src/observability/json-logger.ts`, `failure-cause.ts` | Writes one JSON object per line, with correlation ids at the top level. `logFailureCause` logs the class, category, and source location of a cause, without its message |
| `Connection` | `packages/gateway/src/ws/connection.ts` | The seam between transport and gateway: id, user id, principal, `send(ServerFrame)`, `sendEncoded(EncodedFrame)`, and `close`. `encodeFrame` is the only place where a frame becomes JSON |
| `PgListener` | `packages/gateway/src/db/pg-listener.ts` | An Effect service over fixed, pinned lanes with 256 shards and four global topics. Its probes tolerate pauses, and it recovers a gap in one batch |
| Notifier | `packages/gateway/src/fanout/notifier.ts` | The layer that forks the fiber for PG notifications, decodes them, and delivers them. Holds `kithwire_membership` |
| `Connections` | `packages/gateway/src/ws/connections.ts`, `connection-registry.ts`, `authorization-generations.ts` | The registry of sockets and channel members by identity key, the authorization generations, and the entry points for broadcast and shutdown |
| `SessionExpiry` | `packages/gateway/src/ws/session-expiry.ts`, `deadline-heap.ts` | Closes each socket with 4001 `session_expired` when its session expires. Uses one deadline heap and one fiber |
| Broadcast delivery | `packages/gateway/src/ws/broadcast-delivery.ts`, `recipient-decision.ts`, `state-delivery-recovery.ts`, `recovery-book.ts`, `state-families.ts` | Authorizes each recipient, closes sockets that must sync, and retains state frames |
| `ConnectionRecord`, `ConnectionSetup`, `SocketRuntime` | `packages/gateway/src/ws/connection-record.ts`, `connection-setup.ts`, `socket-runtime.ts` | Explicit release, short setup, and one gateway-owned runtime for callbacks. No idle fibers or scopes |
| `FrameReceiver`, `FrameHandlers` | `packages/gateway/src/ws/frame-receiver.ts`, `frame-dispatcher.ts`, `frame-handlers.ts` | Decodes, authorizes, and dispatches one frame, and maps its errors. Each frame type has one handler service |
| `Typing`, `Streams` | `packages/gateway/src/ws/typing.ts`, `streams.ts` | Own the timers for typing auto-stop (5 s) and Stream idle expiry, in `FiberMap`s. Clear them when the owner's last socket closes |
| `RateLimiters` | `packages/gateway/src/rate-limit/rate-limiters.ts` | The `message`, `cardAction`, `streamFrame`, `sync`, and `search` checks over `GcraLimiter` (`limiter.ts`). Reads time from the Effect `Clock` and counts refusals |
| `UserRateLimits` | `packages/gateway/src/rate-limit/user-rate-limits.ts` | Caches the multiplier of each User (migration 019, 100,000 Users). `kithwire_users` drops one entry. A reconnect, a missed notification, or the 60 s sweep drops all. `PUT .../users/:userId` sets it (`users.rate_limits` and `users.write`) |
| `ObjectStorage` | `packages/gateway/src/s3/object-storage.ts` | Owns two `S3Client`s. One signs PUT (`Content-Length`) and GET (`ResponseContentType`) URLs. The other runs `head`, the ETag-conditional `copy` (30 s cap), and the batched `remove` (5 s cap) |
| Storage keys | `packages/gateway/src/s3/storage-keys.ts` | `uploadKey` (`uploads/apps/<app>/channels/<channel>/files/<uuid>.<ext>`) names what a client PUTs. `attachmentKey`, the same key without `uploads/`, names what only the gateway's copy writes. Channel ids are lowercase |
| `UploadReservationRepository` | `packages/gateway/src/db/upload-reservations.ts`, `db/upload-reservation-queries.ts` | Owns `upload_reservations`: `reserve` (`FOR NO KEY UPDATE`, `UploadBudgetExceeded`), `find` (expiry on the DB clock), `recordCopy` (`MAX_UPLOAD_COPIES`), and `unattached`. `removeExpired` claims batches `FOR UPDATE SKIP LOCKED`. `uploadAttachmentQueries.attach` consumes a reservation and inserts its attachment in one statement |
| Upload confirmation | `packages/gateway/src/rest/server/upload-confirmation.ts`, `upload-refusals.ts` | `confirm` checks the reservation and the object size, then makes the conditional copy. `settle` deletes the upload or the failed copies, and never an attached key. `UploadRefused` maps to 400/404/409, and a storage failure to 503 |
| Upload cleanup | `packages/gateway/src/s3/upload-cleanup.ts` | `uploadCleanupLayer` sweeps at start and every minute, in batches of 100 reservations that expired an hour ago. Postpones a refused key with backoff, and tries again after a storage outage |
| `Presence` | `packages/gateway/src/presence/presence.ts` | Marks a user online immediately, and offline after `WS_HEARTBEAT_MS` (30 s) without a reconnect. Uses one `FiberMap` fiber per user |
| `UserProfiles` | `packages/gateway/src/user-profile/user-profiles.ts` | Reads profiles from the stored Kithwire users (`IdentityRepository`). A missing user is a defect |
| `WebhookDelivery`, webhook worker and maintenance | `packages/gateway/src/webhooks/delivery.ts`, `delivery-worker.ts` | Expands events, hands off and sends each delivery, and settles it by claim token, inside `WEBHOOK_CONCURRENCY` (a quarter per endpoint). Every 30 s, expires, prunes, reseals, and reads the gauges |
| `FcmClient`, push delivery, worker and maintenance | `packages/gateway/src/push/fcm-client.ts`, `delivery.ts`, `delivery-worker.ts` | Caches one access token per Application and credential generation. Expands recorded messages into one push per device, sends at most 32 at a time, and settles each by claim token |
| `WebhookDestinations`, `WebhookTransport` | `packages/gateway/src/webhooks/destination.ts`, `transport.ts` | Apply the SSRF rules, one public table and one optional private table, at configuration and at delivery. POST to the pinned addresses and follow no redirect |
| `OfflineQueue` | `packages/core/src/queue/offline-queue.ts` | A FIFO queue of `message.send` frames in `CacheStorage`. Removes a frame only after it is sent, and expires a send past the stale threshold |
| `createPubSub` | `packages/core/src/pubsub/index.ts` | A generic, typed event bus. Isolates subscribers and sends their failures to the injected `reportError` |
| Protocol contract | `packages/core/src/protocol/` | `frames.ts`, `limits.ts`, `client-actions.ts` (`CLIENT_ACTIONS`), `message-id.ts` (`WIRE_ID_PATTERN`), `websocket-protocols.ts`, `sync-recovery.ts`, `well-formed-text.ts`, and `errors.ts`. `server-frame-schemas.ts` derives the JSON Schemas for the native SDKs |
| Shared UI logic | `packages/core/src/{cards,url,attachments,timeline,channel}/` | `CardRegistry`, `buildCardRenderProps`, `parseActionOptions`, `isVisibleTo`, `parseWebUrl` (the host shown is the host opened), `createAttachmentUrls`, `attachmentKind`, `buildTimeline`, and `trackChannel` |
| State machines | `packages/core/src/client/{connection,message}-state.ts` | `nextConnectionState` over `CONNECTION_EVENTS` (`connect`, `open`, `drop`, `refresh`, `authRejected`, `disconnect`), and `nextMessageState` |
| Testing helpers | `packages/core/src/testing/` | `@kithwire/chat-core/testing` (`FakeChatClient`, `holdPages`/`holdSends`, `makeMessage`, `fuzzParameters`/`fuzzTimeout`) and `@kithwire/chat-core/testing/arbitraries` |
| `WebSocketTransport` (core) | `packages/core/src/transport/websocket-transport.ts` | The shared client transport, with full-jitter backoff. Each SDK's `createKithwireClient` constructs one |
| WebSocket transport (gateway) | `packages/gateway/src/ws/web-socket-transport.ts` | The ping loop and the shutdown drain. Stops upgrades, sends `connection.closing`, waits `drainMs`, closes with 1001, and cuts off stragglers after 3 s |
| `AuthorizationSnapshots`, `RevokedSessions` | `packages/gateway/src/auth/authorization-snapshots.ts`, `generation-cache.ts`, `revoked-sessions.ts` | Cached policy and channel authority with generation keys and fixed capacity. Fences for expiry and ingress revocation, with sweeps and direct reads as the fallback |
| Session revocation, capability refresh | `packages/gateway/src/ws/session-revocation.ts`, `capability-refresh.ts` | Closes revoked sockets after a notification, a reconnect, or the 60 s sweep. Sends `channel.capabilities`. `PendingRevocations` and `PendingCapabilities` coalesce the work |

## Data Flow Patterns

### Synchronous (REST)

Client SDK -> HTTP `Authorization: Bearer` -> `HttpApi` route (`Authorization` middleware, strict `Schema` decoding) -> handler -> repository (`@effect/sql-pg`) -> JSON response.

Clients use REST for channel CRUD, pages of message history, search, presigned upload URLs, file messages, and read receipts.

Backends and the Console follow the same path under `/admin/v1` (`AdminAuthorization`, `adminDecision`, audit). They manage users, sessions, channels, members, policy, and API keys there. They also read audited history and moderate messages, and each moderation delete goes through the durable outbox.

### Asynchronous (WebSocket + PG NOTIFY)

```
Client SDK
  -> Transport.send(ClientFrame)
       -> ws.send(JSON)
            -> Gateway FrameReceiver -> FrameDispatcher (Access.require) -> handler
                 -> MessageRepository.insert (Postgres)
                      -> durable outbox -> gateway batch pg_notify
                           -> PgListener.notifications
                                -> notifier (decode with Schema, message-fanout)
                                     -> Connections.broadcastToChannel -> broadcast delivery (Access.delivery)
                                          -> Connection.send(ServerFrame) -> each authorized connected client
                                               -> WebSocketTransport (decodeServerFrame) -> ChatClientImpl -> PubSub -> core collection -> hook
```

### Membership Changes

Each INSERT, UPDATE, or DELETE on `channel_participants` fires a trigger that sends `pg_notify('kithwire_membership', …)` (`sql/006_applications_and_sessions.sql`). The notifier decodes the event and runs `membership-fanout.ts`, which reads the stored participant for a join or a role change. It then does three things:

- It updates the local registry (`Connections.addChannelMember` or `removeChannelMember`).
- It broadcasts `participant.joined`, `participant.updated`, or `participant.left`.
- `capability-refresh.ts` sends `channel.capabilities` to the affected sockets.

A `BEFORE` trigger (migration 021) also stamps each changed row with `changed_at` and `change_xid`. The membership lane reads those marks after a loss.

### Ephemeral channel signals (typing, Streams)

Typing indicators and Agent Streams never touch the messages table. The dispatcher requires `message.send` for `typing.start` and `stream.update`, and `channel.read` for the stops. It silently drops a frame that cannot reach the channel. The handlers (`packages/gateway/src/ws/handlers/typing.ts`, `ws/handlers/stream.ts`) broadcast through `Typing`, `Streams`, and `Connections` to everyone except the sender. These frames need no `ref`, but a `stream.*` error echoes one if the client sent it. The gateway handles the typing and Stream frames of a connection in order.

**Streams** carry the live output of an Agent turn before the final Message exists:

- **Frames.** `stream.update {channel_id, stream_id, kind, text}` fans out as `stream.updated {…, sender_id}`. `stream.end {channel_id, stream_id, status}` fans out as `stream.ended {…, sender_id}`. `stream_id` is a client UUID, and `text` is a full snapshot, not a delta.
- **Caps.** Core `protocol/limits.ts` limits `kind: "text"` to 5000 chars and `"reasoning"` to 8000. `"activity"` must be a JSON array of ≤ 20 `{id, label, status, tool_call_id?}` items (`parseStreamActivity` in `validation/schemas.ts`). A violation gets 4000.
- **Rate.** `RateLimiters.streamFrame` accepts 10 stream frames per second per user, all kinds and `stream.end` together (`RATE_LIMIT_STREAM_FRAMES_PER_USER_PER_SEC`). Past that limit it answers 4029. Accepted frames increment `kithwire_stream_frames_total`.
- **Expiry.** `Streams` (`ws/streams.ts`) holds one `FiberMap` timer per channel and Stream. `stream.update` resets it, and `stream.end` clears it. After `WS_STREAM_EXPIRY_MS` (default 60000) of silence, the gateway broadcasts `stream.ended` with `status: "cancelled"`.
- **Disconnect.** When the sender's last socket closes, `Streams.disconnected` broadcasts `stream.ended` with `cancelled` for each live Stream, so viewers keep no stale placeholder. If another socket of the sender stays open, the Streams continue.
- **Scope.** Stream state stays in one process, like typing and presence. A client that reconnects sees only the final Message, through `sync.request`.
- **SDK.** `streamMessage(channelId, streamId, kind, text)` and `endStream(channelId, streamId, status)` on `ChatClient` send and forget. They get no ack, and `OfflineQueue` does not store them. Core normalizes incoming frames to the camelCase `StreamUpdate` and `StreamEnd` (`packages/core/src/types/stream.ts`), and emits `onStreamUpdated` and `onStreamEnded`.
- **View.** `createChannelStreams` keeps the view of a channel. Only the sender of a Stream can change or end it, and a final Message from that sender replaces it. Any state other than `connected` clears the view. SDKs show Agent UI only for a sender whose `Participant.isAgent` is true (`metadata.agent === true`), and use that flag only to render.

### Card Actions (persisted responses to Custom Cards)

`card.action` is the only client frame that changes the message of another user. The dispatcher requires `message.send` on the channel (4003 or 4004). `ws/handlers/card.ts` then does three steps:

1. It checks `RateLimiters.cardAction`, which shares the user's message bucket (4029).
2. It calls `MessageRepository.getById`. It answers 4004 "Card not found" if the row is absent, deleted, in another channel, or not `type: "custom"`.
3. It calls `MessageRepository.appendCardAction`, which runs `UPDATE … SET metadata = jsonb_set(metadata, '{_actions}', COALESCE(metadata->'_actions','[]') || $record)` with the same predicates. Concurrent actions all land. A card that someone deletes between the read and the write answers 4004 and stays deleted.

Success produces two broadcasts and one ack:

- `message.updated` reaches each member through the durable outbox and the notifier, like an edit. `message_notification_payload` (migration 010) applies the same 8KB NOTIFY guard. It sets `truncated: true` on a large payload, and the notifier reads the row again. A card with many responses still arrives complete.
- `card.actioned {channel_id, message_id, action, data, user_id, at}` goes directly from the handler to all online members, the sender included. One path uses a trigger and the other is direct, so clients must not assume an order between `card.actioned` and `message.updated`. Both carry the same `at` (`_actions[].at`).
- `card.ack {ref, message_id}` goes to the sender after the append succeeds. Each accepted action increments `kithwire_card_actions_total`.

`_actions` is a reserved key. `hasReservedMetadataKey` refuses client `metadata` that contains it, with 4000 and the echoed `ref` on `message.send` and `message.update`, or 400 `{ error }` on REST POST/PATCH. Product code reads `metadata._actions` but never writes it. An action card offers each action id once (core `parseActionOptions`).

### Agent turn over Kithwire (Eve adapter, `examples/eve-channel`)

The gateway contains no Agent-specific code. An Agent turn combines Streams and Card Actions, and its client connects as a Participant whose `metadata.agent` is `true`:

1. A human's `message.send` fans out as `message.new`. The adapter forwards it to the Eve session at address `channel_id` (`kithwire-to-eve.ts`). Eve exposes `from(address)` in route handlers only, so the message goes through a loopback `POST /kithwire/inbound`. `inbound.ts` validates its body.
2. `turn.started` sends `typing.start`. The adapter accumulates Eve's deltas and sends one `stream.update` snapshot per Kind every 300 ms. At that rate, three Kinds stay below 10 frames/sec/user. It cuts text at code points, inside core's limits.
3. `input.requested` sends a Custom Card with `custom_type: "agent.input"` (`agent-input-card.ts`), below the metadata cap. A human's `card.action` goes into `metadata._actions`. The resulting `card.actioned` makes the adapter call `respond()` on the Eve session.
4. `message.completed` sends `message.send` with `client_msg_id = stream_id`. The sender matches, so the core reducer replaces the Stream placeholder with the Message. Each completed block becomes one Message. The last block also carries `metadata.activity`, and `metadata.reasoning` if you configure it.
5. `turn.cancelled` or `turn.failed` sends `stream.end` (`cancelled` or `failed`). A failure also persists a `text` Message with `metadata.error`, because participants cannot send `system`.

See `docs/eve-integration.md` for details and configuration.

### Offline Message Delivery

`OfflineQueue` stores each message sent while the client is offline, with the time it joined the queue. On reconnect, `ChatClientImpl` sends the queue in FIFO order, and removes a frame only after the transport accepts it. A send older than the stale threshold of the cache rejects with `SendExpiredError`. `ReadOutbox` keeps the newest `markAsRead` position per channel and sends it on reconnect. The client drops typing signals.

`disconnect()` rejects pending sends and clears the queue. A `connect()` for a different user also closes the old socket immediately and clears Kithwire storage. After a restart, a persisted queue survives only when `kithwire_meta` names the same user and is recent.

### Reconnection

One shared `WebSocketTransport` (`packages/core/src/transport/websocket-transport.ts`) serves both TypeScript SDKs:

- It retries without limit, with full-jitter exponential backoff. Each wait is a random part of a ceiling that doubles from 1 s to 30 s (`WebSocketTransportDeps.random`).
- It changes state only through the connection table (`connect`, `open`, `drop`, `refresh`, `authRejected`, `disconnect`). A gateway 4001 earns one token refresh. An `AuthError` from the token provider is final (`unauthorized`).
- It calls `tokenProvider()` before each reconnect, to refresh the JWT.
- After `open`, the client sends `sync.request` batches of ≤ 100 channels, recovering channels first, and replays unacknowledged sends. It continues a channel only while pages advance past the requested cursor. A close with 1011 `sync:<channelId>` marks that channel for latest-page recovery.
- Each SDK's `createKithwireClient` constructs the transport, and only `@kithwire/chat-core` exports it.

## Error Handling Strategy

**Gateway (WS handlers):** A handler refuses a frame with a `ProtocolError` (`ws/protocol-errors.ts`) that carries a wire code:

- 4000: invalid input.
- 4001: authentication.
- 4003: not a participant, or denied by policy.
- 4004: channel, message, or card not found.
- 4029: rate limit.
- 4090: duplicate message.

Only `errorFrame` builds an `error` frame, and `fromAuthDenied` maps authorization refusals. Any other failure is a defect. `FrameReceiver` logs its cause with the connection and user ids. It then answers `{type: "error", code: 5000, message: "Internal server error"}`, and echoes the `ref` if the frame has one.

**Gateway (REST):** A handler fails with a class from `rest/api/rest-errors.ts`, which encodes to `{ error: string }` with status 400, 401, 403, 404, 429, or 409. A duplicate message (409) adds `id` and `created_at`. `ErrorResponsesLayer` gives the same shape to the errors that HttpApi raises itself (400 for a request that does not decode, 415 for a content type). It answers a defect with 500, after it logs the sanitized cause and the request id.

**Gateway (database):** `repositoryCall` turns undeclared failures into defects, and fails with "Database call timed out" after 10 s. With that limit, a frozen link releases its pooled connection and shutdown can complete.

**Client SDK:** `sendMessage` returns a `PendingMessage` with a `promise`. That promise rejects with a typed error (`client/errors.ts`) in these cases:

- The send timeout passes (default 5 s).
- An `error` frame names the same `ref` (`ProtocolError` with its code). A 4090 instead settles the promise with the id of the stored message.
- The host calls `disconnect()`, or the user changes.

If a `clientMsgId` is still pending, a second `sendMessage` with that id returns the first send. Error frames that answer no pending send go to `onProtocolError`, and so do frames that do not decode.

**Transport layer:** The transport guards `JSON.parse` only. Frame handlers and subscribers run in isolation, and their exceptions go to the injected `reportError`. `onclose` starts the reconnect through the state table.

**PgListener:** A socket error, a stopped backend, or a failed or late `SELECT 1` probe marks a connection as lost. The listener logs a warning with the cause. A supervisor fiber then reconnects with backoff (200 ms to 30 s, reset on connect), restores each fixed topic of that lane, and logs the reconnect. The first connection gets no retry: if it fails, startup fails.

## Membership setup race

All membership changes arrive on the `kithwire_membership` topic, which is open from startup. A change can arrive while a socket is still in setup, so setup reads the memberships twice:

1. `makeMembershipLoad` (`ws/membership-recheck.ts`) reads the user's memberships and their activations. The membership sequence number from before that read becomes the read point of the socket.
2. Setup registers the socket in `Connections`.
3. Setup reads again and makes the channels of that socket match the result, additions and removals alike (`Connections.reconcileMemberships`). The number from before this read becomes the new read point.

If a change reaches the socket during the second read, setup reads once more. If that read fails, setup fails. Later joins arrive through `Connections.addChannelMember`. An event at or before the read point changes nothing, because the read already included it.

Fixed shard subscriptions keep this protection without LISTEN ownership per socket. After a registration, a join watcher reads at most one sync batch from cursor zero. Only the newly joined sockets get it, and it covers messages that arrived before the membership event on another lane. If the history exceeds 100 messages, or the read fails, only those sockets start SDK sync recovery.

A lost lane or a full backlog can drop membership events. Recovery then reconciles them with the stored rows, through the same join, catch-up, and departure path. This also covers a socket that registered under an earlier `activation` (migration 021). REST membership checks query Postgres, a reconnect reads memberships again, and REST history recovers persisted messages.

## Gateway observability

- `GET /metrics` serves Prometheus text without a Kithwire session, so that infrastructure scrapers can read it. Restrict it at your proxy, or set `METRICS_BEARER_TOKEN`. The gateway then answers 401 without the matching bearer.
- `GET /health` is liveness.
- `GET /ready` (`rest/server/readiness.ts`) is readiness. Both pools must answer in 2 s, and each LISTEN lane must be established. If not, it answers 503 and names the dependency that failed.

Metrics carry no user or channel labels, which keeps their cardinality fixed:

- `kithwire_ws_connections`: WebSocket connections registered in `Connections`.
- `kithwire_ws_admissions_refused_total{reason}`: Refusals before the upgrade. The reasons are `setup_limit` (503, `WS_MAX_CONCURRENT_SETUPS`), `setup_rate` (503, `WS_MAX_SETUPS_PER_SECOND`), `user_limit` (429, `WS_MAX_CONNECTIONS_PER_USER`), and `stopping` (503).
- `kithwire_ws_connection_setups`: Setups in progress, from admission to `connection.established`.
- `kithwire_ws_frames_total{type,result}`: Received frames by type (`invalid` if they do not decode) and result (`ok`, the error code, or 5000 for a defect).
- `kithwire_messages_sent_total`: Messages inserted through REST and WS. `rate(kithwire_messages_sent_total[1m])` gives messages/second. A replayed duplicate does not count.
- `kithwire_notify_broadcast_seconds`: Histogram from the receipt of a PG notification, through enrichment, to broadcast. It does not measure the full time from transaction to client.
- `kithwire_rate_limit_rejections_total`: Each `RateLimiters` refusal: REST and WS messages, Card Actions, Stream frames, sync budget, and searches.
- `kithwire_stream_frames_total`: Accepted `stream.update` and `stream.end` frames, which the gateway never persists.
- `kithwire_card_actions_total`: Card Actions appended to `metadata._actions`.
- `kithwire_listener_reconnects_total`: Successful reconnects of the PG listener. The first connection does not count.
- `kithwire_listener_topics`: Confirmed topics on live listener sessions, 260 when healthy (256 shards plus four globals). A lost session leaves the count until its `LISTEN` succeeds again. Socket and membership churn has no effect.
- `kithwire_db_query_seconds`: Duration of each repository call, with the wait for a pooled connection.
- prom-client default metrics: Process CPU, resident memory, heap, event-loop lag, open file descriptors, and GC.

An Effect logger writes one JSON object per line to stdout (`observability/json-logger.ts`):

- Each line has `level` (upper-case), `timestamp` (ISO 8601), `message`, `spans`, and `fiberId`. Errors add `cause`. Other fields go under `annotations`.
- Each HTTP line has a top-level `requestId` (the caller's `X-Request-Id` cut to 128 chars, or a generated UUID) and `userId` (from the verified bearer, or null).
- Each HTTP request ends with one `Sent HTTP response` record: `http.method`, `http.url` without the query string, and `http.status`.
- Each WebSocket line has `connId` and the authenticated `userId`.
- Each 4001 close writes one `WebSocket session closed` line (`ws/session-close.ts`) with `connId`, `userId`, `closeCode`, `closeReason`, and `closeSite`. `closeSite` is `upgrade`, `expiry`, `revocation`, `sweep`, `capability_refresh`, `delivery`, or `frame`.

Logs never contain bearer tokens, API key secrets, `kithwire-token` values, `?token=` values, or set-password links. `pnpm operator:reset-password` prints its link to its own terminal, with the token in the URL fragment. The browser sends that token only in the body of `POST /api/auth/reset-password`, and the gateway refuses Better Auth's GET reset form without a log line. `logFailureCause` removes messages that can quote input from request and database errors.

Monitor database query latency, listener reconnects, the rate-limit rejection rate, event-loop lag, and notify-to-broadcast latency. Set each alert threshold from the capacity of your deployment.

## Native transports

Swift uses `MainActor` serialization, `URLSessionWebSocketTask` (frames up to 16 MiB), and `AsyncStream`. `KithwireChat` also compiles on Linux (`FoundationNetworking`). Kotlin uses an isolated coroutine dispatcher, OkHttp, and `StateFlow`/`SharedFlow`.

The two native cores share generated schemas and conformance vectors, but no runtime code. Both cores obey the same contract:

- They validate frames against `server-frame-schemas.json`, and agree with the TypeScript decoder on the 404-entry fuzz corpus.
- They report a refused frame as an error event, and keep the socket open.
- They follow the connection table, back off with full jitter, and ping every 15 s.
- They follow the TypeScript rules for sessions, `clientMsgId` reuse, sync advance, wire ids, and the reducer. A disconnect clears the queue. A user change closes the old socket and clears storage.
- They authenticate in the WebSocket subprotocol and refresh the token on reconnect. A refusal from the token provider is final.
- They replay pending sends, and clear ephemeral Streams on disconnect.

On iOS, a client has `close()`. Each native UI layer implements the channel structure of five modules and four components, and the custom Card Registry, on its own.
