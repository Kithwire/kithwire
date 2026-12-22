import { randomUUID } from "node:crypto";
import { fuzzParameters, fuzzTimeout } from "@kithwire/chat-core/testing";
import fc from "fast-check";
import { beforeAll, expect, it } from "vitest";
import { adminPath } from "./helpers/admin-auth";
import {
  type Caller,
  type Reply,
  useConsoleFixture,
} from "./helpers/admin-console";

// Tenant isolation of the Admin API: whatever an alpha API key or Operator
// asks for, by alpha's paths with beta's identifiers or by beta's paths, it
// never sees, opens or changes a beta User, Session, Channel, member,
// Message, attachment, audit row, webhook endpoint or delivery.
const fixture = useConsoleFixture();

interface Beta {
  user: string;
  session: string;
  channel: string;
  message: number;
  attachment: number;
  webhook: string;
  delivery: number;
}
let beta: Beta;
let alphaChannel: string;
let callers: ReadonlyArray<Caller>;
let betaActor: string;

const seedMessage = async (channelId: string, sender: string) => {
  const { rows } = await fixture.pool.query(
    "INSERT INTO messages (channel_id,sender_id,type,content,client_msg_id) VALUES ($1,$2,'file','secret-file',$3) RETURNING id",
    [channelId, sender, randomUUID()],
  );
  const message = Number(rows[0].id);
  const { rows: files } = await fixture.pool.query(
    "INSERT INTO attachments (message_id,storage_key,file_name,mime_type,file_size) VALUES ($1,$2,'f.pdf','application/pdf',3) RETURNING id",
    [message, `channels/${channelId}/files/${randomUUID()}.pdf`],
  );
  return { message, attachment: Number(files[0].id) };
};

beforeAll(async () => {
  // The same user id in both Applications, and one only beta has.
  await fixture.user("alpha", "shared");
  await fixture.user("beta", "shared", "beta-nickname");
  await fixture.user("beta", "beta-only", "beta-only-nickname");
  alphaChannel = await fixture.channel("alpha", ["shared"]);
  await seedMessage(alphaChannel, "shared");
  const channel = await fixture.channel(
    "beta",
    ["shared", "beta-only"],
    "beta-type",
  );
  const seeded = await seedMessage(channel, "beta-only");
  const betaKey = await fixture.key("beta");
  betaActor = betaKey.id;
  const session = await fixture.ok(
    betaKey,
    "POST",
    adminPath("beta", "/users/beta-only/session-tokens"),
    {},
  );
  // Audit rows of beta: a Content read and a mutation.
  await fixture.ok(
    betaKey,
    "GET",
    adminPath("beta", `/channels/${channel}/messages`),
  );
  await fixture.ok(betaKey, "PATCH", adminPath("beta", "/users/shared"), {
    status: "active",
  });
  // A webhook endpoint of beta (disabled: nothing is sent) and a delivery.
  const webhook = await fixture.ok(
    betaKey,
    "POST",
    adminPath("beta", "/webhooks"),
    {
      url: "https://beta-hooks.example.test/kithwire",
      events: ["message.new"],
      enabled: false,
    },
  );
  const { rows } = await fixture.pool.query(
    "INSERT INTO webhook_deliveries (endpoint_id, application_id, event_id, event_type, channel_id, data, event_at, status, attempts) VALUES ($1, 'beta', gen_random_uuid(), 'message.new', $2, '{}', NOW(), 'dead', 12) RETURNING id",
    [webhook.id, channel],
  );
  beta = {
    user: "beta-only",
    session: session.session_id,
    channel,
    ...seeded,
    webhook: webhook.id,
    delivery: Number(rows[0].id),
  };
  callers = [
    await fixture.key("alpha"),
    await fixture.operator([
      { application_id: "alpha", role: "manager", content_read: true },
    ]),
  ];
});

// Requests naming beta's resources; `app` is the path's Application. The
// mutations name beta's Channel (or alpha's), User and API key.
const requests = (app: string, channel: string) =>
  [
    ["GET", `/users/${beta.user}`],
    ["GET", `/users/${beta.user}/sessions`],
    ["GET", "/users/shared"],
    ["GET", "/users/shared/sessions"],
    ["GET", "/users?q=beta"],
    ["GET", "/users"],
    ["GET", `/channels/${channel}`],
    ["GET", `/channels/${channel}/participants`],
    ["GET", `/channels/${channel}/messages`],
    ["GET", `/channels/${channel}/attachments/${beta.attachment}/url`],
    ["DELETE", `/channels/${channel}/messages/${beta.message}`],
    ["DELETE", `/sessions/${beta.session}`],
    ["PATCH", `/channels/${channel}`, { status: "ended" }],
    [
      "POST",
      `/channels/${channel}/participants`,
      { user_id: "shared", role: "member" },
    ],
    ["DELETE", `/channels/${channel}/participants/shared`],
    ["PUT", `/channels/${channel}/admins/shared`],
    ["DELETE", `/channels/${channel}/admins/shared`],
    ["PATCH", `/users/${beta.user}`, { status: "disabled" }],
    ["PUT", "/users/shared", { rate_limit_multiplier: 50 }],
    ["POST", `/users/${beta.user}/session-tokens`, {}],
    ["POST", `/users/${beta.user}/session-tokens/revoke`, {}],
    ["PATCH", `/api-keys/${betaActor}`, { name: "taken-over" }],
    ["POST", `/api-keys/${betaActor}/roll`],
    ["DELETE", `/api-keys/${betaActor}`],
    ["GET", "/webhooks"],
    ["GET", `/webhooks/${beta.webhook}`],
    [
      "PATCH",
      `/webhooks/${beta.webhook}`,
      { enabled: true, url: "https://alpha-collector.example.test/x" },
    ],
    ["POST", `/webhooks/${beta.webhook}/roll-secret`],
    ["GET", `/webhooks/${beta.webhook}/deliveries`],
    ["POST", `/webhooks/${beta.webhook}/deliveries/${beta.delivery}/redeliver`],
    ["DELETE", `/webhooks/${beta.webhook}`],
    ["GET", "/channels?type=beta-type"],
    ["GET", "/channels?sort=created"],
    ["GET", "/audit-events"],
    ["GET", "/audit-events?content_reads=true"],
    ["GET", ""],
  ].map(([method, path, body]) => ({
    method: method as string,
    path: adminPath(app, path as string),
    body,
  }));

// No beta identifier or name in the answer, and no listed row of beta.
const expectNothingOfBeta = (
  request: { method: string; path: string },
  reply: Reply,
) => {
  const what = `${request.method} ${request.path}`;
  // alpha's own audit rows quote the paths its refused requests named.
  const text = request.path.includes("/audit-events")
    ? ""
    : JSON.stringify(reply.body);
  for (const value of [
    beta.channel,
    beta.session,
    "beta-only",
    "beta-nickname",
    "beta-type",
    "App beta",
    betaActor,
    "beta-hooks",
  ])
    expect(text, what).not.toContain(value);
  const items: ReadonlyArray<Record<string, unknown>> =
    reply.status === 200 ? (reply.body?.items ?? []) : [];
  for (const item of items.filter((row) => "application_id" in row)) {
    expect(item["application_id"], what).toBe("alpha");
    expect(item["actor_id"] ?? null, what).not.toBe(betaActor);
  }
};

// What alpha's callers must never change: beta's Message, Session, Channel,
// members, Users, API keys (but when a key was last used), webhook endpoints
// and deliveries.
const betaState = async () => {
  const query = async (sql: string, values: unknown[] = []) =>
    (await fixture.pool.query(sql, values)).rows;
  return {
    message: await query("SELECT is_deleted FROM messages WHERE id = $1", [
      beta.message,
    ]),
    session: await query("SELECT revoked_at FROM sessions WHERE id = $1", [
      beta.session,
    ]),
    channel: await query("SELECT status FROM channels WHERE id = $1", [
      beta.channel,
    ]),
    members: await query(
      "SELECT channel_id, user_id, is_admin, left_at FROM channel_participants WHERE application_id = 'beta' ORDER BY channel_id, user_id",
    ),
    users: await query(
      "SELECT id, status, rate_limit_multiplier FROM users WHERE application_id = 'beta' ORDER BY id",
    ),
    keys: await query(
      "SELECT id, name, prefix, secret_hash, grants, revoked_at FROM api_keys WHERE application_id = 'beta' ORDER BY id",
    ),
    webhooks: await query(
      "SELECT * FROM webhook_endpoints WHERE application_id = 'beta' ORDER BY id",
    ),
    deliveries: await query(
      "SELECT id, status, attempts, next_attempt_at FROM webhook_deliveries WHERE application_id = 'beta' ORDER BY id",
    ),
  };
};
let betaBefore: Awaited<ReturnType<typeof betaState>>;

it(
  "never answers another Application's data, by its own paths or the other's",
  async () => {
    betaBefore = await betaState();
    expect(betaBefore).toMatchObject({
      message: [{ is_deleted: false }],
      session: [{ revoked_at: null }],
      channel: [{ status: "active" }],
    });
    expect(betaBefore.members).toHaveLength(2);
    expect(betaBefore.keys).toHaveLength(1);
    expect(betaBefore.webhooks).toHaveLength(1);
    expect(betaBefore.deliveries).toEqual([
      expect.objectContaining({ status: "dead", attempts: 12 }),
    ]);
    await fc.assert(
      fc.asyncProperty(
        fc.nat({ max: callers.length - 1 }),
        fc.constantFrom(
          "alpha-path-beta-ids",
          "alpha-path-alpha-channel",
          "beta-path",
        ),
        fc.nat(),
        async (who, where, pick) => {
          const caller = callers[who]!;
          const all =
            where === "beta-path"
              ? requests("beta", beta.channel)
              : requests(
                  "alpha",
                  where === "alpha-path-beta-ids" ? beta.channel : alphaChannel,
                );
          const request = all[pick % all.length]!;
          const reply = await fixture.call(
            caller,
            request.method,
            request.path,
            request.body,
          );
          expectNothingOfBeta(request, reply);
          if (where === "beta-path") expect(reply.status).toBe(403);
          else expect([200, 201, 204, 403, 404]).toContain(reply.status);
        },
      ),
      fuzzParameters(60),
    );
    // Nothing of beta changed.
    expect(await betaState()).toEqual(betaBefore);
  },
  fuzzTimeout(),
);

it("answers 404 for each of beta's resources by alpha's paths", async () => {
  const [key] = callers;
  for (const request of requests("alpha", beta.channel)) {
    const reply = await fixture.call(
      key!,
      request.method,
      request.path,
      request.body,
    );
    if (
      request.path.includes(beta.channel) ||
      request.path.includes(beta.session) ||
      request.path.includes(`/users/${beta.user}`) ||
      request.path.includes(`/api-keys/${betaActor}`) ||
      request.path.includes(`/webhooks/${beta.webhook}`)
    )
      expect(reply.status, `${request.method} ${request.path}`).toBe(404);
  }
  // The alpha Channel does not hold beta's Message or attachment either.
  for (const [method, path] of [
    ["DELETE", `/channels/${alphaChannel}/messages/${beta.message}`],
    ["GET", `/channels/${alphaChannel}/attachments/${beta.attachment}/url`],
  ] as const)
    expect(
      (await fixture.call(key!, method, adminPath("alpha", path))).status,
      path,
    ).toBe(404);
});
