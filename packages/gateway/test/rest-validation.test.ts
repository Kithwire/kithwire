import { fixtureBody } from "./helpers/fixture-body";
import { HttpApi } from "effect/http-api";
import type pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { RestApi } from "../src/rest/api/api";
import {
  adminFetch,
  adminHeaders,
  fullAccessKey,
  provisionApiKey,
} from "./helpers/admin-auth";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { serviceAccount } from "./helpers/fake-firebase";
import {
  startTestGateway,
  TEST_CONSOLE_ORIGIN,
  type TestGateway,
} from "./helpers/gateway";
import { provisionUsers, generateTestJWT } from "./helpers/jwt";
import { signedInOperator } from "./helpers/operators";
import { createChannel } from "./helpers/rest-channels";

const REQUESTER = "one";
const OTHER_MEMBER = "two";
// The User the Admin API routes name; "four" joins their Channel.
const ADMIN_USER = "three";
const ADMIN = "/admin/v1/applications/:app";

interface Case {
  route: string;
  // Built when the case runs: some payloads name rows the setup creates.
  payload?: () => Record<string, unknown>;
  query?: string;
}

let gateway: TestGateway;
let pool: pg.Pool;
let channelId: string;
let messageId: number;
let token: string;
// Who calls the Admin API: the default Application's full-access API key, and
// the Deployment owner's Console session for deployment routes.
let keySecret: string;
let ownerCookie: string;
// What the Admin API routes name, apart from the client routes' rows.
let admin: {
  channelId: string;
  messageId: number;
  attachmentId: number;
  sessionId: string;
  keyId: string;
  operatorId: string;
  webhookId: string;
  deliveryId: number;
  policy: Record<string, unknown>;
};

const cases: Array<Case> = [
  { route: "GET /health" },
  { route: "GET /ready" },
  { route: "GET /metrics" },
  {
    route: "POST /channels",
    payload: () => ({
      type: "chat",
      participants: [{ user_id: REQUESTER, role: "member" }],
    }),
  },
  { route: "GET /channels/:channelId" },
  { route: "PATCH /channels/:channelId", payload: () => ({ metadata: {} }) },
  { route: "GET /channels", query: "?limit=10" },
  { route: "GET /channels/unread" },
  {
    route: "POST /channels/:channelId/participants",
    payload: () => ({ user_id: "three", role: "member" }),
  },
  { route: "DELETE /channels/:channelId/participants/:userId" },
  { route: "GET /channels/:channelId/messages", query: "?limit=10&after=0" },
  {
    route: "POST /channels/:channelId/messages",
    payload: () => ({
      type: "text",
      client_msg_id: crypto.randomUUID(),
      content: "hello",
    }),
  },
  {
    route: "PATCH /channels/:channelId/messages/:messageId",
    payload: () => ({ content: "edit" }),
  },
  { route: "DELETE /channels/:channelId/messages/:messageId" },
  {
    route: "POST /channels/:channelId/uploads",
    payload: () => ({
      file_name: "a.pdf",
      mime_type: "application/pdf",
      file_size: 10,
    }),
  },
  { route: "GET /channels/:channelId/messages/search", query: "?q=hello" },
  {
    route: "POST /push/devices",
    payload: () => ({ token: "device-token", platform: "android" }),
  },
  {
    route: "POST /push/devices/unregister",
    payload: () => ({ token: "device-token" }),
  },
  { route: "GET /channels/:channelId/read" },
  {
    route: "POST /channels/:channelId/read",
    payload: () => ({ last_read_msg_id: messageId }),
  },
  // The Admin API, in an order in which each accepted request succeeds.
  { route: `GET ${ADMIN}/push` },
  {
    route: `PUT ${ADMIN}/push`,
    payload: () => ({ service_account: serviceAccount().json }),
  },
  // Nobody has a device, so nothing leaves for Firebase.
  {
    route: `POST ${ADMIN}/push/test`,
    payload: () => ({ user_id: ADMIN_USER }),
  },
  { route: `DELETE ${ADMIN}/push` },
  { route: `GET ${ADMIN}` },
  { route: `PATCH ${ADMIN}`, payload: () => ({ name: "Default" }) },
  { route: `GET ${ADMIN}/policy` },
  { route: `PUT ${ADMIN}/policy`, payload: () => admin.policy },
  {
    route: `PUT ${ADMIN}/users/:userId`,
    payload: () => ({ nickname: "Three" }),
  },
  {
    route: `PATCH ${ADMIN}/users/:userId`,
    payload: () => ({ status: "active" }),
  },
  { route: `POST ${ADMIN}/users/:userId/session-tokens`, payload: () => ({}) },
  {
    route: `POST ${ADMIN}/users/:userId/session-tokens/revoke`,
    payload: () => ({}),
  },
  { route: `DELETE ${ADMIN}/sessions/:sessionId` },
  {
    route: `POST ${ADMIN}/channels`,
    payload: () => ({
      type: "chat",
      participants: [{ user_id: ADMIN_USER, role: "member" }],
    }),
  },
  {
    route: `PATCH ${ADMIN}/channels/:channelId`,
    payload: () => ({ metadata: {} }),
  },
  {
    route: `POST ${ADMIN}/channels/:channelId/participants`,
    payload: () => ({ user_id: "four", role: "member" }),
  },
  { route: `PUT ${ADMIN}/channels/:channelId/admins/:userId` },
  { route: `DELETE ${ADMIN}/channels/:channelId/admins/:userId` },
  { route: `GET ${ADMIN}/users`, query: "?q=th&limit=10" },
  { route: `GET ${ADMIN}/users/:userId` },
  { route: `GET ${ADMIN}/users/:userId/sessions`, query: "?limit=10" },
  { route: `GET ${ADMIN}/channels`, query: "?sort=created&limit=10" },
  { route: `GET ${ADMIN}/channels/:channelId` },
  { route: `GET ${ADMIN}/channels/:channelId/participants` },
  { route: `GET ${ADMIN}/channels/:channelId/messages`, query: "?limit=10" },
  { route: `GET ${ADMIN}/channels/:channelId/attachments/:attachmentId/url` },
  { route: `DELETE ${ADMIN}/channels/:channelId/messages/:messageId` },
  { route: `DELETE ${ADMIN}/channels/:channelId/participants/:userId` },
  { route: `GET ${ADMIN}/audit-events`, query: "?content_reads=true" },
  { route: `GET ${ADMIN}/api-keys`, query: "?limit=10" },
  {
    route: `POST ${ADMIN}/api-keys`,
    payload: () => ({ name: "validation-created", grants: ["users.read"] }),
  },
  {
    route: `PATCH ${ADMIN}/api-keys/:keyId`,
    payload: () => ({ name: "validation-renamed" }),
  },
  { route: `POST ${ADMIN}/api-keys/:keyId/roll` },
  { route: `DELETE ${ADMIN}/api-keys/:keyId` },
  { route: `GET ${ADMIN}/webhooks` },
  {
    route: `POST ${ADMIN}/webhooks`,
    payload: () => ({
      url: "https://hooks.example.test/kithwire",
      events: ["message.new"],
    }),
  },
  { route: `GET ${ADMIN}/webhooks/:webhookId` },
  {
    route: `PATCH ${ADMIN}/webhooks/:webhookId`,
    payload: () => ({ description: "validation" }),
  },
  { route: `POST ${ADMIN}/webhooks/:webhookId/roll-secret` },
  { route: `GET ${ADMIN}/webhooks/:webhookId/deliveries`, query: "?limit=10" },
  {
    route: `POST ${ADMIN}/webhooks/:webhookId/deliveries/:deliveryId/redeliver`,
  },
  { route: `DELETE ${ADMIN}/webhooks/:webhookId` },
  { route: "GET /admin/v1/me" },
  { route: "GET /admin/v1/applications", query: "?limit=10" },
  {
    route: "POST /admin/v1/applications",
    payload: () => ({ id: "validation", name: "Validation" }),
  },
  { route: "GET /admin/v1/operators", query: "?limit=10" },
  {
    route: "POST /admin/v1/operators",
    payload: () => ({
      email: "validation-created@example.test",
      name: "Created",
      roles: [],
    }),
  },
  {
    route: "PATCH /admin/v1/operators/:operatorId",
    payload: () => ({ roles: [{ application_id: "default", role: "viewer" }] }),
  },
  { route: "POST /admin/v1/operators/:operatorId/reset-link" },
  { route: "GET /admin/v1/audit-events", query: "?limit=10" },
];

beforeAll(async () => {
  await resetDatabase();
  await provisionUsers([ADMIN_USER, "four"]);
  pool = createFixturePool();
  gateway = await startTestGateway();
  token = await generateTestJWT(REQUESTER);
  channelId = (
    await createChannel(gateway.httpUrl, [
      { user_id: REQUESTER, role: "member" },
      { user_id: OTHER_MEMBER, role: "member" },
    ])
  ).id;
  const created = await send("POST", `/channels/${channelId}/messages`, {
    body: await fixtureBody({
      client_msg_id: crypto.randomUUID(),
      content: "a message to edit",
    }),
  });
  messageId = ((await created.json()) as { id: number }).id;
  await setUpAdmin();
}, 15000);

async function setUpAdmin() {
  keySecret = await fullAccessKey("default");
  ownerCookie = (await signedInOperator(gateway, pool, { isOwner: true }))
    .cookie;
  const channel = (
    await createChannel(gateway.httpUrl, [
      { user_id: REQUESTER, role: "member" },
      { user_id: ADMIN_USER, role: "member" },
    ])
  ).id;
  const message = await send("POST", `/channels/${channel}/messages`, {
    body: await fixtureBody({
      client_msg_id: crypto.randomUUID(),
      content: "a message to moderate",
    }),
  });
  const adminMessage = ((await message.json()) as { id: number }).id;
  const { rows } = await pool.query(
    "INSERT INTO attachments (message_id,storage_key,file_name,mime_type,file_size) VALUES ($1,$2,'a.pdf','application/pdf',3) RETURNING id",
    [adminMessage, `channels/${channel}/files/${crypto.randomUUID()}.pdf`],
  );
  const session = await adminFetch(
    gateway.httpUrl,
    "POST",
    "/admin/v1/applications/default/users/two/session-tokens",
    {},
  );
  const policy = await adminFetch(
    gateway.httpUrl,
    "GET",
    "/admin/v1/applications/default/policy",
  );
  const operator = await fetch(`${gateway.httpUrl}/admin/v1/operators`, {
    method: "POST",
    headers: ownerHeaders(),
    body: JSON.stringify({
      email: "validation-target@example.test",
      name: "Target",
      roles: [],
    }),
  });
  expect(operator.status).toBe(201);
  // Disabled, so the delivery worker leaves its delivery alone.
  const webhook = await adminFetch(
    gateway.httpUrl,
    "POST",
    "/admin/v1/applications/default/webhooks",
    {
      url: "https://hooks.example.test/validation",
      events: ["message.new"],
      enabled: false,
    },
  );
  expect(webhook.status).toBe(201);
  const webhookId = ((await webhook.json()) as { id: string }).id;
  const delivery = await pool.query(
    "INSERT INTO webhook_deliveries (endpoint_id, application_id, event_id, event_type, data, event_at) VALUES ($1, 'default', gen_random_uuid(), 'message.new', '{}', NOW()) RETURNING id",
    [webhookId],
  );
  admin = {
    channelId: channel,
    messageId: adminMessage,
    attachmentId: Number(rows[0].id),
    sessionId: ((await session.json()) as { session_id: string }).session_id,
    keyId: (await provisionApiKey("default", { grants: ["users.read"] })).id,
    operatorId: ((await operator.json()) as { operator: { id: string } })
      .operator.id,
    webhookId,
    deliveryId: Number(delivery.rows[0].id),
    policy: (await policy.json()) as Record<string, unknown>,
  };
}

const ownerHeaders = () => ({
  "Content-Type": "application/json",
  Cookie: ownerCookie,
  Origin: TEST_CONSOLE_ORIGIN,
});

// The credential a route takes: the client's session, an API key on an
// Application's Admin API path, the owner's Console session elsewhere under
// /admin/v1.
const headersFor = async (path: string): Promise<Record<string, string>> => {
  if (path.startsWith("/admin/v1/applications/default"))
    return adminHeaders(keySecret);
  if (path.startsWith("/admin/v1/")) return ownerHeaders();
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
};

afterAll(async () => {
  await gateway?.stop();
  await pool?.end();
});

const send = async (
  method: string,
  path: string,
  { query = "", body }: { query?: string; body?: string } = {},
) =>
  fetch(`${gateway.httpUrl}${path}${query}`, {
    method,
    headers: await headersFor(path),
    body,
  });

// A change to any table the routes write to changes this. Refusals are
// audited by design, and API keys' last use and Channel activity are written
// in the background, so neither is part of it.
async function databaseFingerprint(): Promise<string> {
  const result = await pool.query(
    `SELECT concat_ws('/',
       (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY id), '')) FROM channels t),
       (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY channel_id, user_id), '')) FROM channel_participants t),
       (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY id), '')) FROM messages t),
       (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY channel_id, user_id), '')) FROM read_receipts t),
       (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY application_id, id), '')) FROM users t),
       (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY id), '')) FROM sessions t),
       (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY id), '')) FROM applications t),
       (SELECT md5(coalesce(string_agg((id, name, prefix, secret_hash, grants, expires_at, revoked_at)::text, '|' ORDER BY id), '')) FROM api_keys),
       (SELECT md5(coalesce(string_agg((id, name, email, is_owner, disabled_at)::text, '|' ORDER BY id), '')) FROM operators),
       (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY operator_id, application_id), '')) FROM operator_roles t),
       (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY id), '')) FROM operator_verifications t),
       (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY id), '')) FROM webhook_endpoints t),
       (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY id), '')) FROM webhook_deliveries t)
     ) AS fingerprint`,
  );
  return result.rows[0].fingerprint as string;
}

const resolve = (route: string, query = "") => {
  const [method, template] = route.split(" ") as [string, string];
  const isAdmin = template.startsWith("/admin/v1/");
  const path = template
    .replace(":app", "default")
    .replace(":channelId", isAdmin ? admin.channelId : channelId)
    .replace(":messageId", String(isAdmin ? admin.messageId : messageId))
    .replace(":userId", isAdmin ? ADMIN_USER : OTHER_MEMBER)
    .replace(":attachmentId", String(admin.attachmentId))
    .replace(":sessionId", admin.sessionId)
    .replace(":keyId", admin.keyId)
    .replace(":operatorId", admin.operatorId)
    .replace(":webhookId", admin.webhookId)
    .replace(":deliveryId", String(admin.deliveryId));
  return { method, path, query };
};

it("has a case for every route of the API", () => {
  const routes: Array<string> = [];
  HttpApi.reflect(RestApi, {
    onGroup: () => {},
    onEndpoint: ({ endpoint }) => {
      routes.push(`${endpoint.method} ${endpoint.path}`);
    },
  });
  expect(cases.map((c) => c.route).sort()).toEqual(
    routes.filter((route) => route !== "GET /session").sort(),
  );
});

it.each(cases)(
  "validates $route at the HTTP boundary",
  async ({ route, payload: makePayload, query }) => {
    const payload = makePayload?.();
    const { method, path } = resolve(route);
    const body = payload && JSON.stringify(payload);

    // Nothing the schemas do not name gets through, and the handler is not
    // reached: what it would have changed is unchanged.
    const before = await databaseFingerprint();
    const unknownParameter = await send(method, path, {
      query: "?invalid[]=x",
      body,
    });
    expect(unknownParameter.status).toBe(400);
    expect(await unknownParameter.json()).toEqual({
      error: expect.any(String),
    });
    if (payload) {
      for (const malformed of [
        "[]",
        "{not json",
        JSON.stringify({ ...payload, unexpected: true }),
      ]) {
        const refused = await send(method, path, { query, body: malformed });
        expect(refused.status, malformed).toBe(400);
        expect(await refused.json()).toEqual({ error: expect.any(String) });
      }
    }
    expect(await databaseFingerprint()).toBe(before);

    const accepted = await send(method, path, { query, body });
    expect(accepted.status, await accepted.text()).toBeLessThan(300);
    expect(accepted.status).toBeGreaterThanOrEqual(200);
  },
);
