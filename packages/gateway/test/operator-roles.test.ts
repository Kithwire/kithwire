import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminHeaders, adminPath, provisionApiKey } from "./helpers/admin-auth";
import { createFixturePool, resetDatabase } from "./helpers/database";
import {
  startTestGateway,
  TEST_CONSOLE,
  type TestGateway,
} from "./helpers/gateway";
import {
  consoleFetch,
  type OperatorRole,
  setPassword,
  setPasswordLinkToken,
  signedInOperator,
  signIn,
} from "./helpers/operators";

const pool = createFixturePool();
let gateway: TestGateway;

beforeAll(async () => {
  await resetDatabase();
  await pool.query("DELETE FROM applications WHERE id IN ('alpha','beta')");
  await pool.query(
    "INSERT INTO applications (id,name) VALUES ('alpha','Alpha'),('beta','Beta')",
  );
  gateway = await startTestGateway({
    console: { ...TEST_CONSOLE, publicUrl: "https://kithwire.example.com" },
  });
}, 15_000);
afterAll(async () => {
  await gateway.stop();
  await pool.end();
});

const as = (roles: ReadonlyArray<OperatorRole>, isOwner = false) =>
  signedInOperator(gateway, pool, { roles, isOwner });

const call = (cookie: string, method: string, path: string, body?: unknown) =>
  consoleFetch(gateway, cookie, method, path, body);

const POLICY = { preset: "collaborative" };

const auditRows = async (actorId: string) =>
  (
    await pool.query(
      "SELECT actor_type, application_id, action, decision, target->>'path' AS path FROM audit_events WHERE actor_id = $1 ORDER BY id",
      [actorId],
    )
  ).rows;

describe("Operator roles on Application endpoints", () => {
  it("lets each role do what its actions allow on its Applications only", async () => {
    const outcomes = async (cookie: string) => ({
      getPolicy: (await call(cookie, "GET", adminPath("alpha", "/policy")))
        .status,
      putPolicy: (
        await call(cookie, "PUT", adminPath("alpha", "/policy"), POLICY)
      ).status,
      listKeys: (await call(cookie, "GET", adminPath("alpha", "/api-keys")))
        .status,
      upsertUser: (
        await call(cookie, "PUT", adminPath("alpha", "/users/role-check"), {})
      ).status,
      issueSession: (
        await call(
          cookie,
          "POST",
          adminPath("alpha", "/users/role-check/session-tokens"),
          {},
        )
      ).status,
      otherApplication: (
        await call(cookie, "GET", adminPath("beta", "/policy"))
      ).status,
    });
    const viewer = await as([{ application_id: "alpha", role: "viewer" }]);
    expect(await outcomes(viewer.cookie)).toEqual({
      getPolicy: 200,
      putPolicy: 403,
      listKeys: 403,
      upsertUser: 403,
      issueSession: 403,
      otherApplication: 403,
    });
    const moderator = await as([
      { application_id: "alpha", role: "moderator", content_read: true },
    ]);
    expect(await outcomes(moderator.cookie)).toEqual({
      getPolicy: 200,
      putPolicy: 403,
      listKeys: 403,
      upsertUser: 200,
      issueSession: 403,
      otherApplication: 403,
    });
    const manager = await as([{ application_id: "alpha", role: "manager" }]);
    expect(await outcomes(manager.cookie)).toEqual({
      getPolicy: 200,
      putPolicy: 200,
      listKeys: 200,
      upsertUser: 200,
      // No Operator role grants impersonation.
      issueSession: 403,
      otherApplication: 403,
    });
    const owner = await as([], true);
    expect(await outcomes(owner.cookie)).toEqual({
      getPolicy: 200,
      putPolicy: 200,
      listKeys: 200,
      upsertUser: 200,
      issueSession: 200,
      otherApplication: 200,
    });
    // The owner implicitly holds sessions.issue; the Session names it.
    const { rows } = await pool.query(
      "SELECT issued_by FROM sessions WHERE user_id = 'role-check'",
    );
    expect(rows).toEqual([{ issued_by: `operator:${owner.id}` }]);
  });

  it("records the Operator as the actor of API keys it creates and of its audited mutations", async () => {
    const manager = await as([{ application_id: "alpha", role: "manager" }]);
    const created = await call(
      manager.cookie,
      "POST",
      adminPath("alpha", "/api-keys"),
      { name: `by-operator-${manager.id}`, grants: ["channels.read"] },
    );
    expect(created.status).toBe(201);
    expect(((await created.json()) as { created_by: string }).created_by).toBe(
      `operator:${manager.id}`,
    );
    await call(manager.cookie, "PUT", adminPath("beta", "/policy"), POLICY);
    expect(await auditRows(manager.id)).toEqual([
      {
        actor_type: "operator",
        application_id: "alpha",
        action: "api_keys.manage",
        decision: "allow",
        path: adminPath("alpha", "/api-keys"),
      },
      {
        actor_type: "operator",
        // No role on beta: filed in the deployment's log, not beta's.
        application_id: null,
        action: "policy.write",
        decision: "deny",
        path: adminPath("beta", "/policy"),
      },
    ]);
  });
});

describe("deployment endpoints", () => {
  it("shows each Operator the Applications it holds a role on, and the owner all", async () => {
    const viewer = await as([{ application_id: "beta", role: "viewer" }]);
    const owner = await as([], true);
    const ids = async (cookie: string) => {
      const response = await call(cookie, "GET", "/admin/v1/applications");
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        items: Array<Record<string, unknown>>;
        next_cursor: string | null;
      };
      return body.items.map((item) => item["id"]);
    };
    expect(await ids(viewer.cookie)).toEqual(["beta"]);
    expect(await ids(owner.cookie)).toEqual(
      expect.arrayContaining(["alpha", "beta", "default"]),
    );
    const page = await call(
      owner.cookie,
      "GET",
      "/admin/v1/applications?limit=1",
    );
    const first = (await page.json()) as {
      items: Array<Record<string, unknown>>;
      next_cursor: string;
    };
    expect(Object.keys(first.items[0]!).sort()).toEqual([
      "created_at",
      "id",
      "name",
      "session_max_ttl_seconds",
      "session_ttl_seconds",
      "updated_at",
    ]);
    const next = await call(
      owner.cookie,
      "GET",
      `/admin/v1/applications?limit=1&cursor=${first.next_cursor}`,
    );
    expect(
      ((await next.json()) as { items: Array<{ id: string }> }).items[0]!.id,
    ).not.toBe(first.items[0]!["id"]);
  });

  it("refuses owner-only endpoints to other Operators and every deployment endpoint to API keys", async () => {
    const manager = await as([{ application_id: "alpha", role: "manager" }]);
    expect(
      (await call(manager.cookie, "GET", "/admin/v1/operators")).status,
    ).toBe(403);
    expect(
      (
        await call(manager.cookie, "POST", "/admin/v1/operators", {
          email: "nope@example.com",
          name: "Nope",
          roles: [],
        })
      ).status,
    ).toBe(403);
    const key = await provisionApiKey("alpha");
    for (const [method, path] of [
      ["GET", "/admin/v1/me"],
      ["GET", "/admin/v1/applications"],
      ["GET", "/admin/v1/operators"],
      ["POST", `/admin/v1/operators/${manager.id}/reset-link`],
    ] as const) {
      const response = await fetch(gateway.httpUrl + path, {
        method,
        headers: adminHeaders(key.secret),
      });
      expect(response.status, path).toBe(403);
    }
    // Every refusal of an authenticated actor is audited, reads included.
    const denied = expect.objectContaining({
      actor_type: "operator",
      application_id: null,
      action: "operators.manage",
      decision: "deny",
      path: "/admin/v1/operators",
    });
    expect(await auditRows(manager.id)).toEqual([denied, denied]);
    expect(await auditRows(key.id)).toEqual([
      expect.objectContaining({
        actor_type: "api_key",
        action: "console.read",
        decision: "deny",
      }),
      expect.objectContaining({
        actor_type: "api_key",
        action: "console.read",
        decision: "deny",
      }),
      expect.objectContaining({
        actor_type: "api_key",
        action: "operators.manage",
        decision: "deny",
      }),
      expect.objectContaining({
        actor_type: "api_key",
        action: "operators.manage",
        decision: "deny",
      }),
    ]);
  });
});

describe("Operator management by the Deployment owner", () => {
  it("invites an Operator whose link sets a password once, then changes its roles", async () => {
    const owner = await as([], true);
    const created = await call(owner.cookie, "POST", "/admin/v1/operators", {
      email: "New.Operator@Example.com",
      name: "New Operator",
      roles: [{ application_id: "alpha", role: "moderator" }],
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as {
      operator: Record<string, unknown> & { id: string };
      set_password_url: string;
    };
    expect(body.operator).toMatchObject({
      email: "new.operator@example.com",
      name: "New Operator",
      is_owner: false,
      disabled_at: null,
      roles: [
        { application_id: "alpha", role: "moderator", content_read: false },
      ],
    });
    const link = new URL(body.set_password_url);
    expect(link.origin + link.pathname).toBe(
      "https://kithwire.example.com/console/set-password/",
    );
    const token = setPasswordLinkToken(link);
    expect((await setPassword(gateway, token)).status).toBe(200);
    expect((await setPassword(gateway, token)).status).toBe(400);
    expect((await signIn(gateway, "new.operator@example.com")).status).toBe(
      200,
    );

    const duplicate = await call(owner.cookie, "POST", "/admin/v1/operators", {
      email: "new.operator@example.com",
      name: "Again",
      roles: [],
    });
    expect(duplicate.status).toBe(409);
    const unknown = await call(owner.cookie, "POST", "/admin/v1/operators", {
      email: "unknown-app@example.com",
      name: "Unknown",
      roles: [{ application_id: "nowhere", role: "viewer" }],
    });
    expect(unknown.status).toBe(400);
    const twice = await call(owner.cookie, "POST", "/admin/v1/operators", {
      email: "twice@example.com",
      name: "Twice",
      roles: [
        { application_id: "alpha", role: "viewer" },
        { application_id: "alpha", role: "manager" },
      ],
    });
    expect(twice.status).toBe(400);

    const patched = await call(
      owner.cookie,
      "PATCH",
      `/admin/v1/operators/${body.operator.id}`,
      {
        roles: [{ application_id: "beta", role: "viewer", content_read: true }],
      },
    );
    expect(patched.status).toBe(200);
    expect(((await patched.json()) as { roles: unknown }).roles).toEqual([
      { application_id: "beta", role: "viewer", content_read: true },
    ]);

    const listed = await call(owner.cookie, "GET", "/admin/v1/operators");
    const items = ((await listed.json()) as { items: Array<{ id: string }> })
      .items;
    expect(items.map((item) => item.id)).toContain(body.operator.id);
    expect(JSON.stringify(items)).not.toMatch(/password|token/i);

    const reset = await call(
      owner.cookie,
      "POST",
      `/admin/v1/operators/${body.operator.id}/reset-link`,
    );
    expect(reset.status).toBe(200);
    const resetToken = setPasswordLinkToken(
      ((await reset.json()) as { set_password_url: string }).set_password_url,
    );
    expect(
      (await setPassword(gateway, resetToken, "a brand new password")).status,
    ).toBe(200);
    expect(
      (
        await signIn(
          gateway,
          "new.operator@example.com",
          "a brand new password",
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await call(
          owner.cookie,
          "POST",
          "/admin/v1/operators/00000000-0000-4000-8000-000000000000/reset-link",
        )
      ).status,
    ).toBe(404);

    const audited = (await auditRows(owner.id)).map(
      ({ actor_type, action, decision }) => ({ actor_type, action, decision }),
    );
    expect(audited).toEqual([
      { actor_type: "operator", action: "operators.manage", decision: "allow" },
      { actor_type: "operator", action: "operators.manage", decision: "deny" },
      { actor_type: "operator", action: "operators.manage", decision: "deny" },
      { actor_type: "operator", action: "operators.manage", decision: "deny" },
      { actor_type: "operator", action: "operators.manage", decision: "allow" },
      { actor_type: "operator", action: "operators.manage", decision: "allow" },
      { actor_type: "operator", action: "operators.manage", decision: "deny" },
    ]);
    expect(JSON.stringify(gateway.logs)).not.toContain(token);
  });

  it("disabling an Operator ends its access at once and refuses its next sign-in", async () => {
    const owner = await as([], true);
    const manager = await as([{ application_id: "alpha", role: "manager" }]);
    expect((await call(manager.cookie, "GET", "/admin/v1/me")).status).toBe(
      200,
    );
    const disabled = await call(
      owner.cookie,
      "PATCH",
      `/admin/v1/operators/${manager.id}`,
      { disabled: true },
    );
    expect(disabled.status).toBe(200);
    expect(
      ((await disabled.json()) as { disabled_at: string | null }).disabled_at,
    ).not.toBeNull();
    expect((await call(manager.cookie, "GET", "/admin/v1/me")).status).toBe(
      401,
    );
    expect(
      (
        await pool.query(
          "SELECT 1 FROM operator_sessions WHERE operator_id = $1",
          [manager.id],
        )
      ).rowCount,
    ).toBe(0);
    expect((await signIn(gateway, manager.email)).status).toBe(401);

    await call(owner.cookie, "PATCH", `/admin/v1/operators/${manager.id}`, {
      disabled: false,
    });
    const again = await signIn(gateway, manager.email);
    expect(again.status).toBe(200);
  });

  it("disables a session whose Operator row was disabled behind the gateway's back", async () => {
    const viewer = await as([{ application_id: "alpha", role: "viewer" }]);
    await pool.query("UPDATE operators SET disabled_at = NOW() WHERE id = $1", [
      viewer.id,
    ]);
    expect((await call(viewer.cookie, "GET", "/admin/v1/me")).status).toBe(401);
  });

  it("never leaves the deployment without an active owner", async () => {
    await pool.query("UPDATE operators SET is_owner = false");
    const owner = await as([], true);
    const self = await call(
      owner.cookie,
      "PATCH",
      `/admin/v1/operators/${owner.id}`,
      {
        disabled: true,
      },
    );
    expect(self.status).toBe(400);
    expect(await self.json()).toEqual({
      error: "The last active owner cannot be disabled",
    });
    const second = await as([], true);
    const now = await call(
      owner.cookie,
      "PATCH",
      `/admin/v1/operators/${owner.id}`,
      {
        disabled: true,
      },
    );
    expect(now.status).toBe(200);
    const last = await call(
      second.cookie,
      "PATCH",
      `/admin/v1/operators/${second.id}`,
      {
        disabled: true,
      },
    );
    expect(last.status).toBe(400);
    // Roles of an owner change nothing it may do; replacing them is allowed.
    const roles = await call(
      second.cookie,
      "PATCH",
      `/admin/v1/operators/${second.id}`,
      {
        roles: [],
      },
    );
    expect(roles.status).toBe(200);
  });
});
