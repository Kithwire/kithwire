import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fuzzParameters, fuzzTimeout } from "@kithwire/chat-core/testing";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ADMIN_ACTIONS,
  KEY_GRANTABLE_ACTIONS,
} from "../src/auth/admin-actions";
import { adminHeaders, adminPath, provisionApiKey } from "./helpers/admin-auth";
import { DATABASE_URL } from "./helpers/database";
import { useIdentityFixture } from "./helpers/identity-fixture";
import {
  consoleFetch,
  type OperatorRole,
  signedInOperator,
} from "./helpers/operators";

const fixture = useIdentityFixture();
const { pool } = fixture;

interface KeyBody {
  id: string;
  name: string;
  prefix: string;
  grants: string[];
  created_at: string;
  created_by: string | null;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  secret?: string;
}

const keysPath = (app = "alpha", suffix = "") =>
  adminPath(app, `/api-keys${suffix}`);

// A request with `secret` to the first gateway, or to `host`.
const call = async (
  secret: string,
  method: string,
  path: string,
  body?: unknown,
  host = fixture.gateway.httpUrl,
) => {
  const response = await fetch(host + path, {
    method,
    headers: adminHeaders(secret),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: (text ? JSON.parse(text) : undefined) as KeyBody &
      Record<string, unknown>,
  };
};

const manager = () =>
  provisionApiKey("alpha", { grants: ["api_keys.manage", "application.read"] });

const policy = (secret: string, host?: string) =>
  call(secret, "GET", adminPath("alpha", "/policy"), undefined, host);

// Each run is an HTTP round trip and a row, and whether a set of grants is
// accepted follows from each grant alone: a nightly FUZZ_RUNS budget buys
// nothing past a few hundred runs.
const cappedRuns = (parameters: ReturnType<typeof fuzzParameters>) => ({
  ...parameters,
  numRuns: Math.min(parameters.numRuns, 300),
});

describe("API key lifecycle", () => {
  it("creates a key whose secret is shown once and works on every gateway", async () => {
    const { id: creator, secret } = await provisionApiKey("alpha");
    const created = await call(secret, "POST", keysPath(), {
      name: "backend",
      grants: ["application.read", "users.write", "users.write"],
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      name: "backend",
      grants: ["application.read", "users.write"],
      created_by: `api_key:${creator}`,
      expires_at: null,
      last_used_at: null,
      revoked_at: null,
    });
    const key = created.body;
    expect(key.secret).toMatch(/^kithwire_sk_[A-Za-z0-9_-]{43}$/);
    expect(key.prefix).toBe(key.secret!.slice(0, 15));
    for (const host of [fixture.gateway.httpUrl, fixture.second.httpUrl])
      expect((await policy(key.secret!, host)).status).toBe(200);
    await expect
      .poll(
        async () =>
          (
            await pool.query(
              "SELECT last_used_at FROM api_keys WHERE id = $1",
              [key.id],
            )
          ).rows[0].last_used_at,
      )
      .toBeInstanceOf(Date);

    const listed = await call(secret, "GET", keysPath());
    expect(listed.status).toBe(200);
    const items = listed.body["items"] as KeyBody[];
    const shown = items.find((item) => item.id === key.id);
    expect(shown).toMatchObject({ name: "backend", prefix: key.prefix });
    expect(shown).not.toHaveProperty("secret");
    expect(JSON.stringify(listed.body)).not.toContain(key.secret!.slice(15));
    const stored = await pool.query(
      "SELECT encode(secret_hash,'hex') AS hash FROM api_keys WHERE id = $1",
      [key.id],
    );
    expect(stored.rows[0].hash).not.toContain(key.secret);
  });

  it("rolls a key in place: the old secret stops at once on both gateways, id, name and grants stay", async () => {
    const admin = await manager();
    const target = await provisionApiKey("alpha", {
      name: "rolled",
      grants: ["application.read"],
    });
    expect((await policy(target.secret)).status).toBe(200);
    const rolled = await call(
      admin.secret,
      "POST",
      keysPath("alpha", `/${target.id}/roll`),
    );
    expect(rolled.status).toBe(200);
    expect(rolled.body).toMatchObject({
      id: target.id,
      name: "rolled",
      grants: ["application.read"],
    });
    expect(rolled.body.secret).not.toBe(target.secret);
    for (const host of [fixture.gateway.httpUrl, fixture.second.httpUrl]) {
      expect((await policy(target.secret, host)).status).toBe(401);
      expect((await policy(rolled.body.secret!, host)).status).toBe(200);
    }
    const audited = await pool.query(
      "SELECT action,decision FROM audit_events WHERE actor_id = $1 AND target->>'path' LIKE '%/roll'",
      [admin.id],
    );
    expect(audited.rows).toEqual([
      { action: "api_keys.manage", decision: "allow" },
    ]);
  });

  it("revokes a key on one gateway and the other refuses it with the next request", async () => {
    const admin = await manager();
    const target = await provisionApiKey("alpha", {
      grants: ["application.read"],
    });
    expect((await policy(target.secret, fixture.second.httpUrl)).status).toBe(
      200,
    );
    const revoked = await call(
      admin.secret,
      "DELETE",
      keysPath("alpha", `/${target.id}`),
    );
    expect(revoked.status).toBe(204);
    const second = await policy(target.secret, fixture.second.httpUrl);
    expect(second.status).toBe(401);
    expect(second.body).toEqual({ error: "Invalid API key" });
    // Revoked keys stay listed, and cannot be changed again.
    const listed = await call(admin.secret, "GET", keysPath());
    expect(
      (listed.body["items"] as KeyBody[]).find((key) => key.id === target.id)
        ?.revoked_at,
    ).toEqual(expect.any(String));
    for (const [method, suffix, body] of [
      ["DELETE", "", undefined],
      ["POST", "/roll", undefined],
      ["PATCH", "", { name: "again" }],
    ] as const)
      expect(
        (
          await call(
            admin.secret,
            method,
            keysPath("alpha", `/${target.id}${suffix}`),
            body,
          )
        ).status,
      ).toBe(404);
  });

  it("stops accepting a key when it expires", async () => {
    const admin = await manager();
    const created = await call(admin.secret, "POST", keysPath(), {
      name: "short-lived",
      grants: ["application.read"],
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(created.status).toBe(201);
    expect((await policy(created.body.secret!)).status).toBe(200);
    await pool.query(
      "UPDATE api_keys SET expires_at = NOW() - INTERVAL '1 second' WHERE id = $1",
      [created.body.id],
    );
    const expired = await policy(created.body.secret!);
    expect(expired.status).toBe(401);
    expect(expired.body).toEqual({ error: "Invalid API key" });
    expect(
      (
        await call(admin.secret, "POST", keysPath(), {
          name: "already-expired",
          grants: [],
          expires_at: new Date(Date.now() - 1000).toISOString(),
        })
      ).status,
    ).toBe(400);
  });

  it("refuses another application's key and another application's key ids", async () => {
    const beta = await provisionApiKey("beta");
    const alphaKey = await provisionApiKey("alpha");
    expect((await call(beta.secret, "GET", keysPath("alpha"))).status).toBe(
      403,
    );
    expect(
      (await call(beta.secret, "DELETE", keysPath("beta", `/${alphaKey.id}`)))
        .status,
    ).toBe(404);
    expect((await policy(alphaKey.secret)).status).toBe(200);
  });

  it("updates a key's name and grants, keeping names unique among unrevoked keys", async () => {
    const admin = await provisionApiKey("alpha");
    const first = await provisionApiKey("alpha", { name: "first" });
    await provisionApiKey("alpha", { name: "taken" });
    const renamed = await call(
      admin.secret,
      "PATCH",
      keysPath("alpha", `/${first.id}`),
      { name: "renamed" },
    );
    expect(renamed.status).toBe(200);
    expect(renamed.body.name).toBe("renamed");
    const clash = await call(
      admin.secret,
      "PATCH",
      keysPath("alpha", `/${first.id}`),
      { name: "taken" },
    );
    expect(clash.status).toBe(409);
    expect(
      (
        await call(admin.secret, "POST", keysPath(), {
          name: "taken",
          grants: [],
        })
      ).status,
    ).toBe(409);
    const narrowed = await call(
      admin.secret,
      "PATCH",
      keysPath("alpha", `/${first.id}`),
      { grants: ["application.read"] },
    );
    expect(narrowed.body.grants).toEqual(["application.read"]);
    expect(
      (await call(first.secret, "GET", adminPath("alpha", "/policy"))).status,
    ).toBe(200);
    expect(
      (
        await call(
          first.secret,
          "PUT",
          adminPath("alpha", "/users/narrowed"),
          {},
        )
      ).status,
    ).toBe(403);
    // A revoked key frees its name.
    await pool.query(
      "UPDATE api_keys SET revoked_at = NOW() WHERE application_id = 'alpha' AND name = 'taken'",
    );
    expect(
      (
        await call(admin.secret, "POST", keysPath(), {
          name: "taken",
          grants: [],
        })
      ).status,
    ).toBe(201);
  });

  it("needs api_keys.manage, and a key cannot grant, change, roll or revoke beyond what it holds", async () => {
    const reader = await provisionApiKey("alpha", {
      grants: ["application.read"],
    });
    expect((await call(reader.secret, "GET", keysPath())).status).toBe(403);
    const admin = await manager();
    const escalation = await call(admin.secret, "POST", keysPath(), {
      name: "stronger",
      grants: ["sessions.issue"],
    });
    expect(escalation.status).toBe(403);
    // The product's main backend key, stronger than the manager.
    const strong = await provisionApiKey("alpha", {
      name: "main-backend",
      grants: ["sessions.issue", "users.write"],
    });
    const attempts = [
      ["POST", "/roll", undefined],
      ["DELETE", "", undefined],
      ["PATCH", "", { name: "taken-over" }],
      // PATCH-then-roll: narrowing the stronger key to the manager's own
      // grants would let the manager roll it next.
      ["PATCH", "", { grants: ["api_keys.manage"] }],
      ["POST", "/roll", undefined],
      ["PATCH", "", { grants: ["sessions.issue", "api_keys.manage"] }],
    ] as const;
    for (const [method, suffix, body] of attempts)
      expect(
        (
          await call(
            admin.secret,
            method,
            keysPath("alpha", `/${strong.id}${suffix}`),
            body,
          )
        ).status,
        `${method} ${suffix} ${JSON.stringify(body)}`,
      ).toBe(403);
    const { rows } = await pool.query(
      "SELECT name, grants, revoked_at FROM api_keys WHERE id = $1",
      [strong.id],
    );
    expect(rows).toEqual([
      {
        name: "main-backend",
        grants: ["sessions.issue", "users.write"],
        revoked_at: null,
      },
    ]);
    expect(
      (await call(strong.secret, "PUT", adminPath("alpha", "/users/still"), {}))
        .status,
    ).toBe(200);
  });

  it(
    "accepts exactly the key-grantable subsets of the catalog at creation",
    async () => {
      const { secret } = await provisionApiKey("alpha");
      let created = 0;
      await fc.assert(
        fc.asyncProperty(
          fc.subarray([...ADMIN_ACTIONS, "unknown.action", ""]),
          async (grants) => {
            const response = await call(secret, "POST", keysPath(), {
              name: `subset-${created++}`,
              grants,
            });
            const grantable = grants.every((grant) =>
              (KEY_GRANTABLE_ACTIONS as readonly string[]).includes(grant),
            );
            expect(response.status, JSON.stringify(grants)).toBe(
              grantable ? 201 : 400,
            );
            if (grantable)
              expect(response.body.grants).toEqual(
                KEY_GRANTABLE_ACTIONS.filter((action) =>
                  grants.includes(action),
                ),
              );
          },
        ),
        cappedRuns(fuzzParameters(25)),
      );
      for (const ownerOnly of ["applications.create", "operators.manage"])
        expect(
          (
            await call(secret, "POST", keysPath(), {
              name: `owner-${ownerOnly}`,
              grants: [ownerOnly],
            })
          ).status,
        ).toBe(400);
    },
    fuzzTimeout(),
  );

  it("pages keys newest first through an opaque cursor", async () => {
    await pool.query("DELETE FROM api_keys WHERE application_id = 'beta'");
    const { secret } = await provisionApiKey("beta", { name: "lister" });
    const names = ["k0", "k1", "k2", "k3", "k4"];
    for (const name of names)
      await provisionApiKey("beta", { name, grants: [] });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await call(
        secret,
        "GET",
        keysPath("beta", `?limit=2${cursor ? `&cursor=${cursor}` : ""}`),
      );
      expect(page.status).toBe(200);
      const items = page.body["items"] as KeyBody[];
      expect(items.length).toBeLessThanOrEqual(2);
      seen.push(...items.map((item) => item.name));
      cursor = page.body["next_cursor"] as string | null;
    } while (cursor !== null);
    expect(seen).toEqual(["k4", "k3", "k2", "k1", "k0", "lister"]);
    expect(
      (await call(secret, "GET", keysPath("beta", "?cursor=bm90LWEtY3Vyc29y")))
        .status,
    ).toBe(400);
  });
});

describe("API keys managed by Operators", () => {
  const operator = (roles: ReadonlyArray<OperatorRole>, isOwner = false) =>
    signedInOperator(fixture.gateway, pool, { roles, isOwner });
  const send = async (
    cookie: string,
    method: string,
    path: string,
    body?: unknown,
  ) => {
    const response = await consoleFetch(
      fixture.gateway,
      cookie,
      method,
      path,
      body,
    );
    const text = await response.text();
    return {
      status: response.status,
      body: (text ? JSON.parse(text) : undefined) as KeyBody,
    };
  };
  let named = 0;
  const create = (cookie: string, grants: ReadonlyArray<string>) =>
    send(cookie, "POST", keysPath(), { name: `op-key-${named++}`, grants });

  it("bounds the grants an Operator puts on a key by its own role", async () => {
    const manager = await operator([
      { application_id: "alpha", role: "manager" },
    ]);
    for (const grants of [["messages.read"], ["sessions.issue"]])
      expect((await create(manager.cookie, grants)).status, grants[0]).toBe(
        403,
      );
    const own = await create(manager.cookie, ["channels.read", "audit.read"]);
    expect(own.status).toBe(201);
    expect(own.body.created_by).toBe(`operator:${manager.id}`);
    expect(
      (
        await send(
          manager.cookie,
          "PATCH",
          keysPath("alpha", `/${own.body.id}`),
          {
            grants: ["channels.read", "messages.read"],
          },
        )
      ).status,
    ).toBe(403);

    const reader = await operator([
      { application_id: "alpha", role: "manager", content_read: true },
    ]);
    expect((await create(reader.cookie, ["messages.read"])).status).toBe(201);
    expect((await create(reader.cookie, ["sessions.issue"])).status).toBe(403);
  });

  it("lets only the owner mint sessions.issue, and a manager cannot change, roll or revoke that key", async () => {
    const owner = await operator([], true);
    const issued = await create(owner.cookie, [
      "sessions.issue",
      "users.write",
    ]);
    expect(issued.status).toBe(201);
    expect(issued.body.created_by).toBe(`operator:${owner.id}`);
    const keyPath = keysPath("alpha", `/${issued.body.id}`);

    const manager = await operator([
      { application_id: "alpha", role: "manager", content_read: true },
    ]);
    for (const [method, suffix, body] of [
      ["PATCH", "", { name: "renamed" }],
      ["PATCH", "", { grants: ["users.write"] }],
      ["POST", "/roll", undefined],
      ["DELETE", "", undefined],
    ] as const)
      expect(
        (await send(manager.cookie, method, keyPath + suffix, body)).status,
        `${method} ${suffix}`,
      ).toBe(403);
    expect(
      (
        await call(
          issued.body.secret!,
          "PUT",
          adminPath("alpha", "/users/owner-key"),
          {},
        )
      ).status,
    ).toBe(200);

    expect((await send(owner.cookie, "POST", `${keyPath}/roll`)).status).toBe(
      200,
    );
    expect((await send(owner.cookie, "DELETE", keyPath)).status).toBe(204);
  });
});

describe("pnpm apikey:create", () => {
  const script = fileURLToPath(
    new URL("../scripts/apikey-create.ts", import.meta.url),
  );
  const run = (...args: string[]) => {
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", script, ...args],
      {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        env: { ...process.env, DATABASE_URL },
        encoding: "utf8",
      },
    );
    // The log line comes first; the secret is the last line, alone.
    const secret = result.stdout.trim().split("\n").at(-1) ?? "";
    return { ...result, secret };
  };
  const named = async (name: string) =>
    (
      await pool.query(
        "SELECT id, grants, revoked_at FROM api_keys WHERE application_id = 'alpha' AND name = $1",
        [name],
      )
    ).rows as Array<{ id: string; grants: string[]; revoked_at: Date | null }>;

  it("creates a key once, and with --roll gives the same key a new secret and grants", async () => {
    const created = run("alpha", "cli", "--grants", "application.read");
    expect(created.status, created.stderr).toBe(0);
    expect(created.secret).toMatch(/^kithwire_sk_[A-Za-z0-9_-]{43}$/);
    expect((await policy(created.secret)).status).toBe(200);

    const again = run("alpha", "cli", "--grants", "application.read");
    expect(again.status).not.toBe(0);
    expect(again.stdout + again.stderr).toContain("--roll");
    expect(again.stdout).not.toMatch(/kithwire_sk_/);

    const rolled = run(
      "alpha",
      "cli",
      "--grants",
      "application.read,users.read",
      "--roll",
    );
    expect(rolled.status, rolled.stderr).toBe(0);
    expect(rolled.secret).not.toBe(created.secret);
    expect((await policy(created.secret)).status).toBe(401);
    expect((await policy(rolled.secret)).status).toBe(200);
    const [key, ...others] = await named("cli");
    expect(others).toEqual([]);
    expect(key).toMatchObject({
      grants: ["application.read", "users.read"],
      revoked_at: null,
    });
  }, 60_000);

  it("creates the key with --roll when none has the name", async () => {
    const result = run("alpha", "fresh", "--grants", "users.read", "--roll");
    expect(result.status, result.stderr).toBe(0);
    expect(result.secret).toMatch(/^kithwire_sk_/);
    expect(await named("fresh")).toHaveLength(1);
  }, 30_000);
});
