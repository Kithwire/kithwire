# Gateway Performance Baseline

This report gives the measured limits of one Kithwire gateway: capacity, latency, memory use, and recovery from faults.

## Test Environment

- **Gateway container:** One Node.js 24 process, pinned to **2 vCPUs / 2 GB RAM** (`--cpus=2 --memory=2g`). It holds each socket as a connection record. Messages travel on 256 sharded `LISTEN`/`NOTIFY` topics (`msg_s00`–`msg_sff`) across 4 listener lanes.
- **Database:** PostgreSQL 16, pinned to 4 separate cores on the same host.
- **Load generator:** `@kithwire/load` (`examples/load/`) on its own cores. Authorization snapshots were on.
- **SLO targets:** Ack p99 < 250 ms, delivery p99 < 500 ms, connect p99 < 1,000 ms, and non-4029 error rate < 0.1%. No message can be lost or duplicated.

## Capacity of One Gateway

| Metric | Measured Result | Notes |
| --- | --- | --- |
| **Message throughput knee** (`S8`, 2,000 users) | **1,000 msg/s** | Ack p99 **58–65 ms**, delivery p99 **76–77 ms**. At 1,100 msg/s, the JS event loop saturates |
| **Busy concurrent sockets** (`S2`, 200 msg/s) | **50,000 sockets** | Met all SLOs in repeated runs. 60,000 is the boundary |
| **Idle socket headroom** | **~98,000 comfortable** / **~115,000 limit** | 98,257 sockets peaked at 1,769 MiB (279 MiB headroom). 115,631 sockets survived a mass disconnect without an OOM kill |
| **Heap per idle socket** (10,000 sockets) | **5.89 KB** (pairs) / **5.66 KB** (rooms) | ~4.0 KB in Node `net`/`ws` and the socket wrapper, ~2.0 KB in gateway registries |
| **Container memory per idle socket** | **12.2–12.9 KB** | Includes ~4.9 KB of kernel slab and page tables per socket |
| **Connection setup cost** (`S1`, 125/s) | **1.60 ms** main-thread / **2.05–2.07 ms** process CPU | `WS_MAX_SETUPS_PER_SECOND` limits the rate (`200/s` default, about 32% of one core) |
| **CPU per message** (at 800 msg/s) | **1.02–1.03 ms** | ~2.7 SQL statements per message. Postgres used 0.41–0.46 cores |
| **Graceful shutdown drain** (10,000 sockets) | **5.1–5.2 s** | All 10,000 sockets received `connection.closing` and a 1001 close. Exit code 0 |
| **4-hour soak** (`S9`, half-knee, snapshots on) | **Pass** | Met every latency SLO, with 0 lost and 0 duplicated messages |

## Throughput Ramp (`S8`, 2,000 Users)

| Rate (msg/s) | Ack p99 (ms) | Delivery p99 (ms) | Gateway CPU (cores) | CPU / msg | GC % | Postgres CPU | Result |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 100 | 7–8 | 10–12 | 0.18–0.19 | 1.80–1.90 ms | 0.6% | 0.09–0.10 | Pass |
| 200 | 7–8 | 10–12 | 0.28 | 1.40 ms | 1.0% | 0.15 | Pass |
| 400 | 9 | 16–17 | 0.46 | 1.15 ms | 2.0% | 0.26 | Pass |
| 600 | 15–20 | 31–35 | 0.63–0.65 | 1.05–1.08 ms | 2.8% | 0.37–0.39 | Pass |
| 800 | 23–25 | 43–44 | 0.82 | 1.02–1.03 ms | 3.7% | 0.41–0.46 | Pass |
| 1,000 | **58–65** | **76–77** | 0.96–0.97 | 0.96–0.97 ms | 4.7% | 0.53–0.55 | **Pass (knee)** |
| 1,100 | 516–754 | 573–827 | 1.03 | 0.94 ms | 5.6% | 0.51 | Fail (JS thread saturated) |

## Concurrent Busy Sockets (`S2`, 200 msg/s)

| Sockets | Ack p50 / p95 / p99 (ms) | Delivery p50 / p95 / p99 (ms) | Live Heap After GC | Peak Heap | Gateway CPU | Result |
| --- | --- | --- | --- | --- | --- | --- |
| 30,000 | 2 / 7–9 / **56–78** | 3 / 10–12 / **74–91** | 214–220 MB | 388–393 MB | 0.32–0.41 | Pass |
| 40,000 | 2–3 / 11–15 / **129–141** | 3–4 / 17–22 / **172–180** | 269–273 MB | 468–492 MB | 0.36–0.39 | Pass |
| 50,000 | 2 / 16–23 / **166–223** | 3–4 / 27–48 / **209–315** | 319–323 MB | 562–577 MB | 0.38–0.39 | **Pass** |
| 60,000 | 2 / 24–114 / **184–463** | 4 / 56–143 / **207–606** | 371–374 MB | 645–669 MB | 0.46–0.49 | Boundary (1 of 2 pass) |

Every run delivered 100% of messages (0 lost, 0 duplicated). The main limit on busy sockets is the major garbage collection in Node.js. Its incremental marking takes about 0.9 ms per MB of live heap, which holds the gateway to 50,000 busy sockets.

## Reconnect Storm & Fault Recovery

**Reconnect storm (`S5`, 10,000 sockets dropped at once).** All 10,000 users reconnected and synced within the 120 s budget. The median recovery time was ~28 s and the maximum was ~70 s, because `WS_MAX_SETUPS_PER_SECOND=200` limits the rate. No message was lost, and 1,596 messages arrived through reconnect sync. During the storm, ack p99 was 23 ms and delivery p99 was 36 ms.

**10 s Postgres pause (10,000 sockets).** No socket closed, and `kithwire_listener_slow_probes_total` increased as expected. The gateway delivered all 13,127 committed messages live, with no loss and no duplicates.

**Stopped listener backend, or a 35 s link freeze.** The gateway resynced only the channels that had both a place on the affected lane and a dispatch in the recovery window. That was 4–6 channels after a stop, and 10–11 channels after a 35 s freeze. All other channels and lanes stayed open. No message was lost or duplicated.

## Key Operational Findings

**A `/metrics` scrape has a cost per socket.** Each Prometheus scrape takes the gateway about 3.1 µs per open socket: ~155 ms at 50,000 sockets, and ~310 ms at 100,000 sockets. On a gateway with many connections, scrape at most once every 15 s, and use only one scraper.

**A second gateway adds `NOTIFY` overhead.** Gateways that share Postgres all receive each persisted message. When a gateway drops a `NOTIFY` that belongs to another one, it still spends about 80 µs of CPU. Most of that time goes to the `pg` protocol and to Effect stream ingress. One gateway process stays the supported topology (see [Self-hosting & operations](../operations.md)).

## Reproducing Benchmarks

Use the load harness in [`examples/load/`](../../examples/load/README.md):

```bash
pnpm --filter @kithwire/load load:provision -- --preset pair --users 2000 --out pair.json
pnpm --filter @kithwire/load load:run S8 -- --fixture pair.json --users 2000
pnpm --filter @kithwire/load load:run S2 -- --fixture pair.json --users 10000 --rate 1.2
```
