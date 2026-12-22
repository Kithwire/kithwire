import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { adminHeaders, adminPath, provisionApiKey } from "./helpers/admin-auth";
import { useIdentityFixture } from "./helpers/identity-fixture";
import {
  consoleFetch,
  type OperatorRole,
  signedInOperator,
} from "./helpers/operators";

const fixture = useIdentityFixture();
const { pool } = fixture;

const userPath = (user: string) => adminPath("alpha", `/users/${user}`);

const withKey = async (
  grants: ReadonlyArray<string>,
  user: string,
  body: unknown,
) => {
  const { secret } = await provisionApiKey("alpha", { grants });
  const response = await fetch(fixture.gateway.httpUrl + userPath(user), {
    method: "PUT",
    headers: adminHeaders(secret),
    body: JSON.stringify(body),
  });
  return response.status;
};

const asOperator = async (
  role: OperatorRole["role"],
  user: string,
  body: unknown,
) => {
  const { cookie } = await signedInOperator(fixture.gateway, pool, {
    roles: [{ application_id: "alpha", role }],
  });
  const response = await consoleFetch(
    fixture.gateway,
    cookie,
    "PUT",
    userPath(user),
    body,
  );
  return response.status;
};

const multiplierOf = async (user: string) =>
  (
    await pool.query(
      "SELECT rate_limit_multiplier FROM users WHERE application_id = 'alpha' AND id = $1",
      [user],
    )
  ).rows[0]?.rate_limit_multiplier;

const auditOf = async (user: string) =>
  (
    await pool.query(
      "SELECT action, decision, target - 'path' - 'method' AS change FROM audit_events WHERE target->>'path' = $1 ORDER BY id",
      [userPath(user)],
    )
  ).rows;

const newUser = () => `person-${randomUUID()}`;

describe("setting a User's rate limit multiplier", () => {
  it("needs users.rate_limits besides users.write; a profile edit does not", async () => {
    const user = newUser();
    expect(await withKey(["users.write"], user, { nickname: "Ann" })).toBe(200);
    expect(
      await withKey(["users.write"], user, {
        nickname: "Bea",
        rate_limit_multiplier: 5,
      }),
    ).toBe(403);
    expect(
      await withKey(["users.rate_limits"], user, { rate_limit_multiplier: 5 }),
    ).toBe(403);
    expect(await multiplierOf(user)).toBe(1);
    expect(
      await withKey(["users.write", "users.rate_limits"], user, {
        rate_limit_multiplier: 5,
      }),
    ).toBe(200);
    expect(await multiplierOf(user)).toBe(5);
  });

  it("cannot be granted to a key by an actor that does not hold it", async () => {
    const createKey = async (actorGrants: ReadonlyArray<string>) => {
      const { secret } = await provisionApiKey("alpha", {
        grants: actorGrants,
      });
      const response = await fetch(
        fixture.gateway.httpUrl + adminPath("alpha", "/api-keys"),
        {
          method: "POST",
          headers: adminHeaders(secret),
          body: JSON.stringify({
            name: `quota-${randomUUID()}`,
            grants: ["users.write", "users.rate_limits"],
          }),
        },
      );
      return response.status;
    };
    expect(await createKey(["api_keys.manage", "users.write"])).toBe(403);
    expect(
      await createKey(["api_keys.manage", "users.write", "users.rate_limits"]),
    ).toBe(201);
  });

  it("is held by a manager and the Deployment owner, not a moderator or viewer", async () => {
    const user = newUser();
    expect(await asOperator("moderator", user, { nickname: "Cy" })).toBe(200);
    for (const role of ["viewer", "moderator"] as const)
      expect(await asOperator(role, user, { rate_limit_multiplier: 4 })).toBe(
        403,
      );
    expect(
      await asOperator("manager", user, { rate_limit_multiplier: 4 }),
    ).toBe(200);
    const owner = await signedInOperator(fixture.gateway, pool, {
      isOwner: true,
    });
    const response = await consoleFetch(
      fixture.gateway,
      owner.cookie,
      "PUT",
      userPath(user),
      { rate_limit_multiplier: 6 },
    );
    expect(response.status).toBe(200);
    expect(await multiplierOf(user)).toBe(6);
  });

  it("records a quota change with its old and new value, apart from profile edits", async () => {
    const user = newUser();
    const grants = ["users.write", "users.rate_limits"];
    expect(await withKey(grants, user, { rate_limit_multiplier: 3 })).toBe(200);
    expect(await withKey(grants, user, { nickname: "Dee" })).toBe(200);
    expect(
      await withKey(grants, user, {
        nickname: "Eve",
        rate_limit_multiplier: 8,
      }),
    ).toBe(200);
    expect(
      await withKey(["users.write"], user, { rate_limit_multiplier: 9 }),
    ).toBe(403);
    expect(await auditOf(user)).toEqual([
      {
        action: "users.rate_limits",
        decision: "allow",
        change: { rate_limit_multiplier: { from: null, to: 3 } },
      },
      { action: "users.write", decision: "allow", change: {} },
      {
        action: "users.rate_limits",
        decision: "allow",
        change: { rate_limit_multiplier: { from: 3, to: 8 } },
      },
      { action: "users.rate_limits", decision: "deny", change: {} },
    ]);
  });
});
