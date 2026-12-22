import { afterAll, beforeAll, expect } from "vitest";
import { createFixturePool, resetDatabase } from "./database";
import { startTestGateway, type TestGateway } from "./gateway";
import { adminFetch } from "./admin-auth";

export interface IssuedSession {
  token: string;
  session_id: string;
  expires_at: number;
}

// Applications alpha and beta (server_managed) served by two gateways on one
// database, and the Admin API and client calls the identity suites make.
export function useIdentityFixture() {
  const pool = createFixturePool();
  let gateway: TestGateway | undefined;
  let second: TestGateway | undefined;

  beforeAll(async () => {
    await resetDatabase();
    await pool.query(
      `INSERT INTO applications (id,name) VALUES ('alpha','Alpha'),('beta','Beta')
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name,
         policy = '{"preset":"server_managed"}',
         session_ttl_seconds = DEFAULT, session_max_ttl_seconds = DEFAULT`,
    );
    gateway = await startTestGateway();
    second = await startTestGateway();
  }, 15000);
  afterAll(async () => {
    await second?.stop();
    await gateway?.stop();
    await pool.end();
  }, 15000);

  const started = (which: TestGateway | undefined) => {
    if (!which) throw new Error("The identity fixture has not started");
    return which;
  };

  const admin = (
    method: string,
    path: string,
    body?: unknown,
    host = started(gateway).httpUrl,
  ) => adminFetch(host, method, path, body);

  const sessionFailure = (app: string, id: string) =>
    admin(
      "POST",
      `/admin/v1/applications/${app}/users/${id}/session-tokens`,
      {},
    );

  return {
    pool,
    get gateway() {
      return started(gateway);
    },
    get second() {
      return started(second);
    },
    admin,
    sessionFailure,
    async user(app: string, id: string) {
      const response = await admin(
        "PUT",
        `/admin/v1/applications/${app}/users/${id}`,
        { nickname: app + id },
      );
      expect(response.status).toBe(200);
    },
    async session(
      app: string,
      id: string,
      expiry?: number,
    ): Promise<IssuedSession> {
      const res = await admin(
        "POST",
        `/admin/v1/applications/${app}/users/${id}/session-tokens`,
        expiry ? { expires_at: expiry } : {},
      );
      expect(res.status).toBe(200);
      return (await res.json()) as IssuedSession;
    },
    async channel(app: string, ids: string[]) {
      const res = await admin(
        "POST",
        `/admin/v1/applications/${app}/channels`,
        {
          type: "test",
          participants: ids.map((user_id) => ({
            user_id,
            role: "admin",
            metadata: { agent: true },
          })),
        },
      );
      expect(res.status, await res.clone().text()).toBe(201);
      return ((await res.json()) as { id: string }).id;
    },
    client(token: string, method: string, path: string, body?: unknown) {
      return fetch(started(gateway).httpUrl + path, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    },
  };
}
