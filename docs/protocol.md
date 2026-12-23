# Kithwire wire protocol

[`frames.ts`](../packages/core/src/protocol/frames.ts) is the authority for every frame on the wire. [`schemas.ts`](../packages/gateway/src/validation/schemas.ts) defines the frames and limits that the gateway accepts. The REST schemas in `rest/api/wire-schemas.ts` read the same limits.

`pnpm conformance:generate` writes the checked-in [conformance vectors](../packages/core/conformance/fixtures.json) and the native JSON schemas. It builds them from those files, the TypeScript state machines, and the reducer. `pnpm conformance:check` fails if a generated file is out of date.

The `connection` vectors are the state table of the client connection (`packages/core/src/client/connection-state.ts`). The TypeScript transport changes state only through this table. Its events are `connect`, `open`, `drop`, `refresh`, `authRejected`, and `disconnect`. Three of them describe a lost connection:

- `drop`: The socket closed, and the transport tries again.
- `refresh`: The gateway closed with 4001, and the transport tries once more with a new token.
- `authRejected`: The refusal is final, and the transport does not try again.

## Authentication and connection

A REST request carries `Authorization: Bearer <JWT>`. A WebSocket client connects to `/ws` and offers two subprotocols: `kithwire` and `kithwire-token.<JWT>`. The server selects `kithwire`. Never put a token in a URL.

**Refused connections.** The gateway can refuse a connection in four ways:

- **No credentials:** HTTP 401, before the upgrade.
- **Invalid session:** The gateway upgrades the socket, then closes it with 4001.
- **Too many connections for one user:** HTTP 429.
- **Not ready for a new connection:** HTTP 503 with `Retry-After: 1`, before the upgrade.

The gateway answers 503 for one of three reasons:

- The number of concurrent setups is at its limit (`WS_MAX_CONCURRENT_SETUPS`).
- The setup rate budget is empty (`WS_MAX_SETUPS_PER_SECOND`, 200/s per process, with bursts capped at min(rate, 32)).
- The gateway is in shutdown.

A 503 is temporary, so every SDK treats it as a dropped connection, never as an authentication failure, and reconnects with full-jitter backoff. The SDKs do not read `Retry-After` yet.

**Session refresh.** After the upgrade, wait for `connection.established {user_id, connected_at}`. The token provider of the host app returns Kithwire sessions. After a 4001 or an HTTP 401, the client asks the provider once for a new token.

The client becomes unauthorized, which is a terminal state, in two cases. The provider rejects authentication with a typed error, or the gateway answers 4001 or HTTP 401 a second time. The client then clears its pending acknowledgements, queued sends, and cache. A temporary failure of the network or the provider clears nothing, and the client can try again.

**Closes with 1011.** The gateway closes a socket with 1011 if an infrastructure failure stops the setup. It also closes a socket that missed a persisted frame, with the reason `sync:<channel_id>`. The reason tells the client which channel to sync. A socket misses a frame in three cases:

- The gateway cannot read the authorization of the recipient.
- Notification fan-out still fails after its retries.
- The gateway falls so far behind that it drops the notifications of the channel.

If the gateway drops membership changes, it closes every socket with 1011 and names no channel. Each client then reconnects with its current memberships.

**Reconnect and ping.** The reconnect delay starts at 1 second, doubles each time, and stops at a cap of 30 seconds. Every SDK waits a random time up to the current delay (full jitter), so clients that drop together do not reconnect together. The platform libraries answer WebSocket pings. The native SDKs also send a ping every 15 seconds, and replace the connection if the last ping got no answer. They thus find a half-open connection within 30 seconds.

**Authorization.** The gateway checks Postgres, or a current snapshot of policy and membership that notifications invalidate. With the default `AUTHORIZATION_SNAPSHOTS=on`, a revocation takes effect after the notification latency, for inbound and outbound frames. If a notification is lost, the 60 s session sweep or a listener reconnect flushes the snapshots and corrects the state. The sweep completes only while the database is healthy, so an outage has no guaranteed recovery time.

The gateway checks session expiry locally. REST authentication and WebSocket handshakes always read the stored session. To disable the snapshots and check Postgres on every operation, set `AUTHORIZATION_SNAPSHOTS=off`.

**Shutdown and disconnect.** `connection.closing {reason}` announces a gateway shutdown. When a client leaves the connected state, it removes its Stream placeholders and pauses the acknowledgement timers of pending messages. On reconnect, send `sync.request`, start the pending timers again, and replay the durable sends. An explicit disconnect rejects all tasks that wait. For another user, use a separate client and a separate storage namespace.

## Frame inventory

Every frame has a `type`. A client frame that writes a message or a Card Action also has a unique `ref`, and the acknowledgement or error echoes it. A successful delete is different: the gateway broadcasts `message.deleted` without `ref`. Native clients match it by channel and message ID.

| Client frame | Payload |
|---|---|
| `message.send` | `ref, channel_id, client_msg_id, msg_type, content, metadata?, custom_type?, parent_id?` |
| `message.update` | `ref, channel_id, message_id, content?, metadata?` |
| `message.delete` | `ref, channel_id, message_id` |
| `typing.start`, `typing.stop` | `channel_id` |
| `read.update` | `channel_id, last_read_msg_id` |
| `sync.request` | `channels: [{channel_id, last_msg_id}]` (maximum 100) |
| `stream.update` | `channel_id, stream_id, kind, text` |
| `stream.end` | `channel_id, stream_id, status` (`cancelled` or `failed`) |
| `card.action` | `ref, channel_id, message_id, action, data` |

The server sends 19 types of frame: `connection.established`, `connection.closing`, `message.ack`, `message.new`, `message.updated`, `message.deleted`, `typing.update`, `read.updated`, `presence.update`, `sync.response`, `participant.joined`, `participant.left`, `participant.updated`, `stream.updated`, `stream.ended`, `card.ack`, `card.actioned`, `channel.capabilities`, and `error`. The fixtures contain a runnable example of each one, and the native SDKs recognize all 19.

**Shapes and decoders.** [`server-frame-shapes.ts`](../packages/core/src/protocol/server-frame-shapes.ts) defines the exact shape of each server frame once, and the TypeScript decoder checks frames against it. From this file, `pnpm conformance:generate` writes `server-frame-schemas.json`, which is next to the client `frame-schemas.json` in the native resources.

The same command writes [`fuzz-corpus.json`](../packages/core/conformance/fuzz-corpus.json), a fixed-seed set of valid, minimal, and changed server frames. The changes include:

- missing fields, null fields, and fields of the wrong type
- unknown types and enum values
- lone surrogates, deep nesting, and a 70,000-character string
- text that is not a JSON object

The TypeScript decoder labels each entry `accept` or `reject`. A native decoder must reach the same verdict on every entry, without a crash.

**Forward compatibility.** Decoders ignore unknown fields, so a new field never breaks an older client. They reject unknown frame types, error codes, capabilities, and enum values. They also reject strings that are not valid UTF-16.

**Sender profile.** The embedded `sender` profile is the one exception to snake_case. The gateway sends `{userId, nickname, profileUrl?}`. The native `UserInfo` type decodes that shape and also accepts snake_case profile fields.

**Participant frames.** `participant.joined` and `participant.updated` carry the participant as stored: `{channel_id, user_id, role, joined_at, metadata}`. If a participant leaves again before the gateway reads the row, the gateway sends only `participant.left`.

Apply these frames as state. Do not count them as events, because a client can see a join or a departure that it already knows. This occurs when a lost or overloaded listener makes the gateway miss membership notifications. The gateway then announces each missed membership from storage. It sends `participant.joined` for an active member, whose role or metadata can be new, and `participant.left` for anyone else.

**Read positions.** `read.updated {channel_id, user_id, last_read_msg_id}` announces a committed read position. Positions move only forward. If a `read.update` or a REST `POST /channels/:id/read` is at or below the stored position, it succeeds, but the gateway announces nothing. A refused update also announces nothing.

When a position advances, the frame goes to every connected member who can receive it. This includes all sockets of the reader: the one that sent the update, and the user's other devices. When a client receives `read.updated` with its own `user_id`, it lowers its own unread count.

As with typing, only the gateway that commits the read delivers the frame, and only to its own sockets. `LISTEN`/`NOTIFY` does not carry it. A member on another gateway sees the new position on the next `GET /channels/:id/read`. `GET /channels/:id` contains no read position and no unread count. After a lost connection, the TypeScript SDKs call `GET /channels/:id/read`.

**Message fields.** The message type is `msg_type` over WebSocket, and `type` in REST and sync. An unset `custom_type` or `parent_id` is `null`. `content` and `metadata` are always present, and are `""` and `{}` when empty. The `code` of an error frame is one of 4000, 4001, 4003, 4004, 4029, 4090, or 5000.

**Suggested replies.** An Agent can put `suggested_replies`, a list of strings, in the `metadata` of a message. A client offers them below the newest message only, and only if the sender is an Agent participant. The gateway stores the key and does not interpret it. The Android and iOS SDKs render it. The other SDKs ignore it.

**IDs.** Server IDs are positive BIGSERIAL values. Native decoders keep them as 64-bit integers and also accept decimal strings. A `client_msg_id` must be an RFC 4122 UUID, unique per sender in a channel. In the native SDKs, pending messages and Stream placeholders have `id = 0` until the final message with the same `clientMsgId` replaces them. Clients remove duplicates of confirmed messages by server ID.

## Errors and validation

| Code | Meaning |
|---|---|
| 4000 | Invalid input |
| 4001 | Authentication failed |
| 4003 | Not a participant |
| 4004 | Channel, message or card not found (the message names which) |
| 4029 | Rate limit exceeded |
| 4090 | Duplicate client message ID. Use the returned `id` and `created_at` as the acknowledgement |
| 5000 | Internal failure |

A REST error has an HTTP status and the body `{error: string}`. If you repeat a `client_msg_id` on `POST /channels/:id/messages`, the gateway answers 409 `{error, id, created_at}` with the stored message. This is the REST form of 4090.

**Search.** `GET /channels/:id/messages/search` permits 30 searches per user per minute (`RATE_LIMIT_SEARCHES_PER_USER_PER_MIN`, HTTP 429). If the query runs for more than 2 s, the route answers 503 `{error: "Search timed out"}`. Try again later, or make the query narrower.

**Size limits.** The gateway enforces these limits on input:

| Input | Limit |
|---|---|
| Message content | 5,000 UTF-16 code units |
| Custom type and action names | 64 code units |
| Serialized metadata and action data | 10,240 UTF-8 bytes and 32 nesting levels |
| WebSocket frame (`WS_MAX_PAYLOAD_BYTES`) | 64 KiB. A larger frame closes the socket with 1009 |

**Content rules.** A text message must have content (4000, or 400 over REST). A file or custom message can omit it. The gateway owns `metadata._actions`, so a client cannot set it in a message. Clients can read system messages, but cannot send them.

Send file messages and attachments only with REST `POST /channels/:id/messages`. A `message.send` frame with `msg_type: "file"` or with attachments returns 4000.

**Strings.** Every string in a frame or a REST body must be valid UTF-16 without NUL characters, because Postgres cannot store anything else. This rule includes object keys. A lone surrogate such as `"\ud800"`, or a `"\u0000"`, returns 4000 (400 over REST).

**Rate limits.** Each limit has its own budget:

| Budget | Limit | What uses it |
|---|---|---|
| Messages per user (`RATE_LIMIT_MESSAGES_PER_USER_PER_MIN`) | 30/minute | `message.send`, `card.action`, REST `POST /channels/:id/messages` (429 over REST) |
| Messages per channel (`RATE_LIMIT_MESSAGES_PER_CHANNEL_PER_MIN`) | 60/minute | The same requests, except `card.action` |
| Stream frames per user (`RATE_LIMIT_STREAM_FRAMES_PER_USER_PER_SEC`) | 10/second | Stream frames |
| Synced channels per user (`RATE_LIMIT_SYNC_CHANNELS_PER_USER_PER_MIN`) | 1000/minute | `sync.request`, one unit per channel (4029 when empty) |

Each budget is a GCRA bucket. It admits up to the full limit at once, then refills evenly over its period. For example, a 30/minute bucket regains one message every 2 s, and a 10/second bucket regains one frame every 100 ms. A steady rate at the limit always passes, and a refused request spends nothing.

The gateway multiplies every per-user limit by the rate-limit multiplier of the user. This applies to messages, Card Actions, Stream frames, syncs, searches, and uploads. The multiplier is 1 unless a backend sets it through the Admin API, for example for an Agent that serves many channels. It never changes the per-channel limit.

## REST

- `GET /channels`, `POST /channels`, `GET /channels/unread`, `GET/PATCH /channels/:id`
- `POST /channels/:id/participants`, `DELETE /channels/:id/participants/:userId`
- `GET/POST /channels/:id/messages`, `PATCH/DELETE /channels/:id/messages/:messageId`
- `GET /channels/:id/messages/search?q=...`
- `GET/POST /channels/:id/read`
- `POST /channels/:id/uploads`
- `POST /push/devices`, `POST /push/devices/unregister`

**End-user channel list and unread counts.** `GET /channels` lists the signed-in user's active memberships in their Application, ordered by most recent activity (`last_activity_at DESC, id DESC`, truncated to milliseconds and falling back to `created_at` when a channel has no messages). Query parameters are optional `cursor` (opaque keyset cursor), `limit` (1–50, default 25), `status`, and `type`. Each channel includes up to 10 preview participants (other members first, with profiles), exact `participant_count`, `my_capabilities`, `last_message` (latest non-deleted message with attachment metadata and no presigned URLs), `last_read_msg_id`, `unread_count` (`0..99`), and `unread_count_capped` (true when more than 99 unread messages exist). Unread counts exclude the user's own messages, `system` messages, soft-deleted messages, and messages sent before `joined_at`.

`GET /channels/unread` returns `{unread_channels, unread_messages, capped}` across up to the 1,000 most recently active matching channels, capping each channel's unread count at 99 (`capped` is true when any channel has more than 99 unread messages or when the user has more than 1,000 matching channels). Both routes accept optional `status` and `type` filters, require the application-scoped `channel.list` policy action (evaluated against `member` policy rules, granted by default in both presets; deny `channel.list` in `deny.member` to disable client-side discovery), and include only channels where the user's role has `channel.read`.

**Participants and profiles.** `POST /channels`, `GET /channels/:id`, and `PATCH /channels/:id` return each active participant with a user profile. One SQL statement reads both. The profile has two fields:

- `nickname`: The nickname of the user, or the user ID if the user has none. The `sender` profile in `message.new` follows the same rule.
- `profile_url`: Present only if the user has one.

Every participant has a user row in the Application, so `nickname` is always present. Clients must still treat both fields as optional. A decoder that ignores unknown keys needs no change. The responses list only current participants, so the author of an old message who left has no profile here. If a client has received no `message.new` from that author, it has no name to show. WebSocket participant frames carry no profile.

**Member limit.** A channel holds at most `CHANNEL_MAX_MEMBERS` active members (default 100). Members who left do not count. A request that goes over the limit returns 400 `{error, max_members}`. This applies to `POST /channels` and `POST /channels/:id/participants`, on client and service routes. A client route also counts the creator that it adds.

Concurrent adds never take a channel past the limit. If you add a current member again, the call succeeds and the member does not count twice. A channel that already has more members keeps them all, but accepts no new member until enough of them leave. The TypeScript client rejects with `ChannelFullError` (`maxMembers`). Swift `KithwireError` and Kotlin `KithwireException` report code 4000 with the gateway's message.

**History and sync.** History takes a `before` or `after` ID cursor and a `limit` (1–100, default 50). It returns `{messages, has_more}`. After a `sync.request`, the gateway sends one `sync.response` for each channel that the session can read. It skips the others (left, deleted, or foreign) without an error. If `has_more` is true, continue through REST with `after`.

On reconnect, clients also read the current page again, to pick up edits and Card Actions.

**Push devices.** `POST /push/devices` takes `{token, platform}`, where `platform` is `android`, `ios`, or `web`. It registers a Firebase registration token (1–2,048 printable ASCII characters, no spaces) for the User and the session of the request. `POST /push/devices/unregister` takes `{token}` and removes it. If the User does not have that token, the call also succeeds. Both return `{ok: true}`, and one User can make 30 of these requests each minute. A sender sets `metadata.push` to `false` to send a Message without a push. See [Push notifications](push-notifications.md).

**Deletion:** REST `DELETE` and WS `message.delete` both broadcast `{type: "message.deleted", id, channel_id}` to authorized online recipients on all gateways. The client that sent the WS frame receives the same broadcast, without `ref`. The outbox delivers the frame asynchronously after the durable commit. REST returns 204 after the commit and does not wait for the broadcast.

## Uploads

1. Send `POST` with `{file_name, mime_type, file_size}` to the upload route. The response `{upload_url, storage_key, expires_at}` is an **upload reservation**.
2. Send `PUT` with exactly `file_size` bytes to `upload_url`, with the same `Content-Type`. The signature covers `Content-Length`, so storage rejects any other length.
3. Send a REST message with `type: "file"`, a UUID `client_msg_id`, and `attachments: [{storage_key, file_name}]`.

**The reservation.** The gateway records the key for this user and Channel, with the declared size and the type of the extension. The reservation is valid until `expires_at`, which is one hour by the database clock and is also the lifetime of the URL. `storage_key` is opaque and starts with `uploads/`.

The gateway stores the message only if the reservation belongs to the same user and Channel, is not expired, and is not attached yet. Storage must also hold an object of exactly the reserved size. A reservation attaches to one message, and the transaction of that message decides it. If two messages race for one upload, one succeeds and the other receives 409.

**The attachment is a copy that the upload URL cannot write.** `upload_url` stays valid for its full hour, even after the message commits. For this reason, the gateway never serves the uploaded object. Before the commit, the gateway does three steps:

1. It reads the size and the ETag of the uploaded object.
2. It copies the object inside the bucket to a key of its own. The copy is conditional on the ETag, so it cannot contain the bytes of a later `PUT`.
3. It checks the size of the copy.

The `storage_key` of the stored attachment is the key of the copy, not the key that the message named. The gateway signs every download URL for the copy. After the commit, the gateway deletes the uploaded object. If a client sends another `PUT` to `upload_url`, no message can attach the result, and cleanup deletes it.

Each time that a message tries to attach an upload, the gateway copies the object to a new key. It does this at most five times per upload. If no message is stored, because of a lost race or a storage failure, the gateway deletes the copy and keeps the upload.

**Stored size, type, and name.** The attachment takes `file_size` and `mime_type` from the reservation, never from the message body. The body can still contain both fields, so existing clients need no change. The gateway ignores `mime_type`, and answers 400 if `file_size` differs from the reserved size. `file_name` is the display name, and its extension must match the reserved type. The Channel ID in the route can be in upper or lower case, but keys always use lowercase.

| Answer | When |
|---|---|
| 400 `Attachment key must belong to this application and channel` | The key is not an upload key of this Channel and Application |
| 400 `Attachment size does not match its upload` | The `file_size` in the body is not the reserved size |
| 400 `Attachment name does not match its upload's file type` | The extension of `file_name` is not of the reserved type |
| 404 `Upload not found` | The sender has no reservation for this key. The answer is the same for an unknown key, a cleaned-up key, and a key of another user, so it reveals nothing about other uploads |
| 409 `Upload is already attached to a message` | Another message used the reservation. If you repeat the message that used it (same `client_msg_id`), the answer is always the duplicate 409 `{error, id, created_at}` |
| 409 `Upload has expired` | `expires_at` is in the past. Reserve and upload again |
| 409 `Upload has no stored file` | The URL received no file. `PUT` the file, then send the message again |
| 409 `Stored file does not match its upload's size` | Storage holds an object of a different size under the key |
| 409 `Upload changed while it was being attached; send it again` | A new `PUT` changed the object between the gateway's check and its copy |
| 409 `Upload can no longer be attached; request a new upload` | The gateway copied the upload five times, but stored no message |
| 503 `Object storage unavailable` | Storage did not answer or could not copy. Retry with the same `client_msg_id` |

**Upload limits.** Each user has three limits:

- 30 reservations per minute (`RATE_LIMIT_UPLOADS_PER_USER_PER_MIN`, a GCRA bucket)
- 20 reservations that wait for a message (`UPLOAD_PENDING_MAX_PER_USER`)
- 256 MiB in total for those reservations (`UPLOAD_PENDING_MAX_BYTES_PER_USER`)

Past a limit, the upload route answers 429 `{error}`. In the order above, the errors are `Rate limit exceeded`, `Too many uploads are waiting for a message`, and `Uploads waiting for a message exceed the size limit`. A reservation stops counting when a message uses it or when it expires.

**Cleanup:** One hour after a reservation expires, the gateway deletes its record, its upload object, and every copy that no attachment names. It does this for used and unused reservations. It never deletes an object that an `attachments` row names. After cleanup, the key answers 404.

If storage refuses to delete an object, the gateway keeps only that reservation, and the others continue. It tries again after 5 minutes, then after 10, and doubles the delay up to one day. Each refusal increments `kithwire_upload_cleanup_refused_objects_total` and logs a warning with the number of tries.

**Storage permissions:** The gateway's credentials need these permissions on the bucket:

- `s3:PutObject`, `s3:GetObject`, and `s3:DeleteObject` on `uploads/*`, for presigned PUTs, size checks, copy sources, and deletes.
- The same three actions on `apps/*`, for copy destinations, presigned GETs, and deletes.
- `s3:ListBucket` on the bucket, for AWS S3. Without it, S3 answers a `HEAD` for a missing object with 403 instead of 404. The client then receives 503 instead of 409. RustFS always answers 404.

**Lifecycle rules.** The gateway cannot clean up two types of object, so add a bucket lifecycle rule for each:

- **Noncurrent versions:** On a versioned bucket, a delete by key leaves the old versions. Expire noncurrent versions.
- **Late uploads:** A `PUT` can start in the hour of the URL and finish more than an hour after it. The object then has no reservation. Expire objects under `uploads/` after a day or more. No message serves a file from there.

When you delete a message, the gateway keeps its row (`deleted_at`) and leaves the attachment file in the bucket.

**Downloads and file types.** A presigned download URL expires after one hour. Native caches do not store these URLs, and the UI reads the message again before it opens a file. WebSocket `message.send` does not store attachments.

The allowed extensions are `jpg`, `jpeg`, `png`, `gif`, `webp`, `heic`, `pdf`, `doc`, `docx`, `xls`, `xlsx`, `mp4`, and `mov`. The extension decides the size limit: 25 MiB for images and documents, and 100 MiB for `mp4` and `mov`. It also decides the stored `mime_type` and the `Content-Type` of the download, whatever the client declared. For example, `.pdf` is always `application/pdf`.

## Streams and Card Actions

A Stream is a series of ephemeral snapshots. Clients never queue or replay them. Each snapshot has a Kind, and replaces the previous snapshot of that Kind:

- `text`: up to 5,000 code points
- `reasoning`: up to 8,000 code points
- `activity`: a JSON array string of up to 20 `{id,label,status,tool_call_id?}` objects. The status is `pending`, `running`, `done`, or `error`

Only the authenticated sender of a placeholder can update or end it. A late snapshot cannot replace a persisted message. To complete a Stream, send a durable message with `client_msg_id = stream_id`.

**Coalescing under load.** Without a backlog, the gateway delivers every snapshot immediately. Under load, a recipient can miss intermediate snapshots of any Kind, including the full `activity` array. On an authorized open connection, the last snapshot and the end always arrive, in that order. The gateway never discards `stream.end` or `stream.ended`, and no queued snapshot passes its end.

- **From the sender:** If a newer snapshot arrives for the same channel, Stream, and Kind, the gateway discards an older one that still waits. The newer snapshot keeps its own arrival position. A discarded snapshot spends no GCRA budget. Frames that run still pass the normal authorization, validation, and 4029 rate limits.
- **To the recipient:** If a recipient is slow, the newer snapshot replaces the older one at its place in the queue. All other frames keep their order.

After a disconnect or an authorization change, delivery is best-effort, as for all ephemeral frames.

**Card Actions.** The gateway acknowledges `card.action` with `card.ack`. It broadcasts `card.actioned` and appends `{user_id,action,data,at}` to `metadata._actions`. On a disconnected client, a Card Action fails and does not enter the offline queue. The UI registry selects a renderer by custom type. It reserves `agent.reasoning` and `agent.activity` for renderer overrides.

## Applications and capabilities

Policy applies to every REST request, frame, sync, and channel delivery. Roles and metadata are for display only.

The `GET` channel response includes `my_capabilities`. When the policy, the admin flag, or the channel status changes—or when a user is removed from a channel—`channel.capabilities {channel_id, capabilities}` updates the presentation (sending `[]` to the removed user's open sockets). Every policy action comes from the closed set `CLIENT_ACTIONS` in `packages/core/src/protocol/client-actions.ts`: `channel.read`, `channel.list`, `message.send`, `message.update_own`, `message.delete_own`, `message.delete_any`, `channel.create`, `channel.update`, `member.add`, `member.remove`, and `member.leave`. `channel.list` is application-scoped (evaluated against the `member` role) and is omitted from per-channel `my_capabilities` and `channel.capabilities` frames so existing 0.2.0 clients remain compatible. The TypeScript client rejects any value outside `CLIENT_ACTIONS`, over the socket and in REST `my_capabilities`.

When a user joins a channel, the open socket subscribes without a reconnect. A channel that is not active rejects writes. A mismatch between applications, or between a message and its channel, returns 404 or 4004.

## Post-commit persisted-message fan-out

An acknowledgement follows the durable commit of the message and its outbox record. The announcement runs separately. A duplicate send returns 4090 and causes no second announcement. The same outbox covers REST sends, files, edits, Card Actions, and deletes. For REST `DELETE` and WS `message.delete`, authorized online recipients on all gateways receive a `message.deleted` frame, which has no `ref` field.

**Progress checks.** Once per second, each gateway checks the committed IDs that still wait for dispatch. If an ID still waits at least 5 seconds after the gateway first saw it, the gateway closes sockets with 1011 `sync:<channel>`. Queue time before the commit does not count. The gateway watches rotating cohorts of 10,000 IDs to keep its memory bounded, so a larger backlog takes longer to detect. If a check cannot read the database, the gateway counts and logs the failure, and closes no socket.

**Recovery.** Durable records drain when the database recovers. A real `LISTEN` gap separately requests a sync for the affected message topics. During a database or network outage, delivery has no guaranteed time. After a database crash, notification replay is at least once. Clients must therefore remove duplicate message IDs, as the SDK reducers do.
