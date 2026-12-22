# @kithwire/load

This package measures the load capacity and performance of the Kithwire gateway. It only generates traffic: it uses the public WebSocket and REST protocol and imports no gateway runtime code. The one exception is `--direct-sql`, which imports pure helpers to sign sessions: `issueSessionToken` and `SigningKeys` from `auth/keys`, and `decodeSecretJson`. The service-API path authenticates with an API key.

**Message accounting.** Each message has `metadata.load_run`, `metadata.load_ts` (the send time), and a UUID `client_msg_id`. All worker threads use the clock of one host, so any receiver can time a delivery and match it to its send. The parent process compares every send with every delivery. For each message and recipient, it reports sent, acked, delivered, recovered by sync, duplicated, and lost. It does not count the `message.new` echo to the sender, because the ack is the sender's copy.

**Stream accounting.** Each Stream snapshot has a sequence number in its text tag. The harness tracks each combination of recipient, channel, sender, Stream id, and kind. Only the newest accepted snapshot is owed to the recipient. The other outcomes are:

- `coalesced`: An intermediate snapshot did not arrive. If the gateway refuses the newest snapshot, the missing earlier ones also count here. The gateway can discard them before the refusal, and the sender owns the retry.
- `lost`: The owed final snapshot did not arrive, although the recipient stayed connected from the send until judgment. It counts once.
- `undeliverable`: The owed final snapshot did not arrive, and the recipient was offline at the send or disconnected before judgment. A later reconnect does not change this result.
- `reordered`: An older sequence arrived after a newer one.
- Duplicate: The same sequence arrived again.

A refused send creates no delivery expectation. Streams are ephemeral, but the final Message of a Stream is persisted. That Message stays owed through message accounting and sync. Stream latency includes every snapshot that arrives.

**Settlement.** Workers forward sends, refusals, and deliveries to the ledger of the parent in the order of receipt. After its last update, a sender reports that its Stream is complete, even if the Stream stopped early. It then sends the final Message.

The parent keeps the snapshots and recipient state of a Stream until its completion passes the settlement watermark. Active Streams survive each watermark, and the parent judges them at the end of the drain. Memory thus depends on the active and recent Streams and their updates, not on the duration of the run.

Every worker publishes the time of each flush, also for an empty batch. Settlement waits for the slowest worker and judges connectivity up to that shared time, so the order of batches between workers has no effect. The connectivity history keeps the state before the oldest active or recent Stream send, and drops older changes. The final flush of the workers comes before the last judgment. A delivery after settlement counts as `late`, for Streams and messages.

## 1. Provision

```bash
pnpm app:create loadtest LoadTest                       # once per database
# An API key of the application with the five grants provisioning needs
# (written with DATABASE_URL; --roll gives an existing "load" key a new secret):
export KITHWIRE_API_KEY=$(pnpm --silent apikey:create loadtest load --roll \
  --grants users.write,sessions.issue,channels.write,members.write,policy.write | tail -n 1)
export KITHWIRE_GATEWAY_URL=http://localhost:3100

pnpm load:provision --users 200 --channel-shape pair --channels 100
pnpm load:provision --users 400 --channel-shape pair+agent --channels 200 --agents 200
pnpm load:provision --users 500 --channel-shape room:500 --channels 1
pnpm load:provision --users 100000 --channel-shape pair --channels 50000 --direct-sql
```

A room shape with many channels puts each user in many large rooms. For example, `--users 2000 --channel-shape room:2000 --channels 100` makes 100 rooms of 2,000 members, which is 200,000 memberships. Run S1 with `--users 100` on that fixture to measure the cost of such a connection. The presence and capability deliveries of each connection then authorize against all rooms at once.

| Flag | Meaning |
|---|---|
| `--channel-shape` | `pair` (2 humans), `pair+agent` (2 humans and an Agent with `metadata.agent = true`), or `room:M` (M humans). |
| `--users`, `--channels` | Number of humans and channels. The harness assigns members round-robin, so users share channels when channels × size is more than users. |
| `--agents` | Number of Agents for `pair+agent`. The default is one per channel, because the Stream limit applies per user. |
| `--app` (`loadtest`), `--prefix` (`load`) | Target Application, which must own `KITHWIRE_API_KEY`, and the user id prefix (`<prefix>-u<n>`, `<prefix>-a<n>`). |
| `--direct-sql` | Inserts users, sessions, channels, and participants in one transaction through `DATABASE_URL`, and signs tokens offline with `SESSION_SIGNING_KEYS`. Use it for runs that are too large for the service API. The Application must already exist. |
| `--out` | Path of the fixture (default `examples/load/fixture.json`). The file is git-ignored and has mode 0600, because it holds session tokens. |

The gateway refuses members above `CHANNEL_MAX_MEMBERS` (default 100). For a larger `room:M` on the service-API path, start the gateway with `CHANNEL_MAX_MEMBERS` set to M or more. `--direct-sql` bypasses this limit. Its larger rooms keep their members, but the gateway accepts no new ones.

The service-API path is the realistic one: it uses the Admin API with an API key and writes audit events. It creates each channel with up to 10 participants and then adds the others one by one. Both paths set the policy of the Application to `collaborative`; the service-API path does this with `PUT /policy`.

The harness has its own minimal Admin API calls (`src/provision/service-client.ts`), so it controls exactly what it measures. For a product backend, use [`@kithwire/server`](../../packages/server/README.md), as `examples/scripts` does.

## 2. Run

```bash
pnpm load:run S2 --duration 60 --rate 6
pnpm load:run S3 --fixture /abs/room.json --rate 20 --senders 2
pnpm load:run S8 --start-rate 4 --step-rate 4 --step-duration 60 --pg-url $DATABASE_URL
```

Each run prints its SLO verdicts and writes `results/<scenario>-<time>.json` and `.md`. To write to another directory, use `--out <dir>`. The exit code gives the result:

- 0: All SLOs pass.
- 1: An SLO fails.
- 2: The plan exceeds the limits of the gateway.

| Scenario | What runs | Judged on |
|---|---|---|
| `S1` `connect-storm` | Every user connects within `--spread` s and stays connected for `--duration`. | Connect p99 and error rate. |
| `S2` `steady` | Every human sends `--rate` messages/min, round-robin across its channels. Agents send at `--agent-rate`. | Ack, delivery, connect, loss, duplicates, and error rate. |
| `S3` `big-room` | The members of the first room in the fixture connect. `--senders` of them send at `--rate`. | Same as S2 (fan-out = members − 1). |
| `S4` `agent-streams` | `--streams` Agents send `--stream-updates` text snapshots at `--stream-rate`/s (default 8). The snapshots grow through `--snapshot-bytes` (default 2048–4900). Each Stream ends in its final Message (`client_msg_id = stream_id`), and `--stream-gap` ms separate the Streams. | Same as S2. The latest Stream snapshots must also arrive in order (`stream` row). |
| `S5` `reconnect-storm` | S2 runs. After `--drop-after` s (default half of the duration), all sockets close at once. Each user then recovers in the sequence below this table. | Connect, loss, duplicates, and error rate. The report shows ack and delivery during the storm but does not judge them. |
| `S6` `read-path` | S2 plus `--readers` users. They alternate history pages (`--pages` pages of 50) and searches at `--read-rate`/s. | Same as S2. The report adds the latency of `rest.history` and `rest.search`. |
| `S7` `noisy-neighbor` | S2 for all users except one. That user floods its first channel at `--noisy-factor` × the per-user limit. | Same as S2, on normal traffic only. The report shows the noisy user separately. |
| `S8` `capacity-ramp` | S2 in steps: from `--start-rate`, plus `--step-rate` every `--step-duration` s, up to `--max-steps`. The ramp stops when an SLO fails or the limits cap it. | Each step. The run fails only if the first step fails. |
| `S9` `soak` | S2 and S4 for `--duration`. | Same as S2, plus drift ≤ 10 % for RSS, heap, fds, LISTENs, and Postgres connections (needs ≥ 8 scrapes). |

In S5, each user recovers in this sequence:

1. It reconnects within `--reconnect-spread` s. It retries with the backoff of the native SDKs until `--recovery-timeout` (120 s). This backoff uses full jitter, and its ceiling doubles from 1 s to 30 s.
2. It replays its unacked sends with the same `client_msg_id`. A 4090 counts as the ack.
3. It syncs with `sync.request` from its last seen id, and then with REST `after` pages.
4. If a 1011 close named a channel (`sync:<channel>`), it also fetches the latest 100 messages of that channel.

In every scenario, a user recovers in the same way when the gateway closes its socket. The report measures `reconnect` from the start of the connection to its confirmation. `recovery` goes from the drop to the completed sync, and `sync` goes from the request to its last page.

Flags for the setup:

- `--fixture` selects the fixture, and `--gateway` overrides its URL.
- `--users N` uses only the first N users.
- `--workers` sets the number of workers. The default is one per 500 users, at most cores − 1.

Flags for timing and size:

- `--spread`, `--duration`, `--content-bytes`, `--ack-timeout`, and `--connect-timeout`.
- `--drain` ends the drain when no owed delivery arrives for this time, or after 5 minutes.

Flags for measurement:

- `--metrics-interval` sets the time between scrapes (default 5 s).
- `--pg-url` adds `pg_stat_activity`, the Postgres settings, and `pg_stat_statements` if that extension is installed.
- `--containers gw,pg` samples CPU and memory of those containers from `docker stats`. The ramp table reads Postgres CPU from the container whose name ends in `pg`.
- `--gateway-commit` stores the commit in the report.

The default SLOs are:

| Measure | Limit |
|---|---|
| Ack p99 | < 250 ms |
| Delivery p99 | < 500 ms |
| Connect p99 | < 1 s |
| Lost messages and lost final Stream snapshots | 0 |
| Stream reorders | 0 |
| Duplicates | 0 |
| Error rate, without 4029 | < 0.1 % |

To override them, use `--slo ack=300,delivery=800,connect=2000,errorRate=0.01,lost=0,duplicates=0,drift=0.1`. An SLO that applies but has no data fails.

## Rate limits

Each gateway process has these default limits:

- 30 messages/min per user and 60 messages/min per channel.
- 10 Stream frames/s per user.
- 1000 channels in `sync.request` per user per minute.
- 30 REST searches/min per user.
- 5 connections per user.

A frame over 64 KiB (`WS_MAX_PAYLOAD_BYTES`) closes the socket.

Before it sends traffic, the harness calculates the demand on each user and channel. It divides the rate of a sender equally across its channels, and it counts the final Message of every Stream. If the demand is above a safe rate, the harness stops and names the env var to raise.

The gateway uses GCRA buckets, which hold the full limit and refill over one window. A steady rate at the limit passes while jitter stays inside the burst tolerance, `(limit − 1) / limit` of a window. The harness assumes that timer and network jitter is at most 10 % of a window. For every limit above 1, the safe rate is thus the limit itself.

`--stream-rate` defaults to 8, and S4 at 10/s is also within the limit. To increase the load, add users and channels. Do not raise the rate of each user.

To test above the default limits, raise them on the gateway and give the harness the same values. The harness reads the gateway env vars from its own environment, so one env file can configure both. `--limits user=…,channel=…,stream=…,sync=…,search=…,connections=…` overrides those values.

Two scenarios have more checks. S5 checks that the channels of each user fit the sync limit. S6 checks that the searches of each reader, which are every second read, fit the search limit. With `--read-rate` 1, a reader makes 30 searches/min, which is the default limit.

| `--limits` key | Gateway env |
|---|---|
| `user` | `RATE_LIMIT_MESSAGES_PER_USER_PER_MIN` |
| `channel` | `RATE_LIMIT_MESSAGES_PER_CHANNEL_PER_MIN` |
| `stream` | `RATE_LIMIT_STREAM_FRAMES_PER_USER_PER_SEC` |
| `sync` | `RATE_LIMIT_SYNC_CHANNELS_PER_USER_PER_MIN` |
| `search` | `RATE_LIMIT_SEARCHES_PER_USER_PER_MIN` |
| `connections` | `WS_MAX_CONNECTIONS_PER_USER` |

The report counts 4029 errors on normal traffic separately and marks the run INVALID. Such an error has one of two causes:

- The limits of the gateway are lower than `--limits` states.
- Another run in the past minute emptied the buckets of the same users. Wait one minute between runs on one fixture, or provision another fixture with a different `--prefix`.

## Reports

The JSON file holds every number. The Markdown report shows these sections:

- **Environment**: Gateway URL and commit, harness commit, Node version, workers, fixture, and Postgres settings.
- **SLO verdicts**.
- **Latency percentiles**: `connect`, `reconnect`, `recovery`, `ack`, `ack.replay`, `ack.noisy`, `delivery`, `delivery.noisy`, `stream`, `sync`, and `rest.*`. They come from a log-linear histogram and are accurate within 1.6 %.
- **Throughput** for each second of the traffic window.
- **Delivery ledger**, with separate Stream counts for `coalesced`, `undeliverable`, `lost`, and `reordered`.
- **Error counters**, and the peak demand against each limit.

The report also includes the `/metrics` of the gateway over the traffic window:

- `kithwire_ws_connections` and `kithwire_listener_topics`. A healthy gateway has 260 topics (256 shards and 4 global topics), and fewer during a lane outage.
- Process metrics: CPU in cores, RSS, heap, event-loop lag (mean, p99, and max), and open fds.
- `kithwire_ws_frames_total` by type and result.
- `kithwire_db_query_seconds` and `kithwire_notify_broadcast_seconds`: count, mean, and interpolated p50/p99.
- Counters as deltas and rates.

With `--pg-url`, the report adds `pg_stat_activity` by state, lock waits, and the top `pg_stat_statements` by execution time. It gives the statements and milliseconds for each stored message. With `--containers`, it adds the CPU and memory of the containers.

Read the results with these points in mind:

- `kithwire_db_query_seconds` includes the wait for a pool connection. To find that wait, compare its mean with the mean execution time of the statements.
- `kithwire_notify_broadcast_seconds` starts at NOTIFY receipt and ends at the broadcast, inside the gateway. `delivery` is end to end, from the send to `message.new`.
- S8 shows which resource saturates first. For each step, it reports gateway CPU, peak event-loop lag p99, repository-call mean, Postgres CPU, and statements per message.
- The S9 drift check covers RSS, heap, event-loop lag p99, fds, LISTENs, and Postgres connections.

## Against a gateway container with fixed resources

Do not share the database of a load run with tests. Do not let the generator take CPU from the gateway. Run the gateway image with fixed limits next to Postgres 16, if possible with `pg_stat_statements`:

```bash
docker build -t kithwire-gateway -f packages/gateway/Dockerfile .
docker run --rm --name kithwire-load-gateway --cpus 2 --memory 2g -p 3100:3100 \
  -e NODE_ENV=production -e PORT=3100 \
  -e DATABASE_URL=postgres://kithwire:kithwire@<db-host>:5432/kithwire_load \
  -e SESSION_SIGNING_KEYS="$SESSION_SIGNING_KEYS" \
  -e CONSOLE_ENABLED=false \
  -e S3_ENDPOINT=http://<rustfs-host>:9000 -e S3_ACCESS_KEY=rustfsadmin -e S3_SECRET_KEY=rustfsadmin \
  -e RATE_LIMIT_MESSAGES_PER_USER_PER_MIN=30 -e WS_MAX_CONNECTIONS_PER_USER=5 \
  kithwire-gateway sh -ec "node scripts/migrate.js && exec node dist/index.js"
```

Run the generator on another host or on separate CPUs (`taskset -c 4-11 pnpm load:run …`). Pass `--gateway-commit $(git rev-parse --short HEAD)`. Each user holds one socket, so raise the limit for open files on the client host (`ulimit -n`) before a run with thousands of users.

## Layout

- `src/cli/`: Entry points and flags.
- `src/provision/`: Channel shapes, the service API client, and direct SQL.
- `src/driver/`: The code of the worker threads. It holds `VirtualUser` (one socket with its unacked sends, receiver, and sync), the traffic schedules, and the worker protocol.
- `src/run/`: The parent process. It holds `RunSession` (workers, ledger, merged stats, and the limit check) and the plan builders.
- `src/scenarios/`: Scenarios S1–S9.
- `src/accounting/`: The delivery ledger.
- `src/metrics/`: Histogram, counters, throughput, and the Prometheus parser and scraper.
- `src/report/`: JSON and Markdown reports.

`pnpm --filter @kithwire/load test:unit` runs the unit tests, which need no database. They cover the histogram, limit check, ledger, and Prometheus parser. `pnpm --filter @kithwire/load test` also runs the Postgres lock probes if `TEST_DATABASE_URL` is set.

### PostgreSQL stall evidence

For soak runs, enable `log_lock_waits=on`. In a dedicated container, append `postgres -c log_lock_waits=on -c deadlock_timeout=100ms`. Keep the container logs with the result. For fault injection, use a dedicated PostgreSQL cluster, because the NOTIFY lock applies to the whole cluster, across databases.

With `--pg-url`, `postgresTimeline` in the JSON file keeps this data for every sample:

- The timestamp and the number of connections in each state.
- The active backends that wait, in groups by `wait_event_type:wait_event`.
- The tags and modes of ungranted locks, with the blocking PIDs from `pg_locks` and `pg_blocking_pids`.

A short stall between two scrapes can still escape the timeline. To diagnose a soak run, set `--metrics-interval 1`.

The gateway exports two metrics for its notifications. `kithwire_post_commit_notify_seconds` measures from the selection of an active batch to the commit of its notifications, without the poll wait. `kithwire_post_commit_notify_failures_total` counts the failures.

Allow `DB_POOL_MAX + DB_READ_POOL_MAX + LISTENER_CONNECTIONS + 1` connections per gateway, which is 15 at the defaults. Add up to 2 if the Console is enabled. The probe of this harness needs 1 more, for a total of 16 without the Console.

The gateway keeps its read-only connections to the primary separate from its durable writers. A WALSync stall can still stop durable commits through WALWriteLock, but it must not use up the read pool.
