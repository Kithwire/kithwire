import { describe, expect, it } from "vitest";
import { ROUTES } from "../generated/admin-api";
import type { OperationId } from "../operations";
import type { KithwireServer } from "../kithwire-server";
import {
  API_KEY,
  answer,
  createTestClient,
  type Reply,
} from "./support/fake-gateway";
import {
  apiKey,
  application,
  auditEvent,
  CHANNEL_ID,
  channel,
  channelParticipant,
  KEY_ID,
  message,
  page,
  participant,
  SESSION_ID,
  session,
  user,
  WEBHOOK_ID,
  webhook,
  webhookDelivery,
  wireApiKey,
  wireApplication,
  wireAuditEvent,
  wireChannel,
  wireChannelParticipant,
  wireMessage,
  wireParticipant,
  wireSession,
  wireUser,
  wireWebhook,
  wireWebhookDelivery,
} from "./support/wire-fixtures";

interface Case {
  /** The SDK call. */
  run(kithwire: KithwireServer): Promise<unknown>;
  /** What the gateway receives. */
  sends: {
    method: string;
    path: string;
    query?: Record<string, string>;
    body?: unknown;
  };
  /** What the gateway answers, and what the call resolves to. */
  reply: Reply;
  returns: unknown;
}

const app = "/admin/v1/applications/demo";
const policy = {
  preset: "collaborative",
  allow: { member: ["member.add"] },
  deny: null,
};
const EXPIRY = Date.UTC(2027, 0, 1);

// One call per Admin API operation: the compiler requires every operation of
// the generated contract to have a case.
const CASES: { readonly [Id in OperationId]: Case } = {
  "application.get": {
    run: (kithwire) => kithwire.application.get(),
    sends: { method: "GET", path: app },
    reply: answer(200, wireApplication),
    returns: application,
  },
  "application.update": {
    run: (kithwire) =>
      kithwire.application.update({
        name: "Demo",
        sessionTtlSeconds: 3600,
        sessionMaxTtlSeconds: 86400,
      }),
    sends: {
      method: "PATCH",
      path: app,
      body: {
        name: "Demo",
        session_ttl_seconds: 3600,
        session_max_ttl_seconds: 86400,
      },
    },
    reply: answer(200, wireApplication),
    returns: application,
  },
  "admin.getPolicy": {
    run: (kithwire) => kithwire.policy.get(),
    sends: { method: "GET", path: `${app}/policy` },
    reply: answer(200, policy),
    returns: policy,
  },
  "admin.putPolicy": {
    run: (kithwire) =>
      kithwire.policy.replace({
        preset: "collaborative",
        allow: { member: ["member.add"] },
        deny: null,
      }),
    sends: { method: "PUT", path: `${app}/policy`, body: policy },
    reply: answer(200, policy),
    returns: policy,
  },
  "admin.upsertUser": {
    run: (kithwire) =>
      kithwire.users.upsert("alice", {
        nickname: "Alice",
        profileUrl: "https://cdn.test/a.png",
        metadata: { plan: "pro" },
        rateLimitMultiplier: 3,
      }),
    sends: {
      method: "PUT",
      path: `${app}/users/alice`,
      body: {
        nickname: "Alice",
        profile_url: "https://cdn.test/a.png",
        metadata: { plan: "pro" },
        rate_limit_multiplier: 3,
      },
    },
    reply: answer(200, wireUser),
    returns: user,
  },
  "directory.getUser": {
    run: (kithwire) => kithwire.users.get("alice"),
    sends: { method: "GET", path: `${app}/users/alice` },
    reply: answer(200, wireUser),
    returns: user,
  },
  "directory.listUsers": {
    run: (kithwire) =>
      kithwire.users.list({
        query: "al",
        status: "active",
        cursor: "c1",
        limit: 2,
      }),
    sends: {
      method: "GET",
      path: `${app}/users`,
      query: { q: "al", status: "active", cursor: "c1", limit: "2" },
    },
    reply: answer(200, page([wireUser], "c2")),
    returns: { items: [user], nextCursor: "c2" },
  },
  "admin.userStatus": {
    run: (kithwire) => kithwire.users.setStatus("alice", "disabled"),
    sends: {
      method: "PATCH",
      path: `${app}/users/alice`,
      body: { status: "disabled" },
    },
    reply: answer(200, { ...wireUser, status: "disabled" }),
    returns: { ...user, status: "disabled" },
  },
  "admin.issueSession": {
    run: (kithwire) =>
      kithwire.users.sessions.issue("alice", { expiresAt: new Date(EXPIRY) }),
    sends: {
      method: "POST",
      path: `${app}/users/alice/session-tokens`,
      body: { expires_at: EXPIRY },
    },
    reply: answer(200, {
      token: "jwt",
      session_id: SESSION_ID,
      expires_at: EXPIRY,
    }),
    returns: {
      token: "jwt",
      sessionId: SESSION_ID,
      expiresAt: "2027-01-01T00:00:00.000Z",
    },
  },
  "directory.listSessions": {
    run: (kithwire) => kithwire.users.sessions.list("alice", { limit: 10 }),
    sends: {
      method: "GET",
      path: `${app}/users/alice/sessions`,
      query: { limit: "10" },
    },
    reply: answer(200, page([wireSession])),
    returns: { items: [session], nextCursor: null },
  },
  "admin.revokeSession": {
    run: (kithwire) => kithwire.sessions.revoke(SESSION_ID),
    sends: { method: "DELETE", path: `${app}/sessions/${SESSION_ID}` },
    reply: answer(204),
    returns: undefined,
  },
  "admin.revokeUserSessions": {
    run: (kithwire) => kithwire.users.sessions.revokeAll("alice"),
    sends: {
      method: "POST",
      path: `${app}/users/alice/session-tokens/revoke`,
      body: {},
    },
    reply: answer(200, { ok: true }),
    returns: undefined,
  },
  "admin.createChannel": {
    run: (kithwire) =>
      kithwire.channels.create({
        type: "support",
        metadata: { topic: "billing" },
        participants: [
          { userId: "alice", role: "customer" },
          { userId: "bot", role: "agent", metadata: { agent: true } },
        ],
      }),
    sends: {
      method: "POST",
      path: `${app}/channels`,
      body: {
        type: "support",
        metadata: { topic: "billing" },
        participants: [
          { user_id: "alice", role: "customer" },
          { user_id: "bot", role: "agent", metadata: { agent: true } },
        ],
      },
    },
    reply: answer(201, {
      id: CHANNEL_ID,
      type: "support",
      status: "active",
      metadata: { topic: "billing" },
      created_at: wireChannel.created_at,
      updated_at: wireChannel.updated_at,
      participants: [wireChannelParticipant],
    }),
    returns: {
      id: CHANNEL_ID,
      type: "support",
      status: "active",
      metadata: { topic: "billing" },
      createdAt: channel.createdAt,
      updatedAt: channel.updatedAt,
      lastMessageAt: null,
      participants: [channelParticipant],
    },
  },
  "directory.getChannel": {
    run: (kithwire) => kithwire.channels.get(CHANNEL_ID),
    sends: { method: "GET", path: `${app}/channels/${CHANNEL_ID}` },
    reply: answer(200, wireChannel),
    returns: channel,
  },
  "directory.listChannels": {
    run: (kithwire) =>
      kithwire.channels.list({
        type: "support",
        status: "ended",
        sort: "created",
      }),
    sends: {
      method: "GET",
      path: `${app}/channels`,
      query: { type: "support", status: "ended", sort: "created" },
    },
    reply: answer(200, page([wireChannel])),
    returns: { items: [channel], nextCursor: null },
  },
  "admin.updateChannel": {
    run: (kithwire) =>
      kithwire.channels.update(CHANNEL_ID, { status: "ended", metadata: {} }),
    sends: {
      method: "PATCH",
      path: `${app}/channels/${CHANNEL_ID}`,
      body: { status: "ended", metadata: {} },
    },
    reply: answer(200, {
      ...wireChannel,
      status: "ended",
      participants: [wireChannelParticipant],
    }),
    returns: {
      ...channel,
      status: "ended",
      participants: [channelParticipant],
    },
  },
  "admin.addMember": {
    run: (kithwire) =>
      kithwire.channels.participants.add(CHANNEL_ID, {
        userId: "bob",
        role: "member",
      }),
    sends: {
      method: "POST",
      path: `${app}/channels/${CHANNEL_ID}/participants`,
      body: { user_id: "bob", role: "member" },
    },
    reply: answer(201, { ok: true }),
    returns: undefined,
  },
  "directory.listParticipants": {
    run: (kithwire) =>
      kithwire.channels.participants.list(CHANNEL_ID, { cursor: "c1" }),
    sends: {
      method: "GET",
      path: `${app}/channels/${CHANNEL_ID}/participants`,
      query: { cursor: "c1" },
    },
    reply: answer(200, page([wireParticipant])),
    returns: { items: [participant], nextCursor: null },
  },
  "admin.removeMember": {
    run: (kithwire) => kithwire.channels.participants.remove(CHANNEL_ID, "bob"),
    sends: {
      method: "DELETE",
      path: `${app}/channels/${CHANNEL_ID}/participants/bob`,
    },
    reply: answer(204),
    returns: undefined,
  },
  "admin.assignAdmin": {
    run: (kithwire) => kithwire.channels.admins.assign(CHANNEL_ID, "alice"),
    sends: {
      method: "PUT",
      path: `${app}/channels/${CHANNEL_ID}/admins/alice`,
    },
    reply: answer(200, { ok: true }),
    returns: undefined,
  },
  "admin.removeAdmin": {
    run: (kithwire) => kithwire.channels.admins.remove(CHANNEL_ID, "alice"),
    sends: {
      method: "DELETE",
      path: `${app}/channels/${CHANNEL_ID}/admins/alice`,
    },
    reply: answer(204),
    returns: undefined,
  },
  "content.listMessages": {
    run: (kithwire) =>
      kithwire.channels.messages.list(CHANNEL_ID, { before: 50, limit: 20 }),
    sends: {
      method: "GET",
      path: `${app}/channels/${CHANNEL_ID}/messages`,
      query: { before: "50", limit: "20" },
    },
    reply: answer(200, { messages: [wireMessage], has_more: true }),
    returns: { items: [message], hasMore: true },
  },
  "content.deleteMessage": {
    run: (kithwire) => kithwire.channels.messages.delete(CHANNEL_ID, 42),
    sends: {
      method: "DELETE",
      path: `${app}/channels/${CHANNEL_ID}/messages/42`,
    },
    reply: answer(204),
    returns: undefined,
  },
  "content.attachmentUrl": {
    run: (kithwire) => kithwire.channels.messages.attachmentUrl(CHANNEL_ID, 7),
    sends: {
      method: "GET",
      path: `${app}/channels/${CHANNEL_ID}/attachments/7/url`,
    },
    reply: answer(200, {
      url: "https://files.test/report.pdf?sig=1",
      expires_at: "2026-12-01T10:05:00.000Z",
    }),
    returns: {
      url: "https://files.test/report.pdf?sig=1",
      expiresAt: "2026-12-01T10:05:00.000Z",
    },
  },
  "content.listAuditEvents": {
    run: (kithwire) =>
      kithwire.auditEvents.list({
        actorType: "api_key",
        actorId: KEY_ID,
        action: "messages.read",
        contentReads: true,
        limit: 5,
      }),
    sends: {
      method: "GET",
      path: `${app}/audit-events`,
      query: {
        actor_type: "api_key",
        actor_id: KEY_ID,
        action: "messages.read",
        content_reads: "true",
        limit: "5",
      },
    },
    reply: answer(200, page([wireAuditEvent])),
    returns: { items: [auditEvent], nextCursor: null },
  },
  "apiKeys.list": {
    run: (kithwire) => kithwire.apiKeys.list(),
    sends: { method: "GET", path: `${app}/api-keys` },
    reply: answer(200, page([wireApiKey])),
    returns: { items: [apiKey], nextCursor: null },
  },
  "apiKeys.create": {
    run: (kithwire) =>
      kithwire.apiKeys.create({
        name: "backend",
        grants: ["users.write", "sessions.issue"],
        expiresAt: new Date("2026-12-02T10:00:00.000Z"),
      }),
    sends: {
      method: "POST",
      path: `${app}/api-keys`,
      body: {
        name: "backend",
        grants: ["users.write", "sessions.issue"],
        expires_at: "2026-12-02T10:00:00.000Z",
      },
    },
    reply: answer(201, { ...wireApiKey, secret: "kithwire_sk_new" }),
    returns: { ...apiKey, secret: "kithwire_sk_new" },
  },
  "apiKeys.update": {
    run: (kithwire) =>
      kithwire.apiKeys.update(KEY_ID, { grants: ["audit.read"] }),
    sends: {
      method: "PATCH",
      path: `${app}/api-keys/${KEY_ID}`,
      body: { grants: ["audit.read"] },
    },
    reply: answer(200, wireApiKey),
    returns: apiKey,
  },
  "apiKeys.roll": {
    run: (kithwire) => kithwire.apiKeys.roll(KEY_ID),
    sends: { method: "POST", path: `${app}/api-keys/${KEY_ID}/roll` },
    reply: answer(200, { ...wireApiKey, secret: "kithwire_sk_rolled" }),
    returns: { ...apiKey, secret: "kithwire_sk_rolled" },
  },
  "apiKeys.revoke": {
    run: (kithwire) => kithwire.apiKeys.revoke(KEY_ID),
    sends: { method: "DELETE", path: `${app}/api-keys/${KEY_ID}` },
    reply: answer(204),
    returns: undefined,
  },
  "push.get": {
    run: (kithwire) => kithwire.push.get(),
    sends: { method: "GET", path: `${app}/push` },
    reply: answer(200, { config: null, devices: 3 }),
    returns: { config: null, devices: 3 },
  },
  "push.save": {
    run: (kithwire) =>
      kithwire.push.save({ serviceAccount: "{}", includeContent: true }),
    sends: {
      method: "PUT",
      path: `${app}/push`,
      body: { service_account: "{}", include_content: true },
    },
    reply: answer(200, {
      config: {
        project_id: "demo-project",
        client_email: "sender@demo-project.iam.gserviceaccount.com",
        enabled: true,
        include_content: true,
        updated_by: "api_key:k",
        created_at: "2026-10-01T10:00:00.000Z",
        updated_at: "2026-10-02T10:00:00.000Z",
        last_sent_at: null,
        last_error: "throttled",
        last_error_at: "2026-10-03T10:00:00.000Z",
      },
      devices: 0,
    }),
    returns: {
      config: {
        projectId: "demo-project",
        clientEmail: "sender@demo-project.iam.gserviceaccount.com",
        enabled: true,
        includeContent: true,
        updatedBy: "api_key:k",
        createdAt: "2026-10-01T10:00:00.000Z",
        updatedAt: "2026-10-02T10:00:00.000Z",
        lastSentAt: null,
        lastError: "throttled",
        lastErrorAt: "2026-10-03T10:00:00.000Z",
      },
      devices: 0,
    },
  },
  "push.remove": {
    run: (kithwire) => kithwire.push.remove(),
    sends: { method: "DELETE", path: `${app}/push` },
    reply: answer(204),
    returns: undefined,
  },
  "push.test": {
    run: (kithwire) => kithwire.push.test("alice"),
    sends: {
      method: "POST",
      path: `${app}/push/test`,
      body: { user_id: "alice" },
    },
    reply: answer(200, {
      devices: [
        { platform: "ios", error: null },
        { platform: "android", error: "sender_mismatch" },
      ],
    }),
    returns: {
      devices: [
        { platform: "ios", error: null },
        { platform: "android", error: "sender_mismatch" },
      ],
    },
  },
  "webhooks.list": {
    run: (kithwire) => kithwire.webhooks.list(),
    sends: { method: "GET", path: `${app}/webhooks` },
    reply: answer(200, page([wireWebhook])),
    returns: [webhook],
  },
  "webhooks.create": {
    run: (kithwire) =>
      kithwire.webhooks.create({
        url: "https://hooks.test/kithwire",
        events: ["message.new", "participant.joined"],
        description: "Push",
        includeContent: false,
      }),
    sends: {
      method: "POST",
      path: `${app}/webhooks`,
      body: {
        url: "https://hooks.test/kithwire",
        events: ["message.new", "participant.joined"],
        description: "Push",
        include_content: false,
      },
    },
    reply: answer(201, { ...wireWebhook, secret: "whsec_new" }),
    returns: { ...webhook, secret: "whsec_new" },
  },
  "webhooks.get": {
    run: (kithwire) => kithwire.webhooks.get(WEBHOOK_ID),
    sends: { method: "GET", path: `${app}/webhooks/${WEBHOOK_ID}` },
    reply: answer(200, wireWebhook),
    returns: webhook,
  },
  "webhooks.update": {
    run: (kithwire) =>
      kithwire.webhooks.update(WEBHOOK_ID, {
        enabled: false,
        includeContent: true,
      }),
    sends: {
      method: "PATCH",
      path: `${app}/webhooks/${WEBHOOK_ID}`,
      body: { enabled: false, include_content: true },
    },
    reply: answer(200, {
      ...wireWebhook,
      enabled: false,
      include_content: true,
    }),
    returns: { ...webhook, enabled: false, includeContent: true },
  },
  "webhooks.rollSecret": {
    run: (kithwire) => kithwire.webhooks.rollSecret(WEBHOOK_ID),
    sends: {
      method: "POST",
      path: `${app}/webhooks/${WEBHOOK_ID}/roll-secret`,
    },
    reply: answer(200, { ...wireWebhook, secret: "whsec_rolled" }),
    returns: { ...webhook, secret: "whsec_rolled" },
  },
  "webhooks.remove": {
    run: (kithwire) => kithwire.webhooks.remove(WEBHOOK_ID),
    sends: { method: "DELETE", path: `${app}/webhooks/${WEBHOOK_ID}` },
    reply: answer(204),
    returns: undefined,
  },
  "webhooks.listDeliveries": {
    run: (kithwire) =>
      kithwire.webhooks.deliveries.list(WEBHOOK_ID, { cursor: "c1", limit: 2 }),
    sends: {
      method: "GET",
      path: `${app}/webhooks/${WEBHOOK_ID}/deliveries`,
      query: { cursor: "c1", limit: "2" },
    },
    reply: answer(200, page([wireWebhookDelivery], "c2")),
    returns: { items: [webhookDelivery], nextCursor: "c2" },
  },
  "webhooks.redeliver": {
    run: (kithwire) => kithwire.webhooks.deliveries.redeliver(WEBHOOK_ID, 42),
    sends: {
      method: "POST",
      path: `${app}/webhooks/${WEBHOOK_ID}/deliveries/42/redeliver`,
    },
    reply: answer(200, wireWebhookDelivery),
    returns: webhookDelivery,
  },
};

describe("every Admin API operation", () => {
  it.each(Object.entries(CASES))(
    "%s sends the documented request and returns the camelCase resource",
    async (_, { run, sends, reply, returns }) => {
      const { kithwire, gateway } = createTestClient();
      gateway.script(reply);

      await expect(run(kithwire)).resolves.toEqual(returns);

      expect(gateway.requests).toEqual([
        {
          method: sends.method,
          path: sends.path,
          query: sends.query ?? {},
          body: sends.body,
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${API_KEY}`,
            "X-Request-Id": "request-1",
            ...(sends.body === undefined
              ? {}
              : { "Content-Type": "application/json" }),
          },
        },
      ]);
    },
  );

  it("uses the method and path the OpenAPI document gives the operation", () => {
    const application = (path: string) => path.replace("{app}", "demo");
    const template = (path: string) =>
      new RegExp(`^${application(path).replace(/\{\w+\}/g, "[^/]+")}$`);
    for (const [id, { sends }] of Object.entries(CASES)) {
      const route = ROUTES[id as OperationId];
      expect(sends.method, id).toBe(route.method);
      expect(sends.path, id).toMatch(template(route.path));
    }
  });
});
