import { beforeAll, describe, expect, it } from "vitest";
import { encodeCursor } from "../src/rest/api/admin-pages";
import { adminPath } from "./helpers/admin-auth";
import { type Caller, useConsoleFixture } from "./helpers/admin-console";

// The deployment's audit log (GET /admin/v1/audit-events): rows of no
// Application, for the Deployment owner only; and the ids creation endpoints
// add to their rows.
const fixture = useConsoleFixture();
const { call, ok } = fixture;
const DEPLOYMENT_LOG = "/admin/v1/audit-events";

interface AuditItem {
  id: number;
  application_id: string | null;
  actor_type: string;
  actor_id: string | null;
  action: string;
  target: Record<string, string>;
  decision: string;
}

let owner: Caller;
let manager: Caller;
let created: { operator: string; application: string };

beforeAll(async () => {
  owner = await fixture.operator([], true);
  manager = await fixture.operator([
    { application_id: "alpha", role: "manager", content_read: true },
  ]);
  const operator = await ok(owner, "POST", "/admin/v1/operators", {
    email: "audited@example.test",
    name: "Audited",
    roles: [{ application_id: "alpha", role: "viewer" }],
  });
  await ok(owner, "POST", "/admin/v1/applications", {
    id: "gamma",
    name: "Gamma",
  });
  created = { operator: operator.operator.id, application: "gamma" };
  // Refused: deployment endpoints of the owner, and an Application the
  // manager holds no role on.
  expect((await call(manager, "GET", "/admin/v1/operators")).status).toBe(403);
  expect((await call(manager, "GET", adminPath("beta", "/users"))).status).toBe(
    403,
  );
});

describe("the deployment audit log", () => {
  it("lists the rows of no Application, newest first, to the owner", async () => {
    const page: { items: AuditItem[]; next_cursor: string | null } = await ok(
      owner,
      "GET",
      DEPLOYMENT_LOG,
    );
    expect(page.next_cursor).toBeNull();
    for (const item of page.items) expect(item.application_id).toBeNull();
    expect(
      page.items.map(({ actor_id, action, decision, target }) => ({
        actor_id,
        action,
        decision,
        path: target["path"],
      })),
    ).toEqual([
      {
        actor_id: manager.id,
        action: "users.read",
        decision: "deny",
        path: adminPath("beta", "/users"),
      },
      {
        actor_id: manager.id,
        action: "operators.manage",
        decision: "deny",
        path: "/admin/v1/operators",
      },
      {
        actor_id: owner.id,
        action: "operators.manage",
        decision: "allow",
        path: "/admin/v1/operators",
      },
    ]);
    const ids = page.items.map((item) => item.id);
    expect(ids).toEqual([...ids].sort((a, b) => b - a));
  });

  it("records the created Operator's id, and files a created Application under itself", async () => {
    const { rows } = await fixture.pool.query(
      "SELECT application_id, action, target FROM audit_events WHERE actor_id = $1 ORDER BY id",
      [owner.id],
    );
    expect(rows).toEqual([
      {
        application_id: null,
        action: "operators.manage",
        target: {
          path: "/admin/v1/operators",
          method: "POST",
          operator_id: created.operator,
        },
      },
      {
        application_id: created.application,
        action: "applications.create",
        target: {
          path: "/admin/v1/applications",
          method: "POST",
          application_id: created.application,
        },
      },
    ]);
    const gammaLog = await ok(
      owner,
      "GET",
      adminPath(created.application, "/audit-events"),
    );
    expect(gammaLog.items).toHaveLength(1);
  });

  it("filters and pages as the Application lists do", async () => {
    const byManager = await ok(
      owner,
      "GET",
      `${DEPLOYMENT_LOG}?actor_type=operator&actor_id=${manager.id}&action=operators.manage`,
    );
    expect(
      byManager.items.map((item: AuditItem) => [item.action, item.decision]),
    ).toEqual([["operators.manage", "deny"]]);
    const seen: number[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: AuditItem[]; next_cursor: string | null } = await ok(
        owner,
        "GET",
        `${DEPLOYMENT_LOG}?limit=1${cursor === null ? "" : `&cursor=${cursor}`}`,
      );
      seen.push(...page.items.map((item) => item.id));
      cursor = page.next_cursor;
    } while (cursor !== null);
    const { rows } = await fixture.pool.query(
      "SELECT id FROM audit_events WHERE application_id IS NULL ORDER BY at DESC, id DESC",
    );
    expect(seen).toEqual(rows.map((row) => Number(row.id)));
    const forged = encodeCursor({
      createdUs: Date.now() * 1000,
      id: "9999999999999999",
    });
    expect(
      (await call(owner, "GET", `${DEPLOYMENT_LOG}?cursor=${forged}`)).status,
    ).toBe(400);
    expect(
      (await call(owner, "GET", `${DEPLOYMENT_LOG}?content_reads=true`)).status,
    ).toBe(400);
  });

  it("is the owner's alone: other Operators and API keys are refused", async () => {
    const key = await fixture.key("alpha");
    for (const caller of [manager, key])
      expect((await call(caller, "GET", DEPLOYMENT_LOG)).status).toBe(403);
  });
});

describe("creation endpoints", () => {
  it("add the created resource's id to their audit row", async () => {
    await fixture.user("alpha", "pat");
    const key = await fixture.key("alpha");
    const channel = await ok(key, "POST", adminPath("alpha", "/channels"), {
      type: "support",
      participants: [{ user_id: "pat", role: "member" }],
    });
    const session = await ok(
      key,
      "POST",
      adminPath("alpha", "/users/pat/session-tokens"),
      {},
    );
    const apiKey = await ok(key, "POST", adminPath("alpha", "/api-keys"), {
      name: "created-by-key",
      grants: ["users.read"],
    });
    const { rows } = await fixture.pool.query(
      "SELECT action, target - 'path' - 'method' AS created FROM audit_events WHERE actor_id = $1 AND decision = 'allow' ORDER BY id",
      [key.id],
    );
    expect(rows).toEqual([
      { action: "channels.write", created: { channel_id: channel.id } },
      {
        action: "sessions.issue",
        created: { session_id: session.session_id },
      },
      { action: "api_keys.manage", created: { api_key_id: apiKey.id } },
    ]);
  });
});
