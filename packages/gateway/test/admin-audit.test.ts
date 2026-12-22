import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { withFailingAuditWrites } from "./helpers/audit-writes";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import {
  adminFetch,
  adminHeaders,
  fullAccessKey,
  randomApiKeySecret,
} from "./helpers/admin-auth";

let gateway: TestGateway;
let pool: pg.Pool;

beforeAll(async () => {
  await resetDatabase();
  pool = createFixturePool();
  gateway = await startTestGateway();
}, 15000);

afterAll(async () => {
  await gateway?.stop();
  await pool?.end();
});

describe("Admin API audit", () => {
  it("answers a committed action with its success when the audit write fails", async () => {
    const path = "/admin/v1/applications/default/users/audit-outage";

    await withFailingAuditWrites(pool, async () => {
      const response = await adminFetch(gateway.httpUrl, "PUT", path, {
        nickname: "Outage",
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ nickname: "Outage" });
    });

    const stored = await pool.query(
      "SELECT nickname FROM users WHERE application_id = 'default' AND id = 'audit-outage'",
    );
    expect(stored.rows).toEqual([{ nickname: "Outage" }]);
    expect(
      gateway.logs.some(
        (record) => record["message"] === "Admin audit write failed",
      ),
    ).toBe(true);
  });

  it("records the request id the request's logs carry", async () => {
    const path = "/admin/v1/applications/default/users/audit-correlated";

    const response = await adminFetch(gateway.httpUrl, "PUT", path, {});
    expect(response.status).toBe(200);

    const audited = await pool.query(
      "SELECT request_id FROM audit_events WHERE target->>'path' = $1",
      [path],
    );
    const requestId = audited.rows[0]?.request_id;
    expect(requestId).toEqual(expect.any(String));
    await expect
      .poll(() =>
        gateway.logs.some(
          (record) =>
            record["requestId"] === requestId &&
            record["message"] === "Sent HTTP response",
        ),
      )
      .toBe(true);
  });

  it("does not persist unauthenticated requests and bounds trusted audit and rejection correlation IDs", async () => {
    const path = "/admin/v1/applications/default/users/audit-bounded";
    const logStart = gateway.logs.length;
    const auditRows = async () =>
      (await pool.query("SELECT count(*)::int AS count FROM audit_events"))
        .rows[0].count;
    const before = await auditRows();
    for (let attempt = 0; attempt < 20; attempt++) {
      expect(
        (
          await fetch(gateway.httpUrl + path, {
            method: "PUT",
            headers: {
              ...adminHeaders(randomApiKeySecret()),
              "X-Request-Id": "x".repeat(2048),
            },
            body: "{}",
          })
        ).status,
      ).toBe(401);
    }
    // A request without credentials is logged every time.
    const unauthenticated = await fetch(gateway.httpUrl + path, {
      method: "PUT",
      headers: { "X-Request-Id": "x".repeat(2048) },
      body: "{}",
    });
    expect(unauthenticated.status).toBe(401);
    expect(await auditRows()).toBe(before);
    const rejected = gateway.logs
      .slice(logStart)
      .filter((entry) =>
        JSON.stringify(entry.message).includes("Admin authentication rejected"),
      )
      .map((entry) => entry.annotations as Record<string, unknown>);
    // Failed keys warn at most once per 30 s per gateway.
    expect(
      rejected.filter((entry) => entry["reason"] === "invalid_credential")
        .length,
    ).toBeLessThanOrEqual(1);
    expect(rejected).toContainEqual(
      expect.objectContaining({
        reason: "missing_credential",
        suppliedRequestId: "x".repeat(128),
      }),
    );
    expect(JSON.stringify(rejected)).not.toContain("x".repeat(129));
    const trusted = {
      ...adminHeaders(await fullAccessKey("default")),
      "X-Request-Id": "y".repeat(2048),
    };
    for (const [body, status] of [
      [{}, 200],
      [{ nickname: "" }, 400],
    ] as const) {
      expect(
        (
          await fetch(gateway.httpUrl + path, {
            method: "PUT",
            headers: trusted,
            body: JSON.stringify(body),
          })
        ).status,
      ).toBe(status);
    }
    const { rows } = await pool.query(
      "SELECT decision,request_id,actor_type FROM audit_events WHERE target->>'path'=$1 ORDER BY id",
      [path],
    );
    expect(rows).toEqual([
      { decision: "allow", request_id: "y".repeat(128), actor_type: "api_key" },
      { decision: "deny", request_id: "y".repeat(128), actor_type: "api_key" },
    ]);
  });
});
