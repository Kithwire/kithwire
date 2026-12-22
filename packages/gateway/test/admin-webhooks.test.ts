import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { adminHeaders, adminPath, provisionApiKey } from "./helpers/admin-auth";
import { type Caller, useConsoleFixture } from "./helpers/admin-console";
import { startTestGateway } from "./helpers/gateway";
import {
  startWebhookReceiver,
  verifiesSignature,
} from "./helpers/webhook-receiver";

// The Admin API's webhook endpoints: who may manage them, who may send
// Message content to a URL, where a URL may point, and what is audited
//.
const fixture = useConsoleFixture();
const { call, ok } = fixture;
const base = adminPath("alpha", "/webhooks");
const URL_A = "https://hooks.example.test/kithwire";

afterEach(async () => {
  await fixture.pool.query("DELETE FROM webhook_endpoints");
  await fixture.pool.query("DELETE FROM webhook_deliveries");
  await fixture.pool.query("DELETE FROM webhook_events");
});

const manager = (contentRead = false) =>
  fixture.operator([
    { application_id: "alpha", role: "manager", content_read: contentRead },
  ]);

const ENDPOINT_KEYS = [
  "created_at",
  "created_by",
  "description",
  "enabled",
  "events",
  "id",
  "include_content",
  "secret_rolled_at",
  "updated_at",
  "url",
];

// Dead-lettered deliveries of an endpoint, as the worker leaves them.
const record = async (endpointId: string, count: number) => {
  const ids: Array<number> = [];
  for (let n = 0; n < count; n++) {
    const { rows } = await fixture.pool.query(
      `INSERT INTO webhook_deliveries (endpoint_id, application_id, event_id, event_type, channel_id, data, event_at, status, attempts, last_attempt_at, response_status, last_error, completed_at)
       VALUES ($1, 'alpha', gen_random_uuid(), 'message.new', $2, $3, NOW(), 'dead', 12, NOW(), 500, 'http_status', NOW()) RETURNING id`,
      [
        endpointId,
        randomUUID(),
        { message: { id: n, content: "never listed" } },
      ],
    );
    ids.push(Number(rows[0].id));
  }
  return ids;
};

describe("managing endpoints", () => {
  it("creates, lists, reads, changes, rolls and deletes an endpoint; the secret is answered at creation and on roll only", async () => {
    const operator = await manager();
    const created = await call(operator, "POST", base, {
      url: URL_A,
      // Stored once each, in the event list's order.
      events: ["participant.left", "message.new", "message.new"],
      description: "Push backend",
    });
    expect(created.status).toBe(201);
    expect(Object.keys(created.body).sort()).toEqual(
      [...ENDPOINT_KEYS, "secret"].sort(),
    );
    expect(created.body).toMatchObject({
      url: URL_A,
      events: ["message.new", "participant.left"],
      description: "Push backend",
      enabled: true,
      include_content: false,
      created_by: `operator:${operator.id}`,
    });
    expect(created.body.secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    const path = `${base}/${created.body.id}`;

    const listed = await ok(operator, "GET", base);
    expect(listed.next_cursor).toBeNull();
    expect(listed.items).toHaveLength(1);
    expect(Object.keys(listed.items[0]).sort()).toEqual(ENDPOINT_KEYS);
    const read = await ok(operator, "GET", path);
    expect(read).toEqual(listed.items[0]);
    // The secret is nowhere but in the answers that hand it over: not in a
    // read, and not in the database as text.
    expect(JSON.stringify([listed, read])).not.toContain("whsec_");
    const { rows } = await fixture.pool.query(
      "SELECT row_to_json(e)::text AS stored FROM webhook_endpoints e",
    );
    expect(rows[0].stored).not.toContain(created.body.secret.slice(6));

    const changed = await ok(operator, "PATCH", path, {
      url: "https://hooks.example.test/v2",
      events: ["card.actioned"],
      enabled: false,
    });
    expect(changed).toMatchObject({
      url: "https://hooks.example.test/v2",
      events: ["card.actioned"],
      enabled: false,
      description: "Push backend",
    });

    const rolled = await ok(operator, "POST", `${path}/roll-secret`);
    expect(rolled.secret).toMatch(/^whsec_/);
    expect(rolled.secret).not.toBe(created.body.secret);
    expect(Date.parse(rolled.secret_rolled_at)).toBeGreaterThanOrEqual(
      Date.parse(created.body.secret_rolled_at),
    );

    expect((await call(operator, "DELETE", path)).status).toBe(204);
    expect((await call(operator, "GET", path)).status).toBe(404);
    expect((await ok(operator, "GET", base)).items).toEqual([]);
  });

  it("signs with the rolled secret from the next delivery on", async () => {
    const hook = await startWebhookReceiver();
    try {
      const key = await fixture.key("alpha");
      const created = await ok(key, "POST", base, {
        url: hook.url,
        events: ["participant.joined"],
      });
      const rolled = await ok(key, "POST", `${base}/${created.id}/roll-secret`);
      await fixture.user("alpha", "rolled");
      await fixture.channel("alpha", ["rolled"]);
      await vi.waitFor(() => expect(hook.requests).toHaveLength(1), {
        timeout: 10_000,
      });
      const [request] = hook.requests;
      const signature = request!.headers["x-kithwire-signature"] as string;
      const now = Math.floor(Date.now() / 1000);
      expect(
        verifiesSignature(rolled.secret, signature, request!.body, now),
      ).toBe(true);
      expect(
        verifiesSignature(created.secret, signature, request!.body, now),
      ).toBe(false);
    } finally {
      await hook.close();
    }
  });

  // Review of PR #94, finding 8: the secret was sealed for the id as the
  // path spelled it, and opened for the id as Postgres prints it.
  it("rolls, and then delivers, for an endpoint addressed in capital letters", async () => {
    const hook = await startWebhookReceiver();
    try {
      const key = await fixture.key("alpha");
      const created = await ok(key, "POST", base, {
        url: hook.url,
        events: ["participant.joined"],
      });
      const shouted = created.id.toUpperCase();
      const rolled = await ok(key, "POST", `${base}/${shouted}/roll-secret`);
      expect(rolled.id).toBe(created.id);
      // Every other path takes the same spelling for the same endpoint.
      expect((await ok(key, "GET", `${base}/${shouted}`)).id).toBe(created.id);
      expect(
        (await ok(key, "PATCH", `${base}/${shouted}`, { description: "x" })).id,
      ).toBe(created.id);
      expect(
        (await ok(key, "GET", `${base}/${shouted}/deliveries`)).items,
      ).toEqual([]);

      await fixture.user("alpha", "shouted");
      await fixture.channel("alpha", ["shouted"]);
      await vi.waitFor(() => expect(hook.requests).toHaveLength(1), {
        timeout: 10_000,
      });
      const [request] = hook.requests;
      expect(
        verifiesSignature(
          rolled.secret,
          request!.headers["x-kithwire-signature"] as string,
          request!.body,
          Math.floor(Date.now() / 1000),
        ),
      ).toBe(true);
    } finally {
      await hook.close();
    }
  });

  // Finding 10: the count and the insert were one statement with one
  // snapshot, so overlapping creations each saw room.
  it("never exceeds twenty endpoints, however many creations overlap", async () => {
    const operator = await manager();
    const body = { url: URL_A, events: ["message.new"] };
    for (let n = 0; n < 18; n++) await ok(operator, "POST", base, body);

    // Ten creations held at the table, so that they run on top of each
    // other when it is let go: every write connection of the gateway (6)
    // is waiting, on this lock or behind the creation that waits on it.
    const holder = await fixture.pool.connect();
    let answers: Array<Awaited<ReturnType<typeof call>>>;
    try {
      await holder.query("BEGIN");
      await holder.query(
        "LOCK TABLE webhook_endpoints IN SHARE ROW EXCLUSIVE MODE",
      );
      const creating = Array.from({ length: 10 }, () =>
        call(operator, "POST", base, body),
      );
      await vi.waitFor(
        async () => {
          const { rows } = await fixture.pool.query(
            "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
          );
          expect(rows[0].n).toBeGreaterThanOrEqual(6);
        },
        { timeout: 10_000, interval: 20 },
      );
      await holder.query("COMMIT");
      answers = await Promise.all(creating);
    } finally {
      await holder.query("ROLLBACK").catch(() => {});
      holder.release();
    }

    expect(answers.map((answer) => answer.status).sort()).toEqual([
      201, 201, 400, 400, 400, 400, 400, 400, 400, 400,
    ]);
    const { rows } = await fixture.pool.query(
      "SELECT count(*)::int AS n FROM webhook_endpoints WHERE application_id = 'alpha'",
    );
    expect(rows[0].n).toBe(20);
    expect((await ok(operator, "GET", base)).items).toHaveLength(20);
  });

  it("lists every endpoint an Application has, also one past the limit", async () => {
    const operator = await manager();
    // More than the limit, as only a direct write can leave them: the
    // dispatcher sends to each, so none may be hidden.
    await fixture.pool.query(
      `INSERT INTO webhook_endpoints (application_id, url, events, secret_kid, secret_sealed)
       SELECT 'alpha', 'https://hooks.example.test/' || n, ARRAY['message.new'], 'k', 's'
       FROM generate_series(1, 23) AS n`,
    );
    const listed = await ok(operator, "GET", base);
    expect(listed.items).toHaveLength(23);
    expect(listed.next_cursor).toBeNull();
  });

  it("refuses bodies outside the contract and more than 20 endpoints", async () => {
    const operator = await manager();
    for (const body of [
      { url: URL_A },
      { url: URL_A, events: [] },
      { url: URL_A, events: ["message.read"] },
      { events: ["message.new"] },
      { url: "", events: ["message.new"] },
      { url: URL_A, events: ["message.new"], description: "d".repeat(201) },
      { url: URL_A, events: ["message.new"], secret: "whsec_mine" },
    ])
      expect(
        (await call(operator, "POST", base, body)).status,
        JSON.stringify(body),
      ).toBe(400);
    for (let n = 0; n < 20; n++)
      await ok(operator, "POST", base, { url: URL_A, events: ["message.new"] });
    const over = await call(operator, "POST", base, {
      url: URL_A,
      events: ["message.new"],
    });
    expect(over.status).toBe(400);
    expect(over.body.error).toContain("at most 20");
    // Another Application has its own twenty.
    const betaKey = await fixture.key("beta");
    await ok(betaKey, "POST", adminPath("beta", "/webhooks"), {
      url: URL_A,
      events: ["message.new"],
    });
  });
});

describe("authority", () => {
  it("takes webhooks.manage: a manager and a key granted it, not a moderator, a viewer or another key", async () => {
    const granted = await fixture.key("alpha", ["webhooks.manage"]);
    const created = await ok(granted, "POST", base, {
      url: URL_A,
      events: ["message.new"],
    });
    expect(created.created_by).toBe(`api_key:${granted.id}`);
    const path = `${base}/${created.id}`;
    const refused: ReadonlyArray<Caller> = [
      await fixture.operator([{ application_id: "alpha", role: "moderator" }]),
      await fixture.operator([
        { application_id: "alpha", role: "viewer", content_read: true },
      ]),
      await fixture.operator([{ application_id: "beta", role: "manager" }]),
      await fixture.key("alpha", ["application.write", "messages.read"]),
    ];
    for (const caller of refused)
      for (const [method, target, body] of [
        ["GET", base],
        ["POST", base, { url: URL_A, events: ["message.new"] }],
        ["GET", path],
        ["PATCH", path, { enabled: false }],
        ["POST", `${path}/roll-secret`],
        ["GET", `${path}/deliveries`],
        ["POST", `${path}/deliveries/1/redeliver`],
        ["DELETE", path],
      ] as const)
        expect(
          (await call(caller, method, target, body)).status,
          `${method} ${target}`,
        ).toBe(403);
    expect((await ok(granted, "GET", path)).enabled).toBe(true);
    // The Deployment owner holds every action.
    expect(
      (await ok(await fixture.operator([], true), "GET", base)).items,
    ).toHaveLength(1);
  });

  it("lets nobody without Content-read authority send Message content to a URL", async () => {
    const plain = await manager();
    const reader = await manager(true);
    const keyWithout = await fixture.key("alpha", ["webhooks.manage"]);
    const keyWith = await fixture.key("alpha", [
      "webhooks.manage",
      "messages.read",
    ]);
    const body = { url: URL_A, events: ["message.new"] };

    // Creating an endpoint with content, or turning content on.
    for (const caller of [plain, keyWithout]) {
      const refused = await call(caller, "POST", base, {
        ...body,
        include_content: true,
      });
      expect(refused.status).toBe(403);
      expect(refused.body.error).toContain("messages.read");
      const own = await ok(caller, "POST", base, body);
      expect(own.include_content).toBe(false);
      expect(
        (
          await call(caller, "PATCH", `${base}/${own.id}`, {
            include_content: true,
          })
        ).status,
      ).toBe(403);
    }
    expect(
      (
        await fixture.pool.query(
          "SELECT count(*)::int AS n FROM webhook_endpoints WHERE include_content",
        )
      ).rows[0].n,
    ).toBe(0);

    // With Content-read authority it is allowed.
    const withContent = await ok(reader, "POST", base, {
      ...body,
      include_content: true,
    });
    expect(withContent.include_content).toBe(true);
    expect(
      (await ok(keyWith, "POST", base, { ...body, include_content: true }))
        .include_content,
    ).toBe(true);

    // An endpoint that sends content is not to be pointed elsewhere, widened
    // or re-keyed by someone who may not read the content...
    const path = `${base}/${withContent.id}`;
    for (const change of [
      { url: "https://elsewhere.example.test/collect" },
      { events: ["message.new", "message.updated"] },
      { description: "mine now" },
      { enabled: true },
      { enabled: false, url: "https://elsewhere.example.test/collect" },
    ])
      expect(
        (await call(plain, "PATCH", path, change)).status,
        JSON.stringify(change),
      ).toBe(403);
    expect((await ok(reader, "GET", path)).url).toBe(URL_A);
    // ...but anyone who manages webhooks may stop it, or turn content off.
    expect((await ok(plain, "PATCH", path, { enabled: false })).enabled).toBe(
      false,
    );
    expect(
      (
        await ok(plain, "PATCH", path, {
          include_content: false,
          url: "https://elsewhere.example.test/routing-only",
        })
      ).include_content,
    ).toBe(false);
  });

  it("audits a redelivery with the endpoint as it was when the delivery was queued again", async () => {
    const operator = await manager();
    const created = await ok(operator, "POST", base, {
      url: URL_A,
      events: ["message.new"],
    });
    const [deliveryId] = await record(created.id, 1);

    // A URL change is being saved while the redelivery runs.
    const moving = await fixture.pool.connect();
    try {
      await moving.query("BEGIN");
      await moving.query(
        "UPDATE webhook_endpoints SET url = 'https://moved.example.test/kithwire', generation = generation + 1 WHERE id = $1",
        [created.id],
      );
      const redelivery = call(
        operator,
        "POST",
        `${base}/${created.id}/deliveries/${deliveryId}/redeliver`,
      );
      // Either the redelivery waits for the change, or it is already done.
      let answered = false;
      void redelivery.then(() => {
        answered = true;
      });
      await vi.waitFor(async () => {
        if (answered) return;
        const { rows } = await fixture.pool.query(
          "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        );
        expect(rows[0].waiting).toBeGreaterThan(0);
      });
      await moving.query("COMMIT");
      expect((await redelivery).status).toBe(200);
    } finally {
      moving.release();
    }

    // The delivery leaves for the moved URL: the audit row says so.
    const row = await vi.waitFor(async () => {
      const { rows } = await fixture.pool.query(
        "SELECT target FROM audit_events WHERE application_id = 'alpha' AND action = 'webhooks.manage' AND actor_id = $1 AND target->>'delivery_id' = $2",
        [operator.id, String(deliveryId)],
      );
      expect(rows).toHaveLength(1);
      return rows[0];
    });
    expect(row.target).toMatchObject({
      webhook_id: created.id,
      destination: "moved.example.test",
    });
  });

  it("audits every endpoint change with its host and whether content flows, never the secret", async () => {
    const reader = await manager(true);
    const plain = await manager();
    const created = await ok(reader, "POST", base, {
      url: "https://hooks.example.test/kithwire?token=receiver-token",
      events: ["message.new"],
      include_content: true,
    });
    const path = `${base}/${created.id}`;
    await ok(reader, "PATCH", path, { enabled: false });
    await call(plain, "PATCH", path, { url: "https://evil.example.test/x" });
    const rolled = await ok(reader, "POST", `${path}/roll-secret`);
    const [deliveryId] = await record(created.id, 1);
    const redelivered = await ok(
      reader,
      "POST",
      `${path}/deliveries/${deliveryId}/redeliver`,
    );
    await call(reader, "DELETE", path);

    const rows = await vi.waitFor(async () => {
      const result = await fixture.pool.query(
        "SELECT actor_id, action, decision, target FROM audit_events WHERE application_id = 'alpha' AND action = 'webhooks.manage' AND actor_id = ANY($1) ORDER BY id",
        [[reader.id, plain.id]],
      );
      expect(result.rows).toHaveLength(6);
      return result.rows;
    });
    expect(
      rows.map((row) => [row.target.method, row.decision, row.actor_id]),
    ).toEqual([
      ["POST", "allow", reader.id],
      ["PATCH", "allow", reader.id],
      ["PATCH", "deny", plain.id],
      ["POST", "allow", reader.id],
      ["POST", "allow", reader.id],
      ["DELETE", "allow", reader.id],
    ]);
    // Create, change, roll, redeliver and delete each say which endpoint,
    // where it sends and whether content flows: after the delete, the audit
    // row is the only record of the destination.
    const endpointAsLeft = {
      webhook_id: created.id,
      destination: "hooks.example.test",
      include_content: "true",
      enabled: "false",
    };
    for (const index of [1, 3, 4, 5])
      expect(rows[index].target, `row ${index}`).toMatchObject(endpointAsLeft);
    expect(rows[4].target).toMatchObject({
      delivery_id: String(deliveryId),
      event_id: redelivered.event_id,
    });
    expect(rows[0].target).toMatchObject({
      path: base,
      webhook_id: created.id,
      destination: "hooks.example.test",
      include_content: "true",
      enabled: "true",
    });
    expect(rows[1].target).toMatchObject({
      webhook_id: created.id,
      include_content: "true",
      enabled: "false",
    });
    const audited = JSON.stringify(rows);
    expect(audited).not.toContain(created.secret);
    expect(audited).not.toContain(rolled.secret);
    expect(audited).not.toContain("receiver-token");
  });
});

describe("destinations", () => {
  it("are refused when they are not https, or point at a loopback, private, link-local or metadata address", async () => {
    // A deployment as production runs it: private networks not allowed.
    const gateway = await startTestGateway({
      webhookAllowPrivateNetworks: false,
      webhookRequireHttps: true,
    });
    try {
      const { secret } = await provisionApiKey("alpha");
      const create = async (url: string) => {
        const response = await fetch(gateway.httpUrl + base, {
          method: "POST",
          headers: adminHeaders(secret),
          body: JSON.stringify({ url, events: ["message.new"] }),
        });
        return { status: response.status, body: await response.json() };
      };
      for (const url of [
        "http://hooks.example.test/kithwire",
        "https://127.0.0.1/hook",
        "https://127.1/hook",
        "https://2130706433/hook",
        "https://0x7f000001/hook",
        "https://localhost/hook",
        "https://api.localhost/hook",
        "https://10.0.0.5/hook",
        "https://172.16.3.4/hook",
        "https://192.168.1.1/hook",
        "https://169.254.169.254/latest/meta-data/",
        "https://100.64.0.1/hook",
        "https://0.0.0.0/hook",
        "https://[::1]/hook",
        "https://[::ffff:10.0.0.5]/hook",
        "https://[fd00:ec2::254]/latest/meta-data/",
        "https://[fe80::1]/hook",
        "https://user:password@hooks.example.test/hook",
        "ftp://hooks.example.test/hook",
        "javascript:alert(1)",
        "not a url",
        `https://hooks.example.test/${"p".repeat(2048)}`,
      ]) {
        const refused = await create(url);
        expect(refused.status, url).toBe(400);
        expect(refused.body).toEqual({ error: expect.any(String) });
      }
      expect(
        (
          await fixture.pool.query(
            "SELECT count(*)::int AS n FROM webhook_endpoints",
          )
        ).rows[0].n,
      ).toBe(0);

      // A public address over https is accepted, and so is a name that does
      // not resolve yet: every delivery checks again.
      for (const url of [
        "https://93.184.216.34/hook",
        "https://hooks.example.test/hook",
      ])
        expect((await create(url)).status, url).toBe(201);
      // A change of URL is checked like a new one.
      const { rows } = await fixture.pool.query(
        "SELECT id FROM webhook_endpoints LIMIT 1",
      );
      const moved = await fetch(`${gateway.httpUrl}${base}/${rows[0].id}`, {
        method: "PATCH",
        headers: adminHeaders(secret),
        body: JSON.stringify({ url: "https://169.254.169.254/" }),
      });
      expect(moved.status).toBe(400);
    } finally {
      await gateway.stop();
    }
  });
});

describe("deliveries", () => {
  it("are listed newest first, in pages, with their state and never their data", async () => {
    const operator = await manager();
    // Disabled: the worker leaves these rows as they are.
    const created = await ok(operator, "POST", base, {
      url: URL_A,
      events: ["message.new"],
      enabled: false,
    });
    const ids = await record(created.id, 5);
    const path = `${base}/${created.id}/deliveries`;

    const first = await ok(operator, "GET", `${path}?limit=2`);
    expect(first.items.map((item: { id: number }) => item.id)).toEqual([
      ids[4],
      ids[3],
    ]);
    expect(Object.keys(first.items[0]).sort()).toEqual([
      "attempts",
      "channel_id",
      "delivered_at",
      "event_at",
      "event_id",
      "event_type",
      "id",
      "last_attempt_at",
      "last_error",
      "next_attempt_at",
      "response_status",
      "status",
    ]);
    expect(first.items[0]).toMatchObject({
      status: "dead",
      attempts: 12,
      response_status: 500,
      last_error: "http_status",
      event_type: "message.new",
    });
    const second = await ok(
      operator,
      "GET",
      `${path}?limit=2&cursor=${first.next_cursor}`,
    );
    const third = await ok(
      operator,
      "GET",
      `${path}?limit=2&cursor=${second.next_cursor}`,
    );
    expect(
      [...second.items, ...third.items].map((item: { id: number }) => item.id),
    ).toEqual([ids[2], ids[1], ids[0]]);
    expect(third.next_cursor).toBeNull();
    expect(JSON.stringify([first, second, third])).not.toContain(
      "never listed",
    );
    expect((await call(operator, "GET", `${path}?cursor=nope`)).status).toBe(
      400,
    );
  });

  it("redelivers one: pending again, its attempts anew, the same event id", async () => {
    const hook = await startWebhookReceiver();
    try {
      const operator = await manager();
      const created = await ok(operator, "POST", base, {
        url: hook.url,
        events: ["message.new"],
      });
      const [id] = await record(created.id, 1);
      const path = `${base}/${created.id}/deliveries`;
      const [before] = (await ok(operator, "GET", path)).items;

      const answer = await ok(operator, "POST", `${path}/${id}/redeliver`);
      expect(answer).toMatchObject({
        id,
        event_id: before.event_id,
        status: "pending",
        attempts: 0,
        // Due at once.
        next_attempt_at: expect.any(String),
        response_status: null,
        last_error: null,
      });
      expect(before).toMatchObject({ status: "dead", next_attempt_at: null });

      await vi.waitFor(() => expect(hook.requests).toHaveLength(1), {
        timeout: 10_000,
      });
      expect(hook.requests[0]!.event.id).toBe(before.event_id);
      await vi.waitFor(async () =>
        expect((await ok(operator, "GET", path)).items[0]).toMatchObject({
          status: "delivered",
          attempts: 1,
          response_status: 200,
        }),
      );
      // Unknown deliveries, and another endpoint's, are not found.
      const other = await ok(operator, "POST", base, {
        url: URL_A,
        events: ["message.new"],
        enabled: false,
      });
      for (const target of [
        `${path}/999999999/redeliver`,
        `${base}/${other.id}/deliveries/${id}/redeliver`,
        `${base}/${randomUUID()}/deliveries/${id}/redeliver`,
      ])
        expect((await call(operator, "POST", target)).status, target).toBe(404);
    } finally {
      await hook.close();
    }
  });
});
