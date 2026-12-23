import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, vi } from "vitest";
import { adminHeaders, provisionApiKey } from "./admin-auth";
import { createFixturePool, resetDatabase } from "./database";
import {
  startTestGateway,
  TEST_CONSOLE_ORIGIN,
  type TestConfigOverrides,
  type TestGateway,
} from "./gateway";
import { generateTestJWT } from "./jwt";
import { type OperatorRole, signedInOperator } from "./operators";

// Who calls: an Operator's Console session cookie or an API key's secret.
export type Caller =
  | { readonly cookie: string; readonly id: string }
  | { readonly secret: string; readonly id: string };

export interface Reply {
  readonly status: number;
  // The decoded JSON body; null when empty.
  readonly body: any;
}

export const APPLICATIONS = ["alpha", "beta"] as const;

// What a caller authenticates with: the Console's cookie from the Console's
// origin, or an API key.
const credentialHeaders = (caller: Caller): Record<string, string> =>
  "cookie" in caller
    ? {
        "Content-Type": "application/json",
        Cookie: caller.cookie,
        Origin: TEST_CONSOLE_ORIGIN,
      }
    : adminHeaders(caller.secret);

// Applications alpha and beta (server_managed, default settings) on one
// gateway, and the Operators, API keys and Admin API calls the Console
// suites make.
export function useConsoleFixture(config: TestConfigOverrides = {}) {
  const pool = createFixturePool();
  let gateway: TestGateway | undefined;

  beforeAll(async () => {
    await resetDatabase();
    await pool.query("DELETE FROM applications WHERE id = ANY($1)", [
      APPLICATIONS,
    ]);
    for (const id of APPLICATIONS)
      await pool.query("INSERT INTO applications (id,name) VALUES ($1,$2)", [
        id,
        `App ${id}`,
      ]);
    gateway = await startTestGateway(config);
  }, 15_000);
  afterAll(async () => {
    await gateway?.stop();
    await pool.end();
  });

  const started = () => {
    if (!gateway) throw new Error("The Console fixture has not started");
    return gateway;
  };

  // `headers` are sent besides the caller's credential.
  const call = async (
    caller: Caller,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Reply> => {
    const response = await fetch(started().httpUrl + path, {
      method,
      headers: { ...credentialHeaders(caller), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return {
      status: response.status,
      body: text === "" ? null : JSON.parse(text),
    };
  };

  // Expects a 2xx answer and returns its body.
  const ok = async (
    caller: Caller,
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) => {
    const reply = await call(caller, method, path, body, headers);
    expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
    return reply.body;
  };

  return {
    pool,
    get gateway() {
      return started();
    },
    call,
    ok,
    // A signed-in Operator with `roles`, or the Deployment owner.
    async operator(
      roles: ReadonlyArray<OperatorRole>,
      isOwner = false,
    ): Promise<Caller> {
      const { id, cookie } = await signedInOperator(started(), pool, {
        roles,
        isOwner,
      });
      return { id, cookie };
    },
    // An API key of `app` with `grants` (every grantable action by default).
    async key(app: string, grants?: ReadonlyArray<string>): Promise<Caller> {
      const { id, secret } = await provisionApiKey(app, { grants });
      return { id, secret };
    },
    async user(app: string, id: string, nickname: string | null = null) {
      await pool.query(
        "INSERT INTO users (application_id,id,nickname) VALUES ($1,$2,$3)",
        [app, id, nickname],
      );
    },
    // A Channel of `app` whose members are `users`, created over SQL.
    async channel(
      app: string,
      users: ReadonlyArray<string>,
      type = "support",
    ): Promise<string> {
      const { rows } = await pool.query(
        "INSERT INTO channels (application_id,type,metadata) VALUES ($1,$2,'{}') RETURNING id",
        [app, type],
      );
      const id: string = rows[0].id;
      for (const user of users)
        await pool.query(
          "INSERT INTO channel_participants (application_id,channel_id,user_id,role) VALUES ($1,$2,$3,'member')",
          [app, id, user],
        );
      return id;
    },
    // A text Message `user` sends over the client API.
    async send(app: string, user: string, channelId: string, content: string) {
      const response = await fetch(
        `${started().httpUrl}/channels/${channelId}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${await generateTestJWT(user, app)}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ content, client_msg_id: randomUUID() }),
        },
      );
      expect(response.status, await response.clone().text()).toBe(201);
      return (await response.json()) as { id: number; created_at: string };
    },
    // Waits for the outbox dispatcher to record the Channel's activity.
    async activityOf(channelId: string, after?: string): Promise<string> {
      return vi.waitFor(
        async () => {
          const { rows } = await pool.query(
            "SELECT last_message_at FROM channel_activity WHERE channel_id = $1",
            [channelId],
          );
          const at: Date | undefined = rows[0]?.last_message_at;
          if (at === undefined) throw new Error("No activity yet");
          if (after !== undefined && at.toISOString() < after)
            throw new Error("Activity not advanced yet");
          return at.toISOString();
        },
        { timeout: 5000, interval: 20 },
      );
    },
  };
}
