import { randomBytes } from "node:crypto";
import { Redacted } from "effect";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { MEMBERSHIP_TOPIC } from "../src/fanout/notify-topics";
import { resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { startPostgresProxy, type TcpProxy } from "./helpers/tcp-proxy";

// Longer than the readiness bound (2 s) and its cache (1 s) together.
const SETTLE_MS = 10_000;

let gateway: TestGateway | undefined;
let proxy: TcpProxy | undefined;

beforeAll(() => resetDatabase(), 30_000);

afterEach(async () => {
  // A stop would otherwise wait on a link that never answers.
  proxy?.setAccepting(true);
  proxy?.thawOpenConnections();
  await gateway?.stop();
  await proxy?.close();
  gateway = undefined;
  proxy = undefined;
}, 30_000);

const get = async (path: string, headers: Record<string, string> = {}) => {
  const response = await fetch(`${gateway!.httpUrl}${path}`, { headers });
  const text = await response.text();
  return {
    status: response.status,
    type: response.headers.get("content-type") ?? "",
    text,
  };
};
const getJson = async (path: string) => {
  const { status, text } = await get(path);
  return { status, body: JSON.parse(text) as Record<string, unknown> };
};

async function startBehindProxy() {
  proxy = await startPostgresProxy();
  gateway = await startTestGateway({
    databaseUrl: proxy.databaseUrl,
    listenerConnections: 1,
  });
}

describe("GET /ready", () => {
  it("answers 200 while both pools answer and the listener is live", async () => {
    gateway = await startTestGateway();
    expect(await getJson("/ready")).toEqual({
      status: 200,
      body: { status: "ready" },
    });
    expect((await get("/ready?verbose=1")).status).toBe(400);
  });

  it("answers 503 naming the database while Postgres is frozen, and /health stays 200", async () => {
    await startBehindProxy();
    expect((await getJson("/ready")).status).toBe(200);

    // New connections are held too: a pool that opens one after the freeze
    // (the webhook worker keeps the write pool busy) would otherwise answer.
    proxy!.setAccepting(false);
    proxy!.freezeOpenConnections();
    await expect
      .poll(() => getJson("/ready"), { timeout: SETTLE_MS })
      .toMatchObject({
        status: 503,
        body: {
          error: expect.stringMatching(/^Not ready: database_write/),
          failing: expect.arrayContaining(["database_write", "database_read"]),
        },
      });
    expect(await getJson("/health")).toEqual({
      status: 200,
      body: { status: "ok" },
    });

    proxy!.thawOpenConnections();
    proxy!.setAccepting(true);
    await expect
      .poll(() => getJson("/ready"), { timeout: SETTLE_MS })
      .toEqual({ status: 200, body: { status: "ready" } });
  }, 30_000);

  it("answers 503 naming the listener while its session is lost, although both pools answer", async () => {
    await startBehindProxy();
    // Each pool now holds a connection made before the link refuses new ones.
    expect((await getJson("/ready")).status).toBe(200);

    proxy!.setAccepting(false);
    expect(proxy!.closeConnectionsListeningTo(MEMBERSHIP_TOPIC)).toBe(1);
    await expect
      .poll(() => getJson("/ready"), { timeout: SETTLE_MS })
      .toEqual({
        status: 503,
        body: { error: "Not ready: listener", failing: ["listener"] },
      });
    expect((await getJson("/health")).status).toBe(200);

    proxy!.setAccepting(true);
    await expect
      .poll(() => getJson("/ready"), { timeout: SETTLE_MS })
      .toEqual({ status: 200, body: { status: "ready" } });
  }, 30_000);
});

describe("GET /metrics", () => {
  // Made for this run: no accepted token is committed.
  const TOKEN = randomBytes(32).toString("hex");

  it("is open when METRICS_BEARER_TOKEN is unset", async () => {
    gateway = await startTestGateway();
    const metrics = await get("/metrics");
    expect(metrics.status).toBe(200);
    expect(metrics.text).toContain("kithwire_ws_connections");
  });

  it("requires the bearer token when one is set, and health and readiness stay public", async () => {
    gateway = await startTestGateway({
      metricsBearerToken: Redacted.make(TOKEN),
    });
    const refusedHeaders: ReadonlyArray<Record<string, string>> = [
      {},
      { Authorization: "Bearer" },
      { Authorization: `Bearer ${TOKEN}x` },
      { Authorization: `Bearer ${TOKEN.slice(0, -1)}` },
      { Authorization: `Basic ${TOKEN}` },
      { Authorization: TOKEN },
    ];
    for (const headers of refusedHeaders) {
      const refused = await get("/metrics", headers);
      expect(refused.status, JSON.stringify(headers)).toBe(401);
      expect(JSON.parse(refused.text)).toEqual({
        error: "Metrics token required",
      });
      expect(refused.text).not.toContain("kithwire_");
    }
    const allowed = await get("/metrics", { Authorization: `Bearer ${TOKEN}` });
    expect(allowed.status).toBe(200);
    expect(allowed.type).toMatch(/^text\/plain/);
    expect(allowed.text).toContain("kithwire_ws_connections");
    expect((await get("/health")).status).toBe(200);
    expect((await get("/ready")).status).toBe(200);
    expect(JSON.stringify(gateway.logs)).not.toContain(TOKEN);
  });
});
