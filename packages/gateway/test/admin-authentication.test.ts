import { describe, expect, it } from "vitest";
import WebSocket from "ws";
import { KEY_GRANTABLE_ACTIONS } from "../src/auth/admin-actions";
import { API_KEY_PREFIX } from "../src/auth/api-key-secret";
import {
  adminHeaders,
  adminPath,
  provisionApiKey,
  randomApiKeySecret,
} from "./helpers/admin-auth";
import { useIdentityFixture } from "./helpers/identity-fixture";

const fixture = useIdentityFixture();
const { pool, admin, user, session, client } = fixture;

const INVALID = { error: "Invalid API key" };

const get = (secret: string, path: string, host = fixture.gateway.httpUrl) =>
  fetch(host + path, { headers: adminHeaders(secret) });

const rejections = (from: number) =>
  fixture.gateway.logs
    .slice(from)
    .filter((entry) =>
      JSON.stringify(entry.message).includes("Admin authentication rejected"),
    );

const auditRows = async (path: string) =>
  (
    await pool.query(
      "SELECT actor_type,actor_id,application_id,action,decision,target FROM audit_events WHERE target->>'path'=$1 ORDER BY id",
      [path],
    )
  ).rows;

describe("Admin API authentication (API keys)", () => {
  it("answers unknown, malformed, revoked and expired keys with one 401 body and no audit row", async () => {
    const path = adminPath("alpha", "/policy");
    const revoked = await provisionApiKey("alpha");
    await pool.query("UPDATE api_keys SET revoked_at = NOW() WHERE id = $1", [
      revoked.id,
    ]);
    const expired = await provisionApiKey("alpha", {
      expiresAt: new Date(Date.now() - 1000),
    });
    const logStart = fixture.gateway.logs.length;
    for (const credential of [
      randomApiKeySecret(),
      "kithwire_sk_short",
      `kithwire_sk_${"!".repeat(43)}`,
      "not-a-key",
      revoked.secret,
      expired.secret,
    ]) {
      const response = await get(credential, path);
      expect(response.status, credential).toBe(401);
      expect(await response.json()).toEqual(INVALID);
    }
    const missing = await fetch(fixture.gateway.httpUrl + path);
    expect(missing.status).toBe(401);
    expect(await missing.json()).toEqual({ error: "Authentication required" });
    expect(await auditRows(path)).toEqual([]);
    // Failed keys warn at most once per 30 s, with a count: the first of
    // this burst at once, the other five folded into the next warning.
    const rejected = rejections(logStart).map(
      (entry) => entry.annotations as Record<string, unknown>,
    );
    expect(rejected).toEqual([
      expect.objectContaining({ reason: "invalid_credential", failures: 1 }),
      expect.objectContaining({ reason: "missing_credential" }),
    ]);
    expect(JSON.stringify(fixture.gateway.logs)).not.toContain(revoked.secret);
  });

  it("refuses identifiers that break their contract before reading a key, without an audit row, logging them sanitized", async () => {
    const key = await provisionApiKey("alpha");
    for (const [path, applicationId] of [
      ["/admin/v1/applications/%61lpha/users/boundary", null],
      [`/admin/v1/applications/${"x".repeat(65)}/users/boundary`, null],
      ["/admin/v1/applications/alpha/users/a%00b", "alpha"],
    ] as const) {
      const logStart = fixture.gateway.logs.length;
      const response = await fetch(fixture.gateway.httpUrl + path, {
        method: "PUT",
        headers: adminHeaders(key.secret),
        body: "{}",
      });
      expect(response.status, path).toBe(400);
      expect(await auditRows(path)).toEqual([]);
      // An identifier that breaks its contract is logged as null, never
      // as the attacker sent it.
      expect(
        rejections(logStart).map((entry) => entry.annotations),
        path,
      ).toEqual([
        expect.objectContaining({ reason: "invalid_path", applicationId }),
      ]);
    }
    // Decoded once, a%2540b names the legacy-shaped user a%40b, which must
    // already exist: an authenticated refusal, so audited.
    const legacy = "/admin/v1/applications/alpha/users/a%2540b";
    const response = await fetch(fixture.gateway.httpUrl + legacy, {
      method: "PUT",
      headers: adminHeaders(key.secret),
      body: "{}",
    });
    expect(response.status).toBe(400);
    expect(await auditRows(legacy)).toEqual([
      expect.objectContaining({ actor_id: key.id, decision: "deny" }),
    ]);
  });

  it("keeps API keys and Kithwire Sessions apart on every surface", async () => {
    await user("alpha", "boundary");
    const s = await session("alpha", "boundary");
    const key = await provisionApiKey("alpha");
    // A Session is not an API key.
    const asSession = await client(
      s.token,
      "PUT",
      adminPath("alpha", "/users/boundary"),
      {},
    );
    expect(asSession.status).toBe(401);
    expect(await asSession.json()).toEqual(INVALID);
    // An API key is not a Session, over REST or the WebSocket.
    expect((await get(key.secret, "/session")).status).toBe(401);
    const closed = await new Promise<number>((resolve) => {
      const socket = new WebSocket(fixture.gateway.wsUrl, [
        "kithwire",
        `kithwire-token.${key.secret}`,
      ]);
      socket.on("close", (code) => resolve(code));
      socket.on("error", () => resolve(-1));
    });
    expect(closed).toBe(4001);
    const withHeader = await new Promise<number>((resolve) => {
      const socket = new WebSocket(fixture.gateway.wsUrl, ["kithwire"], {
        headers: { Authorization: `Bearer ${key.secret}` },
      });
      socket.on("unexpected-response", (_request, response) =>
        resolve(response.statusCode ?? 0),
      );
      socket.on("open", () => resolve(101));
      socket.on("error", () => undefined);
    });
    expect(withHeader).toBe(401);
  });

  it("decodes user identifiers once and validates bodies after authenticating", async () => {
    const encoded = await admin("PUT", adminPath("alpha", "/users/a%40b"), {});
    expect(encoded.status).toBe(200);
    expect(((await encoded.json()) as { id: string }).id).toBe("a@b");
    expect(
      (
        await admin("PUT", adminPath("alpha", "/policy"), {
          preset: "collaborative",
          allow: { member: ["unknown"] },
        })
      ).status,
    ).toBe(400);
  });

  it("refuses a key on another application and a missing grant with 403, auditing the denial with its actor", async () => {
    const key = await provisionApiKey("alpha", {
      grants: ["application.read"],
    });
    const other = adminPath("beta", "/policy");
    const wrongApplication = await get(key.secret, other);
    expect(wrongApplication.status).toBe(403);
    const userPath = adminPath("alpha", "/users/ungranted-action");
    const ungranted = await fetch(fixture.gateway.httpUrl + userPath, {
      method: "PUT",
      headers: adminHeaders(key.secret),
      body: "{}",
    });
    expect(ungranted.status).toBe(403);
    expect(await ungranted.json()).toEqual({
      error: "Action users.write is not granted",
    });
    expect(await auditRows(other)).toEqual([
      expect.objectContaining({
        actor_type: "api_key",
        actor_id: key.id,
        // Filed in the key's own Application, never the one it probed.
        application_id: "alpha",
        action: "application.read",
        decision: "deny",
      }),
    ]);
    expect(await auditRows(userPath)).toEqual([
      {
        actor_type: "api_key",
        actor_id: key.id,
        application_id: "alpha",
        action: "users.write",
        decision: "deny",
        target: { path: userPath, method: "PUT" },
      },
    ]);
    // Granted, and a read: answered and not audited.
    expect((await get(key.secret, adminPath("alpha", "/policy"))).status).toBe(
      200,
    );
    expect(
      (await auditRows(adminPath("alpha", "/policy"))).filter(
        (row) => row.actor_id === key.id,
      ),
    ).toEqual([]);
  });

  it("needs application.read to read the policy and policy.write to replace it", async () => {
    const writer = await provisionApiKey("alpha", { grants: ["policy.write"] });
    const path = adminPath("alpha", "/policy");
    expect((await get(writer.secret, path)).status).toBe(403);
    const replaced = await fetch(fixture.gateway.httpUrl + path, {
      method: "PUT",
      headers: adminHeaders(writer.secret),
      body: JSON.stringify({ preset: "server_managed" }),
    });
    expect(replaced.status).toBe(200);
    const rows = await auditRows(path);
    expect(rows.at(-1)).toMatchObject({
      actor_type: "api_key",
      actor_id: writer.id,
      action: "policy.write",
      decision: "allow",
    });
  });

  it("writes every mutation's audit row with its actor and never the secret", async () => {
    const key = await provisionApiKey("alpha", {
      grants: [...KEY_GRANTABLE_ACTIONS],
    });
    const path = adminPath("alpha", "/users/audited");
    for (const status of [200, 400])
      expect(
        (
          await fetch(fixture.gateway.httpUrl + path, {
            method: "PUT",
            headers: adminHeaders(key.secret),
            body: JSON.stringify(status === 200 ? {} : { nickname: "" }),
          })
        ).status,
      ).toBe(status);
    const rows = await auditRows(path);
    expect(rows.map((row) => [row.actor_id, row.decision])).toEqual([
      [key.id, "allow"],
      [key.id, "deny"],
    ]);
    const stored = await pool.query(
      "SELECT row_to_json(a)::text AS row FROM audit_events a",
    );
    expect(JSON.stringify(stored.rows)).not.toContain(key.secret);
    expect(JSON.stringify(stored.rows)).not.toContain(
      key.secret.slice(API_KEY_PREFIX.length),
    );
  });

  it("records the API key that issued a Session", async () => {
    await user("alpha", "issued");
    const key = await provisionApiKey("alpha", { grants: ["sessions.issue"] });
    const issued = await fetch(
      fixture.gateway.httpUrl +
        adminPath("alpha", "/users/issued/session-tokens"),
      { method: "POST", headers: adminHeaders(key.secret), body: "{}" },
    );
    expect(issued.status).toBe(200);
    const { session_id } = (await issued.json()) as { session_id: string };
    const { rows } = await pool.query(
      "SELECT issued_by FROM sessions WHERE id = $1",
      [session_id],
    );
    expect(rows).toEqual([{ issued_by: `api_key:${key.id}` }]);
  });
});
