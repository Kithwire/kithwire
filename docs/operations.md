# Self-hosting & Operations

This guide tells you how to deploy Kithwire in production and keep it healthy. It covers topology, settings, TLS, backups, upgrades, secret rotation, and alerts. In the commands below, `dc` is shorthand for `docker compose -f deploy/docker-compose.yml` ([`deploy/docker-compose.yml`](../deploy/docker-compose.yml)).

> **Do not deploy the root `docker-compose.yml`:** That file is for local development. It uses published default credentials (`kithwire`/`kithwire`, `rustfsadmin`/`rustfsadmin`) and listens only on loopback. Always deploy from `deploy/docker-compose.yml`.

## Supported topology

**One gateway process, one Postgres 16+ database, and one S3-compatible bucket.** A single Node.js process serves everything on one port: WebSocket (`/ws`), Client REST (`/channels/*`, `/session`), the Admin API (`/admin/v1`), and the Console (`/console`).

We measured this topology with a gateway on 2 vCPUs and 2 GB, and Postgres 16 on 4 vCPUs ([benchmarks](performance/2026-10-baseline.md)). One gateway sustained:

- **1,000 msg/s**, with an ack p99 of 58–65 ms and a delivery p99 of 76–77 ms
- **50,000 busy sockets** at 200 msg/s
- **~98,000 idle sockets**

**Postgres connections.** By default, one gateway opens **17** connections: `6` for writes, `4` for reads, `4` for `LISTEN` lanes, `1` for the outbox dispatcher, and `2` for Console sign-in. The `LISTEN` lanes and the dispatcher need direct or session-pooled connections. Do not put a transaction pooler in front of `DATABASE_URL`, such as PgBouncer in transaction mode.

**Graceful restarts.** On `SIGTERM`, the gateway sends `connection.closing`, waits 2 s, closes the sockets with `1001`, and completes the active REST requests. The SDKs reconnect with backoff and recover the messages that they missed. Live Streams are ephemeral, so a restart drops them.

<details>
<summary>What changes if you run two gateways (for example, during a rolling restart)</summary>

Stored changes reach every gateway through Postgres `LISTEN`/`NOTIFY`. These are messages, edits, deletes, membership, policy, and session revocations. Gateways do not share the state that each process keeps in memory:

| Process-local feature | Effect with >1 gateway |
|---|---|
| Presence & `offline_user_ids` | Each gateway knows only its own sockets, so a webhook can list a user as offline who is online elsewhere |
| Typing & Agent Streams | Only sockets on the sender's gateway receive them. The final persisted Message still reaches all gateways |
| Rate, connection & Console login limits | Each gateway counts separately |

</details>

## Settings

This table shows the settings that a deployment needs. For all settings, see [`packages/gateway/README.md#configuration`](../packages/gateway/README.md#configuration). For a template, copy [`deploy/.env.example`](../deploy/.env.example).

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Connection for the gateway's own Postgres role (`kithwire_gateway`), which does not own the schema |
| `SESSION_SIGNING_KEYS` | JSON `{"active":"k1","keys":{"k1":"…"}}`. These keys sign and verify User sessions, and seal webhook secrets |
| `CONSOLE_AUTH_SECRET` | Signs the Console sessions of Operators. Necessary unless `CONSOLE_ENABLED=false` |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | Scoped S3 or RustFS credentials. Necessary in production |
| `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT` | Internal address the gateway connects to, and public origin signed into presigned URLs |
| `CORS_ORIGINS` | Origins of your browser apps. If this is unset in production, the gateway rejects all cross-origin requests |

**Secret strength rule:** This rule applies to `SESSION_SIGNING_KEYS`, `CONSOLE_AUTH_SECRET`, and `METRICS_BEARER_TOKEN`. Each secret must have ≥32 bytes and ≥8 different characters, and must not match a secret in this repository. Use `openssl rand -hex 32` to generate one. If a secret breaks the rule, the gateway does not start.

### Database roles & S3 least privilege

- **Schema owner:** Run `kithwire db:migrate` and `kithwire db:gateway-role` as the owner role (`kithwire` / `POSTGRES_PASSWORD`).
- **Gateway role:** Run the gateway as `kithwire_gateway`. This role has only `SELECT`, `INSERT`, `UPDATE`, and `DELETE` on the Kithwire tables. It cannot change the schema or the extensions.
- **S3 public address:** `S3_PUBLIC_ENDPOINT` must be the public HTTPS origin that clients use for uploads and downloads. If it is different, every upload fails with `403`.
- **Bucket CORS:** Allow `PUT` with `Content-Type` on `uploads/*` from the origins in `CORS_ORIGINS`. If browsers fetch attachments directly, also allow `GET` on `apps/*`.

<details>
<summary>Minimal IAM / S3 policy for the gateway credential</summary>

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
      "Resource": ["arn:aws:s3:::<bucket>/uploads/*", "arn:aws:s3:::<bucket>/apps/*"]
    },
    {
      "Effect": "Allow",
      "Action": ["s3:ListBucket", "s3:GetBucketLocation"],
      "Resource": ["arn:aws:s3:::<bucket>"]
    }
  ]
}
```

Without `s3:ListBucket`, a `HEAD` request for a missing object returns `403`. The gateway needs the correct answer, which is `404`.

</details>

## Network exposure, TLS, and proxies

`deploy/docker-compose.yml` publishes only two ports, both on loopback: the gateway (`:3100`) and the RustFS S3 API (`:9000`). Put a reverse proxy on the same host, end the TLS connections there, and serve only HTTPS and WSS.

- **WebSocket proxy:** Forward the `Upgrade` headers on `/ws`. Set the idle timeout to more than 15 s. We recommend 60 s.
- **Access logs:** Redact `Authorization` and `Sec-WebSocket-Protocol`, because the second header carries `kithwire-token.<JWT>`. Keep `WS_ALLOW_QUERY_TOKEN` off.
- **Console:** Set `CONSOLE_PUBLIC_URL` to the public origin. List your proxy IPs or CIDRs in `CONSOLE_TRUSTED_PROXIES` so sign-in rate limits track the real client address.
- **Metrics:** Keep `/metrics` off the public proxy, or set `METRICS_BEARER_TOKEN`.

## First start

```bash
(umask 077; set -C; cat deploy/.env.example > deploy/.env)   # fill in all empty values
dc up -d --build
dc exec gateway kithwire operator:reset-password you@example.com
dc exec gateway kithwire app:create demo "Demo"
dc exec gateway kithwire apikey:create demo backend --grants users.write,sessions.issue,sessions.revoke,channels.write
```

`dc up` runs the migrations, creates the `kithwire_gateway` role, prepares the bucket and its S3 user, and starts the gateway. The reset command shows the set-password link once in your terminal. The token is in the URL fragment (`#token=…`), and the gateway never logs it. For the other commands in the image, see [Admin Console — Commands in the gateway image](console.md#commands-in-the-gateway-image).

## Health checks

| Endpoint | Behavior | Use |
|---|---|---|
| `GET /health` | Returns `200` while the HTTP server operates | Container liveness (`HEALTHCHECK`) |
| `GET /ready` | Returns `200` when the write pool, read pool (≤2 s), and all `LISTEN` lanes are healthy; otherwise returns `503` naming the failed subsystems | Load balancer or Kubernetes `readinessProbe` |

Keep the container `HEALTHCHECK` on `/health`. If a short Postgres outage restarts the gateway, every socket drops and Postgres is still down. `/ready` recovers automatically when Postgres returns.

## Backups and restore

A valid backup has **three parts from the same moment**:

- the Postgres dump
- a snapshot of the S3 or RustFS bucket
- the `deploy/.env` file, with the keys that were active then

Store them **outside the repository checkout**, with `0700`/`0600` permissions.

Always dump **Postgres before you copy the bucket**. Each attachment row in the dump then has its file in the bucket snapshot.

```bash
# Cold backup (stops gateway & RustFS briefly)
umask 077
BACKUP="$HOME/kithwire-backups/$(date -u +%Y%m%dT%H%M%SZ)"
install -d -m 700 "$HOME/kithwire-backups" "$BACKUP"
dc stop gateway
dc exec -T postgres pg_dump -U kithwire -Fc kithwire > "$BACKUP/kithwire.dump"
dc stop rustfs
docker run --rm --volumes-from "$(dc ps -aq rustfs)":ro postgres:16 \
  tar -C /data -cz . > "$BACKUP/rustfs-data.tgz"
install -m 600 deploy/.env "$BACKUP/deploy.env"
dc up -d
```

For a backup without downtime, run `pg_dump` while the gateway operates. Then mirror the bucket (for example, with `rclone sync`), or use the versioning of a managed S3 service.

<details>
<summary>Restore and check procedure</summary>

```bash
umask 077
install -m 600 "$BACKUP/deploy.env" deploy/.env
dc up -d --wait postgres
dc exec -T postgres pg_restore -U kithwire -d kithwire --no-acl --exit-on-error < "$BACKUP/kithwire.dump"
dc create rustfs
docker run --rm -i --volumes-from "$(dc ps -aq rustfs)" postgres:16 \
  sh -c 'find /data -mindepth 1 -delete && tar -C /data -xzf -' < "$BACKUP/rustfs-data.tgz"
dc up -d
```

After the restore, check the Postgres rows and the S3 files together. Request a presigned URL from `/admin/v1/applications/:app/channels/:channel/attachments/:id/url`, download the file, and compare its byte count with `attachments.file_size`.

An older dump also restores the sessions and API keys that you revoked after it. If you revoked them for a security reason, roll the API keys and rotate the signing keys.

</details>

## Upgrades

1. Read [`CHANGELOG.md`](../CHANGELOG.md).
2. Make a backup. Migrations go forward only, so the backup is your only way back.
3. Build or pull the new image.
4. Run `dc run --rm migrate`. Without Compose, run `kithwire db:migrate && kithwire db:gateway-role` as the schema owner.
5. Start the new gateway with `dc up -d gateway`.

## Secret and credential rotation

### Rotating `SESSION_SIGNING_KEYS` (zero-downtime)

1. **Add** the new key, but do not change `active`: `{"active":"k1","keys":{"k1":"…","k2":"…"}}`. Restart the gateway.
2. **Activate** `k2`: `{"active":"k2","keys":{"k1":"…","k2":"…"}}`. Restart the gateway. It then reseals webhook secrets and Firebase private keys under `k2` every 30 s.
3. **Wait** until all sessions under `k1` expire (≤30 days).
4. **Confirm** that no webhook secret or Firebase private key needs `k1`: run `dc exec gateway kithwire webhooks:secrets`. To reseal the secrets immediately, add `--reseal` (see [Webhook secrets](webhooks.md#webhook-secrets)).
5. **Retire** `k1`: remove it and restart the gateway. Keep the retired key with the backups from its period.

### Rolling other credentials

- **API keys (zero-downtime):** Create a second key with the same grants, and deploy it to your backend. When `last_used_at` shows traffic on the new key, revoke the first one.
- **Leaked API key:** **Roll** it immediately with `--roll` or in the Console. The old secret stops at once.
- **`S3_SECRET_KEY` / `GATEWAY_DB_PASSWORD`:** Update `deploy/.env` and run `dc up -d gateway`. Before the gateway starts, `rustfs-init` updates the S3 user and `migrate` updates the database role.
- **`CONSOLE_AUTH_SECRET` / `METRICS_BEARER_TOKEN`:** Update `deploy/.env` and restart the gateway. A new Console secret signs all Operators out.
- **`POSTGRES_PASSWORD` (owner):** Change the password in Postgres with `\password kithwire`, then update `deploy/.env`. The gateway does not need a restart.

## Alerting and observability

Scrape `GET /metrics` for metrics in the Prometheus text format. Collect the logs from stdout: they are structured JSON, and `requestId` and `connId` connect related lines. The gateway never logs secrets or tokens.

| Signal | Meaning | Alert when |
|---|---|---|
| `GET /ready` returns `503` | A pool or a `LISTEN` lane is unhealthy | It continues after a database restart |
| `kithwire_listener_reconnects_total` / `kithwire_listener_lanes_lost_total` | A `LISTEN` lane dropped | The count increases without a database restart |
| `kithwire_outbox_progress_failures_total` / `kithwire_post_commit_notify_failures_total` | Outbox dispatch failed | The count continues to increase |
| `kithwire_ws_admissions_refused_total{reason}` | The gateway refused a connection: `setup_limit`, `setup_rate`, `user_limit`, or `stopping` | `setup_*` refusals continue without a restart |
| `kithwire_db_query_seconds` | Latency of database queries | High percentiles approach seconds |
| `kithwire_pushes_total{outcome="dead"}` / `kithwire_push_deliveries_pending` | The gateway gave up on a push, or pushes wait (see [Push notifications](push-notifications.md)) | Either value continues to increase |
| `kithwire_rate_limit_rejections_total` | Clients reached a rate limit | The count increases suddenly |
| `nodejs_eventloop_lag_seconds` / `process_resident_memory_bytes` | Load on the process | Event-loop lag is >100 ms, or RSS is near the container limit |
| `ERROR` log lines | An unexpected defect in the gateway | Any line appears |
