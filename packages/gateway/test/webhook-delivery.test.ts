import { randomUUID } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { adminPath } from "./helpers/admin-auth";
import { type Caller, useConsoleFixture } from "./helpers/admin-console";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { generateTestJWT } from "./helpers/jwt";
import {
  startWebhookReceiver,
  verifiesSignature,
  type WebhookReceiver,
} from "./helpers/webhook-receiver";
import { createTestClient, waitForMessage } from "./helpers/ws-client";

// Webhooks end to end: a real gateway over real Postgres, and a real HTTP
// receiver in this process.
const fixture = useConsoleFixture();
const ALL_EVENTS = [
  "message.new",
  "message.updated",
  "message.deleted",
  "card.actioned",
  "participant.joined",
  "participant.left",
];

let key: Caller;
let channel: string;
const receivers: Array<WebhookReceiver> = [];
const gateways: Array<TestGateway> = [];

const receiver = async () => {
  const started = await startWebhookReceiver();
  receivers.push(started);
  return started;
};

beforeAll(async () => {
  key = await fixture.key("alpha");
  for (const user of ["ana", "ben", "cy"]) await fixture.user("alpha", user);
  channel = await fixture.channel("alpha", ["ana", "ben", "cy"]);
});

afterEach(async () => {
  // Endpoints are per test: an event of one test is not sent to another's.
  await fixture.pool.query("DELETE FROM webhook_endpoints");
  await fixture.pool.query("DELETE FROM webhook_deliveries");
  await fixture.pool.query("DELETE FROM webhook_events");
  for (const started of receivers.splice(0)) await started.close();
  for (const gateway of gateways.splice(0)) await gateway.stop();
});

const endpoint = (
  url: string,
  events: ReadonlyArray<string>,
  more: Record<string, unknown> = {},
): Promise<{ id: string; secret: string }> =>
  fixture.ok(key, "POST", adminPath("alpha", "/webhooks"), {
    url,
    events,
    ...more,
  });

const clientRequest = async (
  user: string,
  method: string,
  path: string,
  body?: unknown,
  httpUrl = fixture.gateway.httpUrl,
) => {
  const response = await fetch(httpUrl + path, {
    method,
    headers: {
      Authorization: `Bearer ${await generateTestJWT(user, "alpha")}`,
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  expect(response.status, await response.clone().text()).toBeLessThan(300);
  return (response.status === 204 ? null : await response.json()) as {
    id: number;
  };
};

const arrived = (
  to: WebhookReceiver,
  count: number,
  type?: string,
): Promise<void> =>
  vi.waitFor(
    () =>
      expect(
        (type === undefined ? to.requests : to.of(type)).length,
      ).toBeGreaterThanOrEqual(count),
    { timeout: 10_000, interval: 20 },
  );

const deliveriesOf = async (endpointId: string) =>
  (
    await fixture.pool.query(
      "SELECT event_id, event_type, status, attempts, response_status FROM webhook_deliveries WHERE endpoint_id = $1 ORDER BY id",
      [endpointId],
    )
  ).rows;

describe("message.new", () => {
  it("reaches the receiver for a Channel nobody is connected to: signed, routing only, with who was offline", async () => {
    const hook = await receiver();
    const created = await endpoint(hook.url, ["message.new"]);
    const sent = await fixture.send("alpha", "ana", channel, "the secret body");

    await arrived(hook, 1);
    const [request] = hook.requests;
    expect(Object.keys(request!.event)).toEqual([
      "id",
      "type",
      "application_id",
      "created_at",
      "data",
    ]);
    expect(request!.event).toMatchObject({
      type: "message.new",
      application_id: "alpha",
      data: {
        channel_id: channel,
        channel_type: "support",
        message: {
          id: sent.id,
          channel_id: channel,
          sender_id: "ana",
          type: "text",
          custom_type: null,
          parent_id: null,
          created_at: sent.created_at,
        },
        // Nobody has a socket open: every member but the sender.
        offline_user_ids: ["ben", "cy"],
      },
    });
    expect(Number.isNaN(Date.parse(request!.event.created_at))).toBe(false);
    // The bytes that left: no body, custom metadata or attachment names.
    expect(request!.body).not.toContain("the secret body");
    for (const field of ['"content"', '"metadata"', '"attachments"'])
      expect(request!.body).not.toContain(field);

    expect(request!.headers).toMatchObject({
      "content-type": "application/json",
      "x-kithwire-event-id": request!.event.id,
      "x-kithwire-event-type": "message.new",
      "x-kithwire-delivery-attempt": "1",
    });
    const signature = request!.headers["x-kithwire-signature"] as string;
    const now = Math.floor(Date.now() / 1000);
    expect(created.secret).toMatch(/^whsec_/);
    expect(
      verifiesSignature(created.secret, signature, request!.body, now),
    ).toBe(true);
    // A changed body, another secret or an old timestamp does not verify.
    expect(
      verifiesSignature(
        created.secret,
        signature,
        request!.body.replace('"ana"', '"eve"'),
        now,
      ),
    ).toBe(false);
    expect(
      verifiesSignature(`${created.secret}x`, signature, request!.body, now),
    ).toBe(false);
    expect(
      verifiesSignature(created.secret, signature, request!.body, now + 301),
    ).toBe(false);

    await vi.waitFor(async () =>
      expect(await deliveriesOf(created.id)).toEqual([
        {
          event_id: request!.event.id,
          event_type: "message.new",
          status: "delivered",
          attempts: 1,
          response_status: 200,
        },
      ]),
    );
  });

  it("leaves out of offline_user_ids a member with an open socket", async () => {
    const hook = await receiver();
    await endpoint(hook.url, ["message.new"]);
    const socket = await createTestClient(
      fixture.gateway.wsUrl,
      await generateTestJWT("ben", "alpha"),
    );
    await waitForMessage(socket, "connection.established");

    await fixture.send("alpha", "ana", channel, "ben is here");

    await arrived(hook, 1);
    expect(hook.requests[0]!.event.data["offline_user_ids"]).toEqual(["cy"]);
  });

  it("carries content only to an endpoint with include_content", async () => {
    const plain = await receiver();
    const full = await receiver();
    await endpoint(plain.url, ["message.new"]);
    await endpoint(full.url, ["message.new"], { include_content: true });

    await clientRequest("ana", "POST", `/channels/${channel}/messages`, {
      client_msg_id: randomUUID(),
      content: "order shipped",
      metadata: { order: "A-17" },
    });

    await arrived(plain, 1);
    await arrived(full, 1);
    // One event, one id, whichever endpoint it goes to.
    expect(full.requests[0]!.event.id).toBe(plain.requests[0]!.event.id);
    expect(full.requests[0]!.event.data["message"]).toMatchObject({
      content: "order shipped",
      metadata: { order: "A-17" },
    });
    expect(plain.requests[0]!.body).not.toContain("order shipped");
    expect(plain.requests[0]!.body).not.toContain("A-17");
  });
});

it("announces edits, deletions, Card Actions and membership changes", async () => {
  const hook = await receiver();
  await endpoint(hook.url, ALL_EVENTS, { include_content: true });
  const card = await clientRequest(
    "ana",
    "POST",
    `/channels/${channel}/messages`,
    {
      type: "custom",
      custom_type: "approval",
      client_msg_id: randomUUID(),
      content: "Approve?",
      metadata: { request_id: "req-1" },
    },
  );
  await arrived(hook, 1, "message.new");

  const socket = await createTestClient(
    fixture.gateway.wsUrl,
    await generateTestJWT("ben", "alpha"),
  );
  await waitForMessage(socket, "connection.established");
  socket.send(
    JSON.stringify({
      type: "card.action",
      ref: "r1",
      channel_id: channel,
      message_id: card.id,
      action: "approve",
      data: { note: "ok" },
    }),
  );
  await waitForMessage(socket, "card.ack");
  await arrived(hook, 1, "card.actioned");
  expect(hook.of("card.actioned")[0]!.event.data).toMatchObject({
    channel_id: channel,
    user_id: "ben",
    // The first Card Action on this card.
    sequence: 1,
    action: "approve",
    data: { note: "ok" },
    message: {
      id: card.id,
      sender_id: "ana",
      custom_type: "approval",
      metadata: { request_id: "req-1" },
    },
  });
  // The action is also a change of the card's stored metadata.
  await arrived(hook, 1, "message.updated");

  await clientRequest(
    "ana",
    "PATCH",
    `/channels/${channel}/messages/${card.id}`,
    { content: "Approved" },
  );
  await arrived(hook, 2, "message.updated");
  expect(hook.of("message.updated")[1]!.event.data["message"]).toMatchObject({
    id: card.id,
    content: "Approved",
  });

  await clientRequest(
    "ana",
    "DELETE",
    `/channels/${channel}/messages/${card.id}`,
  );
  await arrived(hook, 1, "message.deleted");
  const deleted = hook.of("message.deleted")[0]!;
  expect(deleted.event.data["message"]).toMatchObject({ id: card.id });
  // A deleted Message has no content to send, whatever the endpoint.
  expect(deleted.body).not.toContain("Approved");
  expect(deleted.body).not.toContain('"content"');

  await fixture.user("alpha", "dee");
  await fixture.ok(
    key,
    "POST",
    adminPath("alpha", `/channels/${channel}/participants`),
    { user_id: "dee", role: "guest" },
  );
  await arrived(hook, 1, "participant.joined");
  expect(hook.of("participant.joined")[0]!.event.data).toMatchObject({
    channel_id: channel,
    channel_type: "support",
    user_id: "dee",
    role: "guest",
    joined_at: expect.any(String),
  });
  await fixture.ok(
    key,
    "DELETE",
    adminPath("alpha", `/channels/${channel}/participants/dee`),
  );
  await arrived(hook, 1, "participant.left");
  expect(hook.of("participant.left")[0]!.event.data).toEqual({
    channel_id: channel,
    channel_type: "support",
    user_id: "dee",
  });

  // Every event has its own id, repeated in its header.
  const ids = hook.requests.map((request) => request.event.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const request of hook.requests)
    expect(request.headers["x-kithwire-event-id"]).toBe(request.event.id);
});

it("sends an Application's events to that Application's endpoints only", async () => {
  const alpha = await receiver();
  const beta = await receiver();
  await endpoint(alpha.url, ALL_EVENTS, { include_content: true });
  const betaKey = await fixture.key("beta");
  await fixture.ok(betaKey, "POST", adminPath("beta", "/webhooks"), {
    url: beta.url,
    events: ALL_EVENTS,
    include_content: true,
  });
  await fixture.user("beta", "ana");
  const betaChannel = await fixture.channel("beta", ["ana"]);

  await fixture.send("alpha", "ana", channel, "for alpha");
  const inBeta = await fixture.send("beta", "ana", betaChannel, "for beta");

  await arrived(alpha, 1);
  await arrived(beta, 2);
  // Everything was dispatched and delivered: nothing more is on its way.
  await vi.waitFor(async () =>
    expect(
      (
        await fixture.pool.query(
          "SELECT (SELECT count(*)::int FROM message_outbox) AS queued, (SELECT count(*)::int FROM webhook_deliveries WHERE status <> 'delivered') AS undelivered",
        )
      ).rows[0],
    ).toEqual({ queued: 0, undelivered: 0 }),
  );
  expect(alpha.requests.map((request) => request.event.application_id)).toEqual(
    ["alpha"],
  );
  expect(alpha.requests[0]!.body).not.toContain("for beta");
  // beta's endpoint saw its member join and its Message, and nothing else.
  expect(beta.requests.map((request) => request.event.type).sort()).toEqual([
    "message.new",
    "participant.joined",
  ]);
  expect(beta.of("message.new")[0]!.event).toMatchObject({
    application_id: "beta",
    data: { channel_id: betaChannel, message: { id: inBeta.id } },
  });
  for (const request of beta.requests) {
    expect(request.event.application_id).toBe("beta");
    expect(request.event.data["channel_id"]).toBe(betaChannel);
    expect(request.body).not.toContain("for alpha");
  }
});

it("delivers each event once when two gateways share the database", async () => {
  const hook = await receiver();
  const created = await endpoint(hook.url, ["message.new"]);
  const second = await startTestGateway();
  gateways.push(second);
  const urls = [fixture.gateway.httpUrl, second.httpUrl];
  const sent: Array<number> = [];
  // Sends through both gateways at once; nobody is connected to either.
  await Promise.all(
    Array.from({ length: 24 }, async (_, n) => {
      const message = await clientRequest(
        "ana",
        "POST",
        `/channels/${channel}/messages`,
        { client_msg_id: randomUUID(), content: `message ${n}` },
        urls[n % 2],
      );
      sent.push(message.id);
    }),
  );

  await arrived(hook, sent.length);
  await vi.waitFor(async () => {
    const rows = await deliveriesOf(created.id);
    expect(rows).toHaveLength(sent.length);
    // One claim each: a second request would have been a second attempt.
    for (const row of rows)
      expect(row).toMatchObject({ status: "delivered", attempts: 1 });
  });
  expect(hook.requests).toHaveLength(sent.length);
  expect(
    hook.requests
      .map((request) => request.event.data["message"].id as number)
      .sort((a, b) => a - b),
  ).toEqual([...sent].sort((a, b) => a - b));
  expect(new Set(hook.requests.map((request) => request.event.id)).size).toBe(
    sent.length,
  );
});

it("stops sending to a disabled endpoint and resumes when it is enabled", async () => {
  const hook = await receiver();
  const created = await endpoint(hook.url, ["message.new"], { enabled: false });
  const path = adminPath("alpha", `/webhooks/${created.id}`);

  await fixture.send("alpha", "ana", channel, "while disabled");
  await fixture.ok(key, "PATCH", path, { enabled: true });
  const sent = await fixture.send("alpha", "ana", channel, "while enabled");

  await arrived(hook, 1);
  await vi.waitFor(async () =>
    expect(await deliveriesOf(created.id)).toMatchObject([
      { status: "delivered" },
    ]),
  );
  // The first Message is not the endpoint's, whenever the dispatcher gets
  // to it: it was committed before the endpoint was enabled. (That the
  // boundary is the commit and not the dispatch is what
  // webhook-subscription.test.ts shows, with the dispatch held across the
  // change.)
  expect(
    hook.requests.map((request) => request.event.data["message"].id),
  ).toEqual([sent.id]);
});

it("counts deliveries by outcome and measures them", async () => {
  const hook = await receiver();
  await endpoint(hook.url, ["message.new"]);
  await fixture.send("alpha", "ana", channel, "measured");
  await arrived(hook, 1);
  await vi.waitFor(async () => {
    const metrics = await fetch(`${fixture.gateway.httpUrl}/metrics`).then(
      (response) => response.text(),
    );
    expect(metrics).toMatch(
      /^kithwire_webhook_deliveries_total\{outcome="delivered"\} [1-9]/m,
    );
    expect(metrics).toMatch(/^kithwire_webhook_request_seconds_count [1-9]/m);
    expect(metrics).toMatch(
      /^kithwire_webhook_delivery_latency_seconds_count [1-9]/m,
    );
    expect(metrics).toMatch(/^kithwire_webhook_deliveries_pending \d/m);
    expect(metrics).toMatch(/^kithwire_webhook_events_unexpanded \d/m);
    expect(metrics).toMatch(/^kithwire_webhook_secrets_unrotated 0$/m);
  });
  // Neither the secret nor the body is ever logged.
  const logs = JSON.stringify(fixture.gateway.logs);
  expect(logs).not.toContain("whsec_");
  expect(logs).not.toContain("measured");
});

// An Agent backend needs no WebSocket to take part in a Channel.
it("lets a backend with no socket answer a Message over REST as its Agent", async () => {
  await fixture.user("alpha", "agent");
  const agentChannel = await fixture.channel("alpha", ["ana", "agent"]);
  const hook = await receiver();
  const created = await endpoint(hook.url, ["message.new"]);
  const asked = await fixture.send("alpha", "ana", agentChannel, "ping");
  await arrived(hook, 1);

  // The backend verifies the delivery, then acts as its Agent: a Session
  // issued over the Admin API, used on the client REST API.
  const [request] = hook.requests;
  expect(
    verifiesSignature(
      created.secret,
      request!.headers["x-kithwire-signature"] as string,
      request!.body,
      Math.floor(Date.now() / 1000),
    ),
  ).toBe(true);
  expect(request!.event.data).toMatchObject({
    channel_id: agentChannel,
    message: { id: asked.id, sender_id: "ana" },
    offline_user_ids: ["agent"],
  });
  const issuer = await fixture.key("alpha", ["sessions.issue"]);
  const { token } = (await fixture.ok(
    issuer,
    "POST",
    adminPath("alpha", "/users/agent/session-tokens"),
    {},
  )) as { token: string };
  const asAgent = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(fixture.gateway.httpUrl + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(response.status, await response.clone().text()).toBeLessThan(300);
    return response.json() as Promise<Record<string, any>>;
  };
  // Routing only: the Agent reads the Message with its own membership.
  const read = await asAgent(
    "GET",
    `/channels/${agentChannel}/messages?after=${asked.id - 1}&limit=1`,
  );
  expect(read["messages"]).toMatchObject([{ id: asked.id, content: "ping" }]);
  const answer = await asAgent("POST", `/channels/${agentChannel}/messages`, {
    client_msg_id: randomUUID(),
    type: "text",
    content: "pong",
  });

  // The answer is an event like any other, from the Agent this time.
  await arrived(hook, 2);
  expect(hook.requests[1]!.event.data).toMatchObject({
    message: { id: answer["id"], sender_id: "agent" },
    offline_user_ids: ["ana"],
  });
});
