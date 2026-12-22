import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import type WebSocket from "ws";
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { clockGateway } from "./helpers/clock-gateway";
import { generateTestJWT } from "./helpers/jwt";
import { createChannel } from "./helpers/rest-channels";
import {
  createTestClient,
  sendFrame,
  waitForMessage,
} from "./helpers/ws-client";

let gateway: TestGateway;
let pool: pg.Pool;

beforeAll(async () => {
  await resetDatabase();
  pool = createFixturePool();
  gateway = await startTestGateway({ authorizationSnapshots: "off" });
}, 15000);

afterAll(async () => {
  await gateway?.stop();
  await pool?.end();
}, 15000);

const closeOf = (ws: WebSocket) =>
  new Promise<{ code: number; reason: string }>((resolve) =>
    ws.once("close", (code, reason) =>
      resolve({ code, reason: reason.toString() }),
    ),
  );

const sessionCloses = () =>
  gateway.logs
    .filter((line) => line["message"] === "WebSocket session closed")
    .map((line) => ({
      ...(line["annotations"] as Record<string, unknown>),
      userId: line["userId"],
    }));

describe("4001 close logs of the WebSocket route", () => {
  it("names the upgrade when present credentials are refused, without the token", async () => {
    const token = "not-a-session-token";
    const ws = await createTestClient(gateway.wsUrl, token);
    expect(await closeOf(ws)).toEqual({
      code: 4001,
      reason: "session_revoked",
    });

    expect(sessionCloses()).toContainEqual(
      expect.objectContaining({
        closeCode: 4001,
        closeReason: "session_revoked",
        closeSite: "upgrade",
      }),
    );
    expect(JSON.stringify(gateway.logs)).not.toContain(token);
  });

  it.effect(
    "names the expiry when a session ends while its socket is open",
    () =>
      Effect.gen(function* () {
        const controlled = yield* clockGateway();
        const ws = yield* Effect.promise(async () => {
          const socket = await createTestClient(
            controlled.wsUrl,
            await generateTestJWT(
              "expiring-user",
              "default",
              controlled.now + 2000,
            ),
          );
          await waitForMessage(socket, "connection.established");
          return socket;
        });
        const closed = closeOf(ws);
        yield* TestClock.adjust(2000);
        expect(yield* Effect.promise(() => closed)).toEqual({
          code: 4001,
          reason: "session_expired",
        });
        expect(controlled.logs).toContainEqual(
          expect.objectContaining({
            message: "WebSocket session closed",
            userId: "expiring-user",
            annotations: expect.objectContaining({
              closeCode: 4001,
              closeReason: "session_expired",
              closeSite: "expiry",
            }),
          }),
        );
      }),
    10000,
  );

  it("names the frame when a frame's authorization finds the session inactive", async () => {
    const { id: channelId } = await createChannel(gateway.httpUrl, [
      { user_id: "stale-user", role: "member" },
    ]);
    const ws = await createTestClient(
      gateway.wsUrl,
      await generateTestJWT("stale-user"),
    );
    await waitForMessage(ws, "connection.established");
    // The persisted-read kill switch reports this at the next frame; snapshot
    // mode recovers lost notifications through the sweep (authorization-snapshots.test.ts).
    await pool.query(
      "ALTER TABLE sessions DISABLE TRIGGER session_auth_notify",
    );
    try {
      await pool.query(
        "UPDATE sessions SET revoked_at = NOW() WHERE user_id = 'stale-user'",
      );
    } finally {
      await pool.query(
        "ALTER TABLE sessions ENABLE TRIGGER session_auth_notify",
      );
    }

    sendFrame(ws, {
      type: "message.send",
      ref: "after-revocation",
      channel_id: channelId,
      client_msg_id: randomUUID(),
      msg_type: "text",
      content: "hello",
    });
    expect(await waitForMessage(ws, "error")).toMatchObject({
      ref: "after-revocation",
      code: 4001,
    });

    expect(sessionCloses()).toContainEqual(
      expect.objectContaining({
        closeCode: 4001,
        closeReason: "session_revoked",
        closeSite: "frame",
        userId: "stale-user",
      }),
    );
  });
});
