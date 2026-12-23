import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { compileSigningKeys } from "../src/auth/keys";
import { sealPushCredential } from "../src/push/credentials";
import { adminPath } from "./helpers/admin-auth";
import { type Caller, useConsoleFixture } from "./helpers/admin-console";
import { serviceAccount, startFakeFirebase } from "./helpers/fake-firebase";
import { generateTestJWT } from "./helpers/jwt";
import { createTestClient, waitForMessage } from "./helpers/ws-client";

// Offline push end to end: an Application's Firebase credentials over the
// Admin API, devices over the client API, and what reaches Firebase when a
// Message is sent (docs/push-notifications.md).

const firebase = await startFakeFirebase();
afterAll(() => firebase.close());
const fixture = useConsoleFixture({ pushEndpoints: firebase.endpoints });
const { call, ok, pool } = fixture;
const base = adminPath("alpha", "/push");
const account = serviceAccount();

const manager = (contentRead = false) =>
  fixture.operator([
    { application_id: "alpha", role: "manager", content_read: contentRead },
  ]);

const waitUntil = <T>(check: () => T | Promise<T>) =>
  vi.waitFor(check, { timeout: 10_000, interval: 20 });

const clearPush = async () => {
  await pool.query("DELETE FROM push_events");
  await pool.query("DELETE FROM push_deliveries");
  await pool.query("DELETE FROM push_devices");
  await pool.query("DELETE FROM push_configs");
};
beforeEach(() => {
  firebase.reset();
  firebase.trust(account);
});
afterEach(clearPush);

const save = async (
  settings: Record<string, unknown> = {},
  key?: Caller,
): Promise<any> =>
  ok(key ?? (await fixture.key("alpha")), "PUT", base, {
    service_account: account.json,
    ...settings,
  });

const client = async (
  token: string,
  path: string,
  body: Record<string, unknown>,
) => {
  const response = await fetch(fixture.gateway.httpUrl + path, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};

const register = (session: string, token: string, platform = "android") =>
  client(session, "/push/devices", { token, platform });

// Two members of a new Channel; the reader has one Android device.
const conversation = async () => {
  const id = randomUUID().slice(0, 8);
  const reader = `reader-${id}`;
  const sender = `sender-${id}`;
  await fixture.user("alpha", reader, "Ravi");
  await fixture.user("alpha", sender, "Asha");
  const channel = await fixture.channel("alpha", [reader, sender]);
  const session = await generateTestJWT(reader, "alpha");
  const device = `device-${id}`;
  expect((await register(session, device)).status).toBe(200);
  return {
    reader,
    sender,
    channel,
    session,
    device,
    say: (content: string) => fixture.send("alpha", sender, channel, content),
    async sendAs(user: string, body: Record<string, unknown>) {
      const token = await generateTestJWT(user, "alpha");
      const sent = await client(token, `/channels/${channel}/messages`, {
        client_msg_id: randomUUID(),
        ...body,
      });
      expect(sent.status, JSON.stringify(sent.body)).toBe(201);
      return sent.body as { id: number };
    },
  };
};

const messageIds = (device: string) =>
  firebase.to(device).map((push) => push.kithwire["message_id"]);

// A Message everyone is told of, sent after ones that nobody should be: once
// it has arrived and nothing is left to do, the others are not coming.
const settle = async (device: string, last: { id: number }) => {
  await waitUntil(() => expect(messageIds(device)).toContain(last.id));
  await waitUntil(async () => {
    const { rows } = await pool.query(
      "SELECT (SELECT count(*) FROM push_events)::int + (SELECT count(*) FROM push_deliveries)::int AS left",
    );
    expect(rows[0].left).toBe(0);
  });
};

describe("sending", () => {
  it("tells a member with no open socket of a new Message, on every device, and never the sender", async () => {
    await save({ include_content: true });
    const { reader, sender, channel, session, device, say } =
      await conversation();
    await register(session, `${device}-ios`, "ios");
    await register(await generateTestJWT(sender, "alpha"), `${device}-sender`);
    const message = await say("See you at five");
    await settle(device, message);
    await settle(`${device}-ios`, message);

    expect(firebase.sent).toHaveLength(2);
    const [push] = firebase.to(device);
    expect(push!.project).toBe("demo-project");
    expect(push!.message.notification).toBeUndefined();
    expect(push!.kithwire).toEqual({
      type: "message.new",
      application_id: "alpha",
      user_id: reader,
      channel_id: channel,
      message_id: message.id,
      sender_id: sender,
      title: "Asha",
      body: "See you at five",
    });
    expect(firebase.to(`${device}-ios`)[0]!.message.notification).toEqual({
      title: "Asha",
      body: "See you at five",
    });
    const { config } = await ok(await fixture.key("alpha"), "GET", base);
    expect(config.last_sent_at).not.toBeNull();
    expect(config.last_error).toBeNull();
    // One access token serves every push.
    expect(firebase.tokensIssued).toBeLessThanOrEqual(2);
  });

  it("sends no text and no names unless the Application asks for content", async () => {
    await save();
    const { device, say } = await conversation();
    await settle(device, await say("a private matter"));
    const sent = JSON.stringify(firebase.sent);
    expect(sent).not.toContain("private matter");
    expect(sent).not.toContain("Asha");
    expect(firebase.sent[0]!.kithwire).toMatchObject({
      title: "New message",
      body: "",
    });
  });

  it("does not push to a member who is connected, and does once they are gone", async () => {
    await save();
    const { session, device, say } = await conversation();
    const socket = await createTestClient(fixture.gateway.wsUrl, session);
    await waitForMessage(socket, "connection.established");
    await say("while connected");
    await waitUntil(async () => {
      const { rows } = await pool.query(
        "SELECT (SELECT count(*) FROM message_outbox)::int + (SELECT count(*) FROM push_events)::int AS left",
      );
      expect(rows[0].left).toBe(0);
    });
    const closed = new Promise((resolve) => socket.once("close", resolve));
    socket.close();
    await closed;
    // The gateway notices the close on its own time.
    const last = await waitUntil(async () => {
      const sent = await say("after leaving");
      await vi.waitFor(() => expect(messageIds(device)).toContain(sent.id), {
        timeout: 1000,
      });
      return sent;
    });
    await settle(device, last);
    const { rows } = await pool.query(
      "SELECT id::int FROM messages WHERE content = 'while connected'",
    );
    expect(messageIds(device)).not.toContain(rows[0].id);
  });

  it("respects who a Message is for: `push` false, `visible_to`, and a member who left", async () => {
    await save();
    const { reader, sender, channel, device, sendAs, say } =
      await conversation();
    const silent = await sendAs(sender, {
      content: "welcome",
      metadata: { push: false },
    });
    const hidden = await sendAs(sender, {
      content: "not for you",
      metadata: { visible_to: [sender] },
    });
    const shown = await sendAs(sender, {
      content: "for you",
      metadata: { visible_to: [reader] },
    });
    await settle(device, shown);
    expect(messageIds(device)).toEqual([shown.id]);
    expect(messageIds(device)).not.toContain(silent.id);
    expect(messageIds(device)).not.toContain(hidden.id);

    const other = `other-${reader}`;
    await fixture.user("alpha", other);
    await pool.query(
      "INSERT INTO channel_participants (application_id,channel_id,user_id,role) VALUES ('alpha',$1,$2,'member')",
      [channel, other],
    );
    await register(await generateTestJWT(other, "alpha"), `${device}-other`);
    await pool.query(
      "UPDATE channel_participants SET left_at = NOW() WHERE channel_id = $1 AND user_id = $2",
      [channel, reader],
    );
    const later = await say("the reader has left");
    await settle(`${device}-other`, later);
    expect(messageIds(device)).toEqual([shown.id]);
  });

  it("tries again after an outage, once Firebase says it may", async () => {
    await save();
    const { device, say } = await conversation();
    firebase.respond((_, index) => (index === 0 ? { status: 503 } : undefined));
    const message = await say("hold on");
    const { rows } = await waitUntil(async () => {
      const waiting = await pool.query(
        "SELECT id, attempts, next_attempt_at - NOW() > interval '1 second' AS later FROM push_deliveries WHERE claim_token IS NULL AND attempts = 1",
      );
      expect(waiting.rows).toHaveLength(1);
      return waiting;
    });
    expect(rows[0].later).toBe(true);
    const { config } = await ok(await fixture.key("alpha"), "GET", base);
    expect(config.last_error).toBe("unavailable");
    await pool.query("UPDATE push_deliveries SET next_attempt_at = NOW()");
    await settle(device, message);
    expect(firebase.attempts).toBe(2);
    expect(
      (await ok(await fixture.key("alpha"), "GET", base)).config.last_error,
    ).toBeNull();
  });

  it.each([
    ["UNREGISTERED", { status: 404, code: "UNREGISTERED" }],
    [
      "a malformed token",
      { status: 400, code: "INVALID_ARGUMENT", field: "message.token" },
    ],
  ])("forgets a device Firebase no longer knows: %s", async (_, refusal) => {
    await save();
    const { device, say } = await conversation();
    firebase.respond(() => refusal);
    await say("anyone there?");
    await waitUntil(async () => {
      const { rowCount } = await pool.query(
        "SELECT 1 FROM push_devices WHERE token = $1",
        [device],
      );
      expect(rowCount).toBe(0);
    });
    // A removed app is not a fault of the configuration.
    expect(
      (await ok(await fixture.key("alpha"), "GET", base)).config.last_error,
    ).toBeNull();
  });

  it("keeps the device when Firebase refuses the message itself", async () => {
    await save();
    const { device, say } = await conversation();
    firebase.respond(() => ({
      status: 400,
      code: "INVALID_ARGUMENT",
      field: "message.android",
    }));
    await say("malformed");
    await waitUntil(async () => {
      const { config, devices } = await ok(
        await fixture.key("alpha"),
        "GET",
        base,
      );
      expect(config.last_error).toBe("rejected");
      expect(devices).toBe(1);
    });
    expect(device).toBeTruthy();
    const { rowCount } = await pool.query("SELECT 1 FROM push_deliveries");
    expect(rowCount).toBe(0);
  });

  it("stops at once for a Message that was read or deleted while it waited", async () => {
    await save();
    const { reader, channel, device, session, sender, say } =
      await conversation();
    firebase.respond(() => ({ status: 503 }));
    const read = await say("read elsewhere");
    const deleted = await say("taken back");
    await waitUntil(async () => {
      const { rows } = await pool.query(
        "SELECT count(*)::int AS n FROM push_deliveries WHERE claim_token IS NULL AND attempts = 1",
      );
      expect(rows[0].n).toBe(2);
    });
    expect(
      (
        await client(session, `/channels/${channel}/read`, {
          last_read_msg_id: read.id,
        })
      ).status,
    ).toBe(200);
    const removed = await fetch(
      `${fixture.gateway.httpUrl}/channels/${channel}/messages/${deleted.id}`,
      {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${await generateTestJWT(sender, "alpha")}`,
        },
      },
    );
    expect(removed.status).toBeLessThan(300);
    firebase.respond(() => undefined);
    await pool.query("UPDATE push_deliveries SET next_attempt_at = NOW()");
    const last = await say("still here?");
    await waitUntil(() => expect(messageIds(device)).toEqual([last.id]));
    expect(reader).toBeTruthy();
  });

  it("sends nothing while push is off, and nothing that waited when it is turned on again", async () => {
    await save();
    const { device, say } = await conversation();
    firebase.respond(() => ({ status: 503 }));
    await say("waiting");
    await waitUntil(() => expect(firebase.attempts).toBe(1));
    const key = await fixture.key("alpha");
    await ok(key, "PUT", base, { enabled: false });
    expect((await pool.query("SELECT 1 FROM push_deliveries")).rowCount).toBe(
      0,
    );
    firebase.respond(() => undefined);
    const quiet = await say("while off");
    await fixture.activityOf(
      (
        await pool.query("SELECT channel_id FROM messages WHERE id = $1", [
          quiet.id,
        ])
      ).rows[0].channel_id,
      quiet.created_at,
    );
    await ok(key, "PUT", base, { enabled: true });
    const last = await say("on again");
    await settle(device, last);
    expect(messageIds(device)).toEqual([last.id]);
  });

  it("uses replaced credentials from the next push on", async () => {
    await save();
    const { device, say } = await conversation();
    await settle(device, await say("first"));
    const next = serviceAccount("other-project");
    firebase.trust(next);
    await ok(await fixture.key("alpha"), "PUT", base, {
      service_account: next.json,
    });
    await settle(device, await say("second"));
    expect(firebase.to(device).map((push) => push.project)).toEqual([
      "demo-project",
      "other-project",
    ]);
  });
});

describe("devices", () => {
  it("belong to the User who registered the token last", async () => {
    await save();
    const first = await conversation();
    const second = await conversation();
    // The second User signs in on the first one's phone.
    await register(second.session, first.device);
    await first.say("for the first");
    const message = await second.say("for the second");
    await settle(first.device, message);
    await waitUntil(() =>
      expect(messageIds(second.device)).toEqual([message.id]),
    );
    expect(firebase.to(first.device).map((p) => p.kithwire["user_id"])).toEqual(
      [second.reader],
    );
    // And the first cannot take it off the second.
    await client(first.session, "/push/devices/unregister", {
      token: first.device,
    });
    const { rows } = await pool.query(
      "SELECT user_id FROM push_devices WHERE token = $1",
      [first.device],
    );
    expect(rows).toEqual([{ user_id: second.reader }]);
  });

  it("are pushed to no more once unregistered, or once their session is revoked", async () => {
    await save();
    const { reader, session, device, say } = await conversation();
    const other = await generateTestJWT(reader, "alpha");
    await register(other, `${device}-kept`);
    const third = await generateTestJWT(reader, "alpha");
    await register(third, `${device}-revoked`);
    expect(
      (await client(session, "/push/devices/unregister", { token: device }))
        .status,
    ).toBe(200);
    const revoked = JSON.parse(
      Buffer.from(third.split(".")[1]!, "base64url").toString(),
    );
    await pool.query(
      "UPDATE sessions SET revoked_at = NOW() WHERE application_id = 'alpha' AND user_id = $1 AND id = ANY($2)",
      [
        reader,
        Object.values(revoked).filter((v) => /^[0-9a-f-]{36}$/.test(String(v))),
      ],
    );
    await settle(`${device}-kept`, await say("one device left"));
    expect(firebase.sent).toHaveLength(1);
  });

  it("are the caller's newest twenty", async () => {
    const { reader, session } = await conversation();
    for (let n = 0; n < 21; n++) await register(session, `many-${reader}-${n}`);
    const { rows } = await pool.query(
      "SELECT token FROM push_devices WHERE user_id = $1 ORDER BY registered_at",
      [reader],
    );
    expect(rows).toHaveLength(20);
    expect(rows[0].token).toBe(`many-${reader}-1`);
  });

  it("refuse a token no device has, and a caller without a session", async () => {
    const { session } = await conversation();
    for (const token of ["", "has space", "ünicode", "x".repeat(2049)])
      expect((await register(session, token)).status, token).toBe(400);
    expect((await register(session, "ok", "windows")).status).toBe(400);
    expect((await register("nobody", "ok")).status).toBe(401);
  });

  it("limit how often a User changes them", async () => {
    const { session } = await conversation();
    let refused = 0;
    for (let n = 0; n < 40; n++)
      if ((await register(session, "same")).status === 429) refused++;
    expect(refused).toBeGreaterThan(0);
  });
});

describe("the Admin API", () => {
  it("saves, shows, changes and deletes the configuration, and never answers the key", async () => {
    const operator = await manager();
    expect(await ok(operator, "GET", base)).toEqual({
      config: null,
      devices: 0,
    });
    const saved = await save({}, operator);
    expect(saved).toEqual({
      devices: 0,
      config: {
        project_id: "demo-project",
        client_email: account.file.client_email,
        enabled: true,
        include_content: false,
        updated_by: `operator:${operator.id}`,
        created_at: expect.any(String),
        updated_at: expect.any(String),
        last_sent_at: null,
        last_error: null,
        last_error_at: null,
      },
    });
    const off = await ok(operator, "PUT", base, { enabled: false });
    expect(off.config).toMatchObject({
      project_id: "demo-project",
      enabled: false,
    });
    const { rows } = await pool.query(
      "SELECT row_to_json(c)::text AS stored FROM push_configs c",
    );
    const keyLine = account.privateKey.split("\n")[1]!;
    expect(rows[0].stored).not.toContain(keyLine);
    expect((await call(operator, "DELETE", base)).status).toBe(204);
    expect((await call(operator, "DELETE", base)).status).toBe(404);
    expect((await ok(operator, "GET", base)).config).toBeNull();

    const audited = await waitUntil(async () => {
      const found = await pool.query(
        "SELECT target FROM audit_events WHERE application_id = 'alpha' AND action = 'push.manage' AND actor_id = $1 ORDER BY id",
        [operator.id],
      );
      expect(found.rows).toHaveLength(4);
      return found.rows;
    });
    expect(audited[0].target).toMatchObject({
      project_id: "demo-project",
      service_account: "saved",
      enabled: "true",
    });
    expect(audited[1].target).toMatchObject({
      service_account: "kept",
      enabled: "false",
    });
    expect(JSON.stringify(audited)).not.toContain(keyLine);
  });

  it("asks for a service account first, and says what is wrong with one", async () => {
    const operator = await manager();
    const none = await call(operator, "PUT", base, { enabled: true });
    expect(none).toMatchObject({
      status: 400,
      body: { error: expect.stringContaining("service_account") },
    });
    const wrong = await call(operator, "PUT", base, {
      service_account: JSON.stringify({ project_info: {} }),
    });
    expect(wrong).toMatchObject({
      status: 400,
      body: { error: expect.stringContaining("google-services.json") },
    });
    expect((await call(operator, "PUT", base, {})).status).toBe(400);
  });

  it("lets only a caller that may read Messages have their content sent", async () => {
    const plain = await manager();
    const reader = await manager(true);
    const refused = await call(plain, "PUT", base, {
      service_account: account.json,
      include_content: true,
    });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toContain("messages.read");
    await save({ include_content: true }, reader);
    // Nor may the plain manager send that content through a project of
    // their own, or turn it on again; stopping it is always allowed.
    const own = serviceAccount("own-project");
    for (const change of [
      { service_account: own.json },
      { enabled: true },
      { enabled: false, service_account: own.json },
    ])
      expect((await call(plain, "PUT", base, change)).status).toBe(403);
    expect(
      (await ok(plain, "PUT", base, { enabled: false })).config,
    ).toMatchObject({ enabled: false, project_id: "demo-project" });
    expect(
      (
        await ok(plain, "PUT", base, {
          include_content: false,
          service_account: own.json,
        })
      ).config,
    ).toMatchObject({ include_content: false, project_id: "own-project" });
  });

  it("is a manager's, or a key's with push.manage, for its own Application", async () => {
    const moderator = await fixture.operator([
      { application_id: "alpha", role: "moderator", content_read: true },
    ]);
    const without = await fixture.key("alpha", ["users.read"]);
    const other = await fixture.key("beta");
    for (const caller of [moderator, without, other])
      for (const [method, path] of [
        ["GET", base],
        ["DELETE", base],
      ] as const)
        expect((await call(caller, method, path)).status).toBeGreaterThan(400);
    const granted = await fixture.key("alpha", ["push.manage"]);
    expect((await ok(granted, "GET", base)).config).toBeNull();
  });

  it("tests the credentials on each of a User's devices, and says what Firebase answered", async () => {
    const operator = await manager();
    const { reader, session, device } = await conversation();
    expect(
      (await call(operator, "POST", `${base}/test`, { user_id: reader }))
        .status,
    ).toBe(404);
    await save({}, operator);
    await register(session, `${device}-gone`, "ios");
    firebase.respond((push) =>
      push.message.token === `${device}-gone`
        ? { status: 404, code: "UNREGISTERED" }
        : undefined,
    );
    const tested = await ok(operator, "POST", `${base}/test`, {
      user_id: reader,
    });
    expect(tested).toEqual({
      devices: [
        { platform: "ios", error: "unregistered" },
        { platform: "android", error: null },
      ],
    });
    expect(firebase.to(device)[0]!.kithwire).toMatchObject({
      type: "test",
      user_id: reader,
    });
    // The forgotten device is not tried again.
    expect(
      await ok(operator, "POST", `${base}/test`, { user_id: reader }),
    ).toEqual({ devices: [{ platform: "android", error: null }] });

    // A service account that Google does not know.
    await ok(operator, "PUT", base, {
      service_account: serviceAccount("unknown-project").json,
    });
    expect(
      await ok(operator, "POST", `${base}/test`, { user_id: reader }),
    ).toEqual({
      devices: [{ platform: "android", error: "credentials_refused" }],
    });
    expect((await ok(operator, "GET", base)).config.last_error).toBe(
      "credentials_refused",
    );
    expect(
      await ok(operator, "POST", `${base}/test`, { user_id: "nobody" }),
    ).toEqual({ devices: [] });
  });

  it("says when the credentials' signing key is gone", async () => {
    const operator = await manager();
    const { reader } = await conversation();
    await save({}, operator);
    const lost = sealPushCredential(
      compileSigningKeys({
        active: "lost",
        keys: { lost: "0f".repeat(32) },
      }),
      "alpha",
      account.privateKey,
    );
    await pool.query(
      "UPDATE push_configs SET credential_kid = $1, credential_sealed = $2",
      [lost.kid, lost.sealed],
    );
    expect(
      await ok(operator, "POST", `${base}/test`, { user_id: reader }),
    ).toEqual({
      devices: [{ platform: "android", error: "credentials_unavailable" }],
    });
  });
});
