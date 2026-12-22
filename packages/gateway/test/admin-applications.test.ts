import { describe, expect, it } from "vitest";
import { adminPath } from "./helpers/admin-auth";
import { useConsoleFixture } from "./helpers/admin-console";

const fixture = useConsoleFixture();
const { call } = fixture;

const APPLICATION_KEYS = [
  "created_at",
  "id",
  "name",
  "session_max_ttl_seconds",
  "session_ttl_seconds",
  "updated_at",
];

describe("creating Applications", () => {
  it("lets the Deployment owner create one with the default settings", async () => {
    await fixture.pool.query("DELETE FROM applications WHERE id = 'gamma-1'");
    const owner = await fixture.operator([], true);
    const created = await call(owner, "POST", "/admin/v1/applications", {
      id: "gamma-1",
      name: "Gamma",
    });
    expect(created.status).toBe(201);
    expect(Object.keys(created.body).sort()).toEqual(APPLICATION_KEYS);
    expect(created.body).toMatchObject({
      id: "gamma-1",
      name: "Gamma",
      session_ttl_seconds: 604800,
      session_max_ttl_seconds: 2592000,
    });
    // Usable at once: the owner reads it on the Application-level API.
    const read = await call(owner, "GET", adminPath("gamma-1"));
    expect(read).toEqual({ status: 200, body: created.body });
    const { rows } = await fixture.pool.query(
      "SELECT policy FROM applications WHERE id = 'gamma-1'",
    );
    expect(rows).toEqual([{ policy: { preset: "server_managed" } }]);
  });

  it("refuses a taken id with 409 and an id outside the pattern with 400", async () => {
    const owner = await fixture.operator([], true);
    expect(
      (
        await call(owner, "POST", "/admin/v1/applications", {
          id: "alpha",
          name: "Again",
        })
      ).status,
    ).toBe(409);
    for (const id of ["Upper", "-dash", "a".repeat(65), "has space", ""])
      expect(
        (await call(owner, "POST", "/admin/v1/applications", { id, name: "X" }))
          .status,
        id,
      ).toBe(400);
    expect(
      (
        await call(owner, "POST", "/admin/v1/applications", {
          id: "no-name",
          name: "",
        })
      ).status,
    ).toBe(400);
  });

  it("is owner-only: a manager Operator and any API key are refused and audited", async () => {
    const manager = await fixture.operator([
      { application_id: "alpha", role: "manager", content_read: true },
    ]);
    const key = await fixture.key("alpha");
    for (const caller of [manager, key])
      expect(
        (
          await call(caller, "POST", "/admin/v1/applications", {
            id: "refused",
            name: "Refused",
          })
        ).status,
      ).toBe(403);
    const { rows } = await fixture.pool.query(
      "SELECT actor_id, action, decision FROM audit_events WHERE actor_id = ANY($1) ORDER BY id",
      [[manager.id, key.id]],
    );
    expect(rows).toEqual([
      {
        actor_id: manager.id,
        action: "applications.create",
        decision: "deny",
      },
      // A key is refused every deployment endpoint before its action.
      { actor_id: key.id, action: "applications.create", decision: "deny" },
    ]);
    const { rowCount } = await fixture.pool.query(
      "SELECT 1 FROM applications WHERE id = 'refused'",
    );
    expect(rowCount).toBe(0);
  });
});

describe("Application settings", () => {
  it("are read with application.read and changed with application.write", async () => {
    const viewer = await fixture.operator([
      { application_id: "alpha", role: "viewer" },
    ]);
    const manager = await fixture.operator([
      { application_id: "alpha", role: "manager" },
    ]);
    const read = await call(viewer, "GET", adminPath("alpha"));
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ id: "alpha", name: "App alpha" });
    expect(
      (await call(viewer, "PATCH", adminPath("alpha"), { name: "Nope" }))
        .status,
    ).toBe(403);

    const changed = await call(manager, "PATCH", adminPath("alpha"), {
      name: "Alpha Prime",
      session_ttl_seconds: 3600,
      session_max_ttl_seconds: 86400,
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({
      id: "alpha",
      name: "Alpha Prime",
      session_ttl_seconds: 3600,
      session_max_ttl_seconds: 86400,
    });
    expect(Date.parse(changed.body.updated_at)).toBeGreaterThanOrEqual(
      Date.parse(read.body.updated_at),
    );
    // A partial change keeps the rest.
    const renamed = await call(manager, "PATCH", adminPath("alpha"), {
      name: "Alpha Second",
    });
    expect(renamed.body).toMatchObject({
      name: "Alpha Second",
      session_ttl_seconds: 3600,
      session_max_ttl_seconds: 86400,
    });
    // The policy is not part of the settings and is left alone.
    expect(
      (await call(manager, "GET", adminPath("alpha", "/policy"))).body,
    ).toEqual({ preset: "server_managed" });
  });

  it("refuses API keys without the grant, and Operators of other Applications", async () => {
    const reader = await fixture.key("alpha", ["application.read"]);
    const writer = await fixture.key("alpha", ["application.write"]);
    const betaManager = await fixture.operator([
      { application_id: "beta", role: "manager" },
    ]);
    expect((await call(reader, "GET", adminPath("alpha"))).status).toBe(200);
    expect(
      (await call(reader, "PATCH", adminPath("alpha"), { name: "X" })).status,
    ).toBe(403);
    expect((await call(writer, "GET", adminPath("alpha"))).status).toBe(403);
    expect(
      (await call(writer, "PATCH", adminPath("alpha"), { name: "Written" }))
        .status,
    ).toBe(200);
    // Another Application's key and Operator.
    expect((await call(reader, "GET", adminPath("beta"))).status).toBe(403);
    expect((await call(betaManager, "GET", adminPath("alpha"))).status).toBe(
      403,
    );
    expect(
      (await call(betaManager, "PATCH", adminPath("alpha"), { name: "Taken" }))
        .status,
    ).toBe(403);
  });

  it("validates lifetimes against the stored ones, unknown settings and empty changes", async () => {
    const owner = await fixture.operator([], true);
    const path = adminPath("beta");
    const refused = [
      { session_ttl_seconds: 0 },
      { session_max_ttl_seconds: 2592001 },
      // The stored maximum is 2592000: a longer default is not allowed.
      { session_ttl_seconds: 2592001 },
      // Below the stored default (604800).
      { session_max_ttl_seconds: 3600 },
      { session_ttl_seconds: 7200, session_max_ttl_seconds: 3600 },
      // Offline push is a webhook event now, not a setting.
      { push_url: "https://push.example.com/kithwire" },
      { name: "" },
      {},
      { policy: { preset: "collaborative" } },
    ];
    for (const change of refused)
      expect(
        (await call(owner, "PATCH", path, change)).status,
        JSON.stringify(change),
      ).toBe(400);
    const lowered = await call(owner, "PATCH", path, {
      session_ttl_seconds: 60,
      session_max_ttl_seconds: 60,
    });
    expect(lowered.status).toBe(200);
    expect(lowered.body).toMatchObject({
      session_ttl_seconds: 60,
      session_max_ttl_seconds: 60,
    });
  });

  it("audits every change and refusal, and no read", async () => {
    const manager = await fixture.operator([
      { application_id: "alpha", role: "manager" },
    ]);
    await call(manager, "GET", adminPath("alpha"));
    await call(manager, "PATCH", adminPath("alpha"), { name: "Audited" });
    await call(manager, "PATCH", adminPath("alpha"), {
      session_ttl_seconds: 0,
    });
    const { rows } = await fixture.pool.query(
      "SELECT application_id, action, decision, target->>'method' AS method FROM audit_events WHERE actor_id = $1 ORDER BY id",
      [manager.id],
    );
    expect(rows).toEqual([
      {
        application_id: "alpha",
        action: "application.write",
        decision: "allow",
        method: "PATCH",
      },
      {
        application_id: "alpha",
        action: "application.write",
        decision: "deny",
        method: "PATCH",
      },
    ]);
  });
});
