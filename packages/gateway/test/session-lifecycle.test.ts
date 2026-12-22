import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { describe, expect, it } from "vitest";
import { issueSessionToken } from "../src/auth/keys";
import type { SessionPrincipal } from "../src/auth/policy";
import { DATABASE_URL } from "./helpers/database";
import { startTestGateway } from "./helpers/gateway";
import { useIdentityFixture } from "./helpers/identity-fixture";
import { TEST_SIGNING_KEYS } from "./helpers/jwt";
import {
  createTestClient,
  sendFrame,
  waitForMessage,
} from "./helpers/ws-client";

const fixture = useIdentityFixture();
const { pool, admin, user, session, sessionFailure, channel, client } = fixture;

const principal: SessionPrincipal = {
  userId: "a",
  applicationId: "alpha",
  sessionId: randomUUID(),
  expiresAt: Date.now() + 10000,
};

describe("session lifecycle", () => {
  it("joins new channels on existing sockets and revokes sessions on both gateways", async () => {
    await user("alpha", "live-a");
    await user("alpha", "live-b");
    const a = await session("alpha", "live-a"),
      b = await session("alpha", "live-b");
    const wa = await createTestClient(fixture.gateway.wsUrl, a.token),
      wb = await createTestClient(fixture.second.wsUrl, b.token);
    try {
      await waitForMessage(wa, "connection.established");
      await waitForMessage(wb, "connection.established");
      const id = await channel("alpha", ["live-a", "live-b"]);
      await waitForMessage(wa, "participant.joined");
      await waitForMessage(wb, "participant.joined");
      const received = waitForMessage(wb, "message.new");
      sendFrame(wa, {
        type: "message.send",
        ref: randomUUID(),
        channel_id: id,
        client_msg_id: randomUUID(),
        msg_type: "text",
        content: "live join",
      });
      expect((await received).channel_id).toBe(id);
      const changed = waitForMessage(wa, "channel.capabilities");
      expect(
        (
          await admin("PUT", "/admin/v1/applications/alpha/policy", {
            preset: "server_managed",
            deny: { member: ["message.send"] },
          })
        ).status,
      ).toBe(200);
      let notification = await changed;
      while ((notification.capabilities as string[]).includes("message.send"))
        notification = await waitForMessage(wa, "channel.capabilities");
      expect(notification.capabilities).not.toContain("message.send");
      const closed = new Promise<{ code: number; reason: string }>((resolve) =>
        wa.once("close", (code, reason) =>
          resolve({ code, reason: reason.toString() }),
        ),
      );
      expect(
        (
          await admin(
            "DELETE",
            `/admin/v1/applications/alpha/sessions/${a.session_id}`,
          )
        ).status,
      ).toBe(204);
      expect(await closed).toEqual({ code: 4001, reason: "session_revoked" });
      expect((await client(a.token, "GET", "/session")).status).toBe(401);
      const closedB = new Promise<number>((resolve) =>
        wb.once("close", resolve),
      );
      await admin("PATCH", "/admin/v1/applications/alpha/users/live-b", {
        status: "disabled",
      });
      expect(await closedB).toBe(4001);
      expect((await sessionFailure("alpha", "live-b")).status).toBe(403);
    } finally {
      wa.close();
      wb.close();
    }
  }, 10000);

  it("caps session expiry and serializes issuance with disabling the user", async () => {
    await user("alpha", "issue-race");
    const previous = await session("alpha", "issue-race");
    expect(
      (
        await admin(
          "POST",
          "/admin/v1/applications/alpha/users/issue-race/session-tokens",
          { expires_at: Date.now() + 31 * 86400000 },
        )
      ).status,
    ).toBe(400);
    const transaction = await pool.connect();
    let pending: Promise<Response> | undefined;
    try {
      await transaction.query("BEGIN");
      await transaction.query(
        "SELECT id FROM users WHERE application_id='alpha' AND id='issue-race' FOR UPDATE",
      );
      pending = sessionFailure("alpha", "issue-race");
      const deadline = Date.now() + 5000;
      while (true) {
        const waiting = await pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE query LIKE 'SELECT status FROM users%FOR UPDATE%' AND wait_event_type='Lock'",
        );
        if (waiting.rowCount) break;
        if (Date.now() > deadline)
          throw new Error("Issuance never waited on the user lock");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await transaction.query(
        "UPDATE users SET status='disabled' WHERE application_id='alpha' AND id='issue-race'",
      );
      await transaction.query(
        "UPDATE sessions SET revoked_at=NOW() WHERE application_id='alpha' AND user_id='issue-race'",
      );
      await transaction.query("COMMIT");
      expect((await pending).status).toBe(403);
      await admin("PATCH", "/admin/v1/applications/alpha/users/issue-race", {
        status: "active",
      });
      expect((await client(previous.token, "GET", "/session")).status).toBe(
        401,
      );
      const rows = await pool.query(
        "SELECT COUNT(*)::int AS count FROM sessions WHERE application_id='alpha' AND user_id='issue-race' AND revoked_at IS NULL",
      );
      expect(rows.rows[0].count).toBe(0);
    } finally {
      await transaction.query("ROLLBACK");
      transaction.release();
      await pending;
    }
  }, 10000);

  // Live socket expiry and its close log use TestClock in ws-session-close-logs.
  it("rejects fabricated or wrong-algorithm sessions", async () => {
    await user("alpha", "expiry");
    const s = await session("alpha", "expiry");
    const fabricated = issueSessionToken(
      { ...principal, userId: "expiry" },
      TEST_SIGNING_KEYS,
      Math.floor(Date.now() / 1000),
    );
    expect((await client(fabricated, "GET", "/session")).status).toBe(401);
    const wrong = jwt.sign(
      { sub: "expiry", app: "alpha", sid: s.session_id },
      TEST_SIGNING_KEYS.keys.test,
      {
        algorithm: "HS384",
        keyid: "test",
        issuer: "kithwire",
        audience: "kithwire-client",
      },
    );
    expect((await client(wrong, "GET", "/session")).status).toBe(401);
    const presentInvalid = await createTestClient(fixture.gateway.wsUrl, wrong);
    const denied = new Promise<number>((resolve) =>
      presentInvalid.once("close", resolve),
    );
    expect(await denied).toBe(4001);
  }, 10000);
});

describe("revocation recovery after missed notifications", () => {
  it("sweeps immediately when the actual PostgreSQL listener reconnects", async () => {
    await user("alpha", "reconnect-revoked");
    const issued = await session("alpha", "reconnect-revoked");
    const name = `kithwire-auth-reconnect-${randomUUID()}`;
    const url = new URL(DATABASE_URL);
    url.searchParams.set("application_name", name);
    // One listener connection, so the backend LISTENing to kithwire_auth is
    // the one terminated below.
    const recovered = await startTestGateway(
      { databaseUrl: url.toString(), listenerConnections: 1 },
      {
        listenerProbe: {
          intervalMs: 60000,
          timeoutMs: 1000,
          hardTimeoutMs: 20_000,
        },
      },
    );
    let notificationsDisabled = false;
    try {
      // The initial checkpoint can finish after the last LISTEN; both identify the pinned backend.
      const listeners = await pool.query<{ pid: number }>(
        "SELECT pid FROM pg_stat_activity WHERE application_name=$1 AND (query LIKE 'LISTEN %' OR query LIKE '%pg_snapshot_xmin%')",
        [name],
      );
      expect(listeners.rows).toHaveLength(1);
      const ws = await createTestClient(recovered.wsUrl, issued.token);
      await waitForMessage(ws, "connection.established");
      const closed = new Promise<{ code: number; reason: string }>((resolve) =>
        ws.once("close", (code, reason) =>
          resolve({ code, reason: reason.toString() }),
        ),
      );
      await pool.query(
        "ALTER TABLE sessions DISABLE TRIGGER session_auth_notify",
      );
      notificationsDisabled = true;
      await pool.query("UPDATE sessions SET revoked_at=NOW() WHERE id=$1", [
        issued.session_id,
      ]);
      await pool.query(
        "ALTER TABLE sessions ENABLE TRIGGER session_auth_notify",
      );
      notificationsDisabled = false;
      await pool.query("SELECT pg_terminate_backend($1)", [
        listeners.rows[0]!.pid,
      ]);
      expect(await closed).toEqual({ code: 4001, reason: "session_revoked" });
      expect(
        recovered.logs.some((log) =>
          JSON.stringify(log).includes("Postgres listener reconnected"),
        ),
      ).toBe(true);
    } finally {
      if (notificationsDisabled)
        await pool.query(
          "ALTER TABLE sessions ENABLE TRIGGER session_auth_notify",
        );
      await recovered.stop();
    }
  }, 15000);

  // The 60-second sweep without a notification is
  // test/session-revocation.test.ts's, under TestClock.
});
