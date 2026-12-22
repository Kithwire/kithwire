import { fixtureBody } from "./helpers/fixture-body";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { startTestGateway, type TestGateway } from "./helpers/gateway";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import type WebSocket from "ws";
import { generateTestJWT } from "./helpers/jwt";
import {
  createTestClient,
  received,
  roundTrip,
  waitForMessage,
  sendFrame,
} from "./helpers/ws-client";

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
}, 15000);

const authHeaders = async (userId: string) => ({
  Authorization: `Bearer ${await generateTestJWT(userId)}`,
  "Content-Type": "application/json",
});

async function createChannel(
  participants: Array<{ user_id: string; role: string }>,
) {
  const res = await fetch(`${gateway.httpUrl}/channels`, {
    method: "POST",
    headers: await authHeaders(participants[0]!.user_id),
    body: await fixtureBody({ type: "test", participants }),
  });
  return (await res.json()) as { id: string };
}

async function connect(userId: string): Promise<WebSocket> {
  const ws = await createTestClient(
    gateway.wsUrl,
    await generateTestJWT(userId),
  );
  await waitForMessage(ws, "connection.established");
  return ws;
}

/** Sends a message over WS and returns the acked server id. */
async function sendMessage(
  ws: WebSocket,
  channelId: string,
  overrides: Record<string, unknown> = {},
): Promise<number> {
  const ref = randomUUID();
  sendFrame(ws, {
    type: "message.send",
    ref,
    channel_id: channelId,
    msg_type: "custom",
    custom_type: "poll",
    content: "",
    client_msg_id: randomUUID(),
    ...overrides,
  });
  const ack = await waitForMessage(ws, "message.ack");
  expect(ack["ref"]).toBe(ref);
  // BIGINT ids are numbers on the wire (the int8 codec in pg-codecs.ts), so SDK stores
  // can match card.actioned/message.updated against acked and history ids.
  expect(typeof ack["id"]).toBe("number");
  return ack["id"] as number;
}

/** An agent posts a card into a two-member channel; an outsider watches from elsewhere. */
async function setupCard(prefix: string) {
  const agent = `${prefix}_agent`;
  const member = `${prefix}_member`;
  const outsider = `${prefix}_outsider`;
  const ch = await createChannel([
    { user_id: agent, role: "agent" },
    { user_id: member, role: "member" },
  ]);
  const other = await createChannel([{ user_id: outsider, role: "member" }]);
  const [agentWs, memberWs, outsiderWs] = await Promise.all([
    connect(agent),
    connect(member),
    connect(outsider),
  ]);
  const cardId = await sendMessage(agentWs, ch.id, {
    metadata: { options: ["yes", "no"] },
  });
  // Drain the fan-out so later waits only see frames from the action.
  await waitForMessage(agentWs, "message.new");
  await waitForMessage(memberWs, "message.new");
  return {
    ch,
    other,
    agent,
    member,
    outsider,
    agentWs,
    memberWs,
    outsiderWs,
    cardId,
  };
}

function cardAction(
  channelId: string,
  messageId: number,
  overrides: Record<string, unknown> = {},
) {
  return {
    type: "card.action",
    ref: randomUUID(),
    channel_id: channelId,
    message_id: messageId,
    action: "vote",
    data: { choice: "yes" },
    ...overrides,
  };
}

async function readActions(messageId: number): Promise<unknown[]> {
  const res = await pool.query(
    "SELECT metadata->'_actions' AS actions FROM messages WHERE id = $1",
    [messageId],
  );
  return (res.rows[0]?.actions as unknown[] | null) ?? [];
}

async function readCardActionsMetric(): Promise<number> {
  const body = await fetch(`${gateway.httpUrl}/metrics`).then((r) => r.text());
  const match = body.match(/^kithwire_card_actions_total(?:\{[^}]*\})? (\d+)/m);
  return match ? Number(match[1]) : 0;
}

describe("card.action", () => {
  it("records the action, acks the sender, and fans out to every member", async () => {
    const { ch, member, agentWs, memberWs, outsiderWs, cardId } =
      await setupCard("card1");
    const frame = cardAction(ch.id, cardId, { data: { choice: "no" } });

    sendFrame(memberWs, frame);

    // message.updated arrives via the PG trigger and card.actioned directly;
    // no ordering is asserted between them.
    const [ack, memberActioned, memberUpdated, agentActioned, agentUpdated] =
      await Promise.all([
        waitForMessage(memberWs, "card.ack"),
        waitForMessage(memberWs, "card.actioned"),
        waitForMessage(memberWs, "message.updated"),
        waitForMessage(agentWs, "card.actioned"),
        waitForMessage(agentWs, "message.updated"),
      ]);

    expect(ack).toEqual({
      type: "card.ack",
      ref: frame.ref,
      message_id: cardId,
    });
    for (const actioned of [memberActioned, agentActioned]) {
      expect(actioned).toMatchObject({
        channel_id: ch.id,
        message_id: cardId,
        action: "vote",
        data: { choice: "no" },
        user_id: member,
      });
      expect(Date.parse(actioned["at"] as string)).not.toBeNaN();
    }
    const expectedRecord = {
      user_id: member,
      action: "vote",
      data: { choice: "no" },
      at: memberActioned["at"],
    };
    for (const updated of [memberUpdated, agentUpdated]) {
      expect(updated).toMatchObject({
        id: cardId,
        channel_id: ch.id,
        metadata: { options: ["yes", "no"], _actions: [expectedRecord] },
      });
    }
    expect(await readActions(cardId)).toEqual([expectedRecord]);

    // The REST read shows the recorded action too.
    const res = await fetch(`${gateway.httpUrl}/channels/${ch.id}/messages`, {
      headers: await authHeaders(member),
    });
    const body = (await res.json()) as {
      messages: Array<{ id: unknown; metadata: Record<string, unknown> }>;
    };
    const card = body.messages.find((m) => m.id === cardId);
    expect(typeof card?.id).toBe("number");
    expect(card?.metadata["_actions"]).toEqual([expectedRecord]);

    await roundTrip(outsiderWs);
    expect(received(outsiderWs, "card.actioned")).toEqual([]);
    await roundTrip(outsiderWs);
    expect(received(outsiderWs, "message.updated")).toEqual([]);
  });

  it("keeps both records when two users respond concurrently", async () => {
    const { ch, agent, member, agentWs, memberWs, cardId } =
      await setupCard("card2");

    sendFrame(agentWs, cardAction(ch.id, cardId, { data: { choice: "yes" } }));
    sendFrame(memberWs, cardAction(ch.id, cardId, { data: { choice: "no" } }));
    await Promise.all([
      waitForMessage(agentWs, "card.ack"),
      waitForMessage(memberWs, "card.ack"),
    ]);

    const actions = (await readActions(cardId)) as Array<{
      user_id: string;
      data: { choice: string };
    }>;
    expect(actions).toHaveLength(2);
    expect(actions.map((a) => `${a.user_id}:${a.data.choice}`).sort()).toEqual(
      [`${agent}:yes`, `${member}:no`].sort(),
    );
  });

  it("accepts a decimal-string message_id", async () => {
    const { ch, memberWs, cardId } = await setupCard("card3");

    sendFrame(memberWs, cardAction(ch.id, cardId, { message_id: `${cardId}` }));

    const ack = await waitForMessage(memberWs, "card.ack");
    expect(ack["message_id"]).toBe(cardId);
    expect(await readActions(cardId)).toHaveLength(1);
  });

  it("rejects a non-member with 4003 and touches nothing", async () => {
    const { ch, memberWs, outsiderWs, cardId } = await setupCard("card4");
    const frame = cardAction(ch.id, cardId);

    sendFrame(outsiderWs, frame);

    const error = await waitForMessage(outsiderWs, "error");
    expect(error).toMatchObject({ code: 4003, ref: frame.ref });
    await roundTrip(memberWs);
    expect(received(memberWs, "card.actioned")).toEqual([]);
    expect(await readActions(cardId)).toEqual([]);
  });

  it("answers 4004 for missing, deleted, foreign-channel, and non-custom targets", async () => {
    const { ch, other, agentWs, memberWs, cardId } = await setupCard("card5");
    const textId = await sendMessage(agentWs, ch.id, {
      msg_type: "text",
      custom_type: undefined,
      content: "plain",
    });
    await waitForMessage(memberWs, "message.new");
    const deletedId = await sendMessage(agentWs, ch.id);
    await waitForMessage(memberWs, "message.new");
    sendFrame(agentWs, {
      type: "message.delete",
      ref: "del",
      channel_id: ch.id,
      message_id: deletedId,
    });
    await waitForMessage(memberWs, "message.deleted");

    // The outsider's channel is not one of the member's, so a foreign channel
    // is a membership failure for the member; the agent, added to both
    // channels, exercises the wrong-channel lookup instead.
    await fetch(`${gateway.httpUrl}/channels/${other.id}/participants`, {
      method: "POST",
      headers: await authHeaders(`card5_outsider`),
      body: await fixtureBody({ user_id: "card5_agent", role: "member" }),
    });
    await waitForMessage(agentWs, "participant.joined");

    const cases: Array<[string, WebSocket, Record<string, unknown>, string]> = [
      [
        "missing",
        memberWs,
        cardAction(ch.id, cardId + 100000),
        "Message not found",
      ],
      ["deleted", memberWs, cardAction(ch.id, deletedId), "Card not found"],
      [
        "foreign channel",
        agentWs,
        cardAction(other.id, cardId),
        "Message not found",
      ],
      ["non-custom", memberWs, cardAction(ch.id, textId), "Card not found"],
    ];
    for (const [label, ws, frame, message] of cases) {
      sendFrame(ws, frame);
      const error = await waitForMessage(ws, "error");
      expect(error, label).toMatchObject({
        code: 4004,
        ref: frame["ref"],
        message,
      });
    }
    await roundTrip(memberWs);
    expect(received(memberWs, "card.actioned")).toEqual([]);
    expect(await readActions(cardId)).toEqual([]);
    expect(await readActions(textId)).toEqual([]);
  });

  it("rejects data over 10KB with 4000 before dispatch", async () => {
    const { ch, memberWs, cardId } = await setupCard("card6");
    const frame = cardAction(ch.id, cardId, {
      data: { blob: "x".repeat(10240) },
    });

    sendFrame(memberWs, frame);

    const error = await waitForMessage(memberWs, "error");
    expect(error).toMatchObject({ code: 4000, ref: frame.ref });
    expect(await readActions(cardId)).toEqual([]);
  });

  it("rejects multibyte data over 10KB of UTF-8 even when under 10K characters", async () => {
    const { ch, memberWs, agentWs, cardId } = await setupCard("card6b");
    const text = "界".repeat(5000);
    expect(JSON.stringify({ text }).length).toBeLessThan(10240);
    const frame = cardAction(ch.id, cardId, { data: { text } });
    const before = await readCardActionsMetric();

    sendFrame(memberWs, frame);

    const error = await waitForMessage(memberWs, "error");
    expect(error).toMatchObject({ code: 4000, ref: frame.ref });
    await roundTrip(agentWs);
    expect(received(agentWs, "card.actioned")).toEqual([]);
    expect(await readActions(cardId)).toEqual([]);
    expect(await readCardActionsMetric()).toBe(before);
  });

  it("fans out message.updated in full once _actions outgrows the NOTIFY cap", async () => {
    const { ch, memberWs, agentWs, cardId } = await setupCard("card8");
    // Two ~5KB payloads push metadata past pg_notify's 8000-byte limit; the
    // 005 trigger then sends a truncated stub and the notifier re-reads the row.
    const big = "x".repeat(5000);

    sendFrame(memberWs, cardAction(ch.id, cardId, { data: { note: big } }));
    await waitForMessage(memberWs, "card.ack");
    await waitForMessage(agentWs, "message.updated");
    sendFrame(agentWs, cardAction(ch.id, cardId, { data: { note: big } }));

    const [ack, updated] = await Promise.all([
      waitForMessage(agentWs, "card.ack"),
      waitForMessage(memberWs, "message.updated"),
    ]);
    // The first message.updated the member saw was its own action's.
    const first = await waitForMessage(memberWs, "message.updated", 1000);
    const actions = [first, updated]
      .map((f) => (f["metadata"] as Record<string, unknown>)["_actions"])
      .map((list) => (list as unknown[]).length)
      .sort();
    expect(ack["message_id"]).toBe(cardId);
    expect(actions).toEqual([1, 2]);
    expect(updated["metadata"]).toMatchObject({ options: ["yes", "no"] });
    expect(updated).not.toHaveProperty("truncated");
    // Hydration must not swap the numeric notification id for pg's string.
    expect(typeof updated["id"]).toBe("number");
    expect(updated["id"]).toBe(cardId);
    expect(await readActions(cardId)).toHaveLength(2);
  });

  it("rate limits card.action with the message bucket (4029)", async () => {
    const { ch, memberWs, cardId } = await setupCard("card7");

    // 30 per minute per user; the member has sent nothing else yet.
    for (let i = 0; i < 31; i++) {
      sendFrame(memberWs, cardAction(ch.id, cardId, { data: { i } }));
    }

    const error = await waitForMessage(memberWs, "error");
    expect(error["code"]).toBe(4029);
    for (let i = 0; i < 30; i++) await waitForMessage(memberWs, "card.ack");
    expect(await readActions(cardId)).toHaveLength(30);
  });

  it("counts card.action and message.send in one per-user bucket", async () => {
    const { ch, agentWs, cardId } = await setupCard("card-bucket");

    // The card itself was the agent's first message of the minute.
    for (let i = 1; i < 30; i++)
      sendFrame(agentWs, {
        type: "message.send",
        ref: randomUUID(),
        channel_id: ch.id,
        content: `filler ${i}`,
        client_msg_id: randomUUID(),
      });
    for (let i = 1; i < 30; i++) await waitForMessage(agentWs, "message.ack");
    sendFrame(agentWs, cardAction(ch.id, cardId));

    const error = await waitForMessage(agentWs, "error");
    expect(error["code"]).toBe(4029);
    expect(await readActions(cardId)).toHaveLength(0);
  });
});

describe("reserved metadata._actions", () => {
  it("rejects message.update carrying _actions with 4000", async () => {
    const { ch, agentWs, memberWs, cardId } = await setupCard("res1");

    sendFrame(agentWs, {
      type: "message.update",
      ref: "forge",
      channel_id: ch.id,
      message_id: cardId,
      metadata: { _actions: [{ user_id: "res1_member", action: "vote" }] },
    });

    const error = await waitForMessage(agentWs, "error");
    expect(error).toMatchObject({
      code: 4000,
      ref: "forge",
      message: "metadata._actions is reserved",
    });
    await roundTrip(memberWs);
    expect(received(memberWs, "message.updated")).toEqual([]);
    expect(await readActions(cardId)).toEqual([]);
  });

  it("keeps recorded _actions when the sender edits the card metadata", async () => {
    const { ch, agentWs, memberWs, cardId } = await setupCard("res0");

    sendFrame(memberWs, cardAction(ch.id, cardId));
    await waitForMessage(memberWs, "card.ack");
    await waitForMessage(agentWs, "message.updated");

    sendFrame(agentWs, {
      type: "message.update",
      ref: "edit",
      channel_id: ch.id,
      message_id: cardId,
      metadata: { options: ["yes", "no"], title: "Updated" },
    });
    // The sender receives the direct ack (with ref) and the trigger fan-out
    // (without) in no fixed order; both must carry the preserved _actions.
    const frames = [
      await waitForMessage(agentWs, "message.updated"),
      await waitForMessage(agentWs, "message.updated"),
    ];
    const updated = frames.find((f) => f["ref"] === "edit");
    expect(updated).toBeDefined();
    if (!updated) return;
    for (const frame of frames) {
      expect(
        (frame["metadata"] as Record<string, unknown>)["_actions"],
      ).toHaveLength(1);
    }

    const actions = await readActions(cardId);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      user_id: "res0_member",
      action: "vote",
    });
    expect((updated["metadata"] as Record<string, unknown>)["title"]).toBe(
      "Updated",
    );
    expect(
      (updated["metadata"] as Record<string, unknown>)["_actions"],
    ).toHaveLength(1);
  });

  it("rejects message.send carrying _actions with 4000", async () => {
    const { ch, agentWs, memberWs } = await setupCard("res2");

    sendFrame(agentWs, {
      type: "message.send",
      ref: "forge-send",
      channel_id: ch.id,
      msg_type: "custom",
      custom_type: "poll",
      content: "",
      client_msg_id: randomUUID(),
      metadata: { _actions: [] },
    });

    const error = await waitForMessage(agentWs, "error");
    expect(error).toMatchObject({ code: 4000, ref: "forge-send" });
    await roundTrip(memberWs);
    expect(received(memberWs, "message.new")).toEqual([]);
  });

  it("leaves channel metadata as ordinary product metadata (no _actions merge)", async () => {
    const ch = await createChannel([{ user_id: "res4_a", role: "member" }]);
    const token = await generateTestJWT("res4_a");
    const headers = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };
    const base = `${gateway.httpUrl}/channels/${ch.id}`;
    const first = await fetch(base, {
      method: "PATCH",
      headers,
      body: await fixtureBody({ metadata: { _actions: ["old"], theme: "a" } }),
    });
    expect(first.status).toBe(200);
    const second = await fetch(base, {
      method: "PATCH",
      headers,
      body: await fixtureBody({ metadata: { _actions: ["new"] } }),
    });
    expect(second.status).toBe(200);
    const row = await pool.query(
      "SELECT metadata FROM channels WHERE id = $1",
      [ch.id],
    );
    expect(row.rows[0]?.metadata).toEqual({ _actions: ["new"] });
  });

  it("rejects REST PATCH and POST carrying _actions with 400", async () => {
    const { ch, agent, cardId } = await setupCard("res3");

    const patched = await fetch(
      `${gateway.httpUrl}/channels/${ch.id}/messages/${cardId}`,
      {
        method: "PATCH",
        headers: await authHeaders(agent),
        body: await fixtureBody({ metadata: { _actions: [] } }),
      },
    );
    expect(patched.status).toBe(400);
    expect(await patched.json()).toEqual({
      error: "metadata._actions is reserved",
    });

    const created = await fetch(
      `${gateway.httpUrl}/channels/${ch.id}/messages`,
      {
        method: "POST",
        headers: await authHeaders(agent),
        body: await fixtureBody({
          type: "custom",
          custom_type: "poll",
          client_msg_id: randomUUID(),
          metadata: { _actions: [] },
        }),
      },
    );
    expect(created.status).toBe(400);
    expect(await created.json()).toEqual({
      error: "metadata._actions is reserved",
    });

    // Other metadata keys still pass through normally.
    const ok = await fetch(
      `${gateway.httpUrl}/channels/${ch.id}/messages/${cardId}`,
      {
        method: "PATCH",
        headers: await authHeaders(agent),
        body: await fixtureBody({ metadata: { options: ["maybe"] } }),
      },
    );
    expect(ok.status).toBe(200);
    expect(await readActions(cardId)).toEqual([]);
  });
});
