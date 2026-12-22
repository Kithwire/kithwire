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
  sendFrame,
  waitForMessage,
} from "./helpers/ws-client";

const STREAM_EXPIRY_MS = 400;

let gateway: TestGateway;
let pool: pg.Pool;
let messageRowsBefore: number;

async function countMessages(): Promise<number> {
  const res = await pool.query("SELECT count(*)::int AS n FROM messages");
  return res.rows[0].n as number;
}

beforeAll(async () => {
  await resetDatabase();
  pool = createFixturePool();
  messageRowsBefore = await countMessages();
  gateway = await startTestGateway({ wsStreamExpiryMs: STREAM_EXPIRY_MS });
}, 15000);

afterAll(async () => {
  await gateway?.stop();
  await pool?.end();
}, 15000);

async function createChannel(
  participants: Array<{ user_id: string; role: string }>,
) {
  const res = await fetch(`${gateway.httpUrl}/channels`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${await generateTestJWT(participants[0]!.user_id)}`,
      "Content-Type": "application/json",
    },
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

/** Two members plus a non-member, all connected and subscribed. */
async function setupChannel(prefix: string) {
  const sender = `${prefix}_sender`;
  const member = `${prefix}_member`;
  const outsider = `${prefix}_outsider`;
  const ch = await createChannel([
    { user_id: sender, role: "agent" },
    { user_id: member, role: "member" },
  ]);
  const own = await createChannel([{ user_id: outsider, role: "member" }]);
  const [senderWs, memberWs, outsiderWs] = await Promise.all([
    connect(sender),
    connect(member),
    connect(outsider),
  ]);
  return { ch, own, sender, member, outsider, senderWs, memberWs, outsiderWs };
}

// A Stream frame the gateway refuses (4000) after every earlier Stream frame
// of the socket: they run one at a time, in order (ws/frame-receiver.ts).
async function afterEarlierStreamFrames(ws: WebSocket, channelId: string) {
  sendFrame(ws, {
    type: "stream.update",
    ref: "after",
    channel_id: channelId,
    stream_id: randomUUID(),
    kind: "text",
    text: "x".repeat(5001),
  });
  expect(await waitForMessage(ws, "error")).toMatchObject({
    ref: "after",
    code: 4000,
  });
}

function streamUpdate(
  channelId: string,
  streamId: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    type: "stream.update",
    channel_id: channelId,
    stream_id: streamId,
    kind: "text",
    text: "Thinking about",
    ...overrides,
  };
}

const activity = (count: number) =>
  JSON.stringify(
    Array.from({ length: count }, (_, i) => ({
      id: `step-${i}`,
      label: `Step ${i}`,
      status: "running",
      tool_call_id: `call_${i}`,
    })),
  );

describe("Stream frames", () => {
  it("stream.updated reaches other members but not the sender or non-members", async () => {
    const { ch, sender, senderWs, memberWs, outsiderWs } =
      await setupChannel("str1");
    const streamId = randomUUID();

    sendFrame(
      senderWs,
      streamUpdate(ch.id, streamId, { text: "Hello, wor", ref: "r1" }),
    );

    const updated = await waitForMessage(memberWs, "stream.updated");
    expect(updated).toMatchObject({
      channel_id: ch.id,
      stream_id: streamId,
      kind: "text",
      text: "Hello, wor",
      sender_id: sender,
    });
    expect(updated["ref"]).toBeUndefined();
    await afterEarlierStreamFrames(senderWs, ch.id);
    await roundTrip(outsiderWs);
    expect(received(senderWs, "stream.updated")).toEqual([]);
    expect(received(senderWs, "error")).toEqual([]);
    expect(received(outsiderWs, "stream.updated")).toEqual([]);

    sendFrame(senderWs, {
      type: "stream.end",
      channel_id: ch.id,
      stream_id: streamId,
      status: "failed",
    });
    await waitForMessage(memberWs, "stream.ended");
  });

  it("silently drops a non-member stream.update", async () => {
    const { ch, own, memberWs, outsiderWs } = await setupChannel("str2");

    sendFrame(outsiderWs, streamUpdate(ch.id, randomUUID(), { ref: "nm" }));

    await afterEarlierStreamFrames(outsiderWs, own.id);
    await roundTrip(memberWs);
    expect(received(outsiderWs, "error")).toEqual([]);
    expect(received(memberWs, "stream.updated")).toEqual([]);
  });

  it.each([
    ["5001-char text", { kind: "text", text: "x".repeat(5001) }],
    ["8001-char reasoning", { kind: "reasoning", text: "x".repeat(8001) }],
    ["unknown kind", { kind: "delta", text: "x" }],
    ["malformed activity JSON", { kind: "activity", text: "[{oops" }],
    ["activity that is not an array", { kind: "activity", text: "{}" }],
    ["21 activity items", { kind: "activity", text: activity(21) }],
    [
      "activity item with a bad status",
      {
        kind: "activity",
        text: JSON.stringify([{ id: "a", label: "b", status: "paused" }]),
      },
    ],
  ])("rejects %s with 4000 and echoes ref", async (_label, overrides) => {
    const { ch, senderWs, memberWs } = await setupChannel("str3");

    sendFrame(
      senderWs,
      streamUpdate(ch.id, randomUUID(), { ...overrides, ref: "bad" }),
    );

    const error = await waitForMessage(senderWs, "error");
    expect(error).toMatchObject({ code: 4000, ref: "bad" });
    await roundTrip(memberWs);
    expect(received(memberWs, "stream.updated")).toEqual([]);
  });

  it("accepts text at 5000, reasoning at 8000, and 20 activity items", async () => {
    const { ch, senderWs, memberWs } = await setupChannel("str4");
    const streamId = randomUUID();

    for (const overrides of [
      { kind: "text", text: "x".repeat(5000) },
      { kind: "reasoning", text: "y".repeat(8000) },
      { kind: "activity", text: activity(20) },
    ]) {
      sendFrame(senderWs, streamUpdate(ch.id, streamId, overrides));
      const updated = await waitForMessage(memberWs, "stream.updated");
      expect(updated["kind"]).toBe(overrides.kind);
      expect(updated["text"]).toBe(overrides.text);
    }
    await afterEarlierStreamFrames(senderWs, ch.id);
    expect(received(senderWs, "error")).toEqual([]);
    sendFrame(senderWs, {
      type: "stream.end",
      channel_id: ch.id,
      stream_id: streamId,
      status: "cancelled",
    });
    await waitForMessage(memberWs, "stream.ended");
  });

  it("broadcasts stream.ended cancelled after the idle expiry", async () => {
    const { ch, sender, senderWs, memberWs } = await setupChannel("str6");
    const streamId = randomUUID();

    sendFrame(senderWs, streamUpdate(ch.id, streamId));
    await waitForMessage(memberWs, "stream.updated");

    // When the expiry restarts and that it fires once are
    // test/ws-timers.test.ts's, under TestClock.
    const ended = await waitForMessage(
      memberWs,
      "stream.ended",
      STREAM_EXPIRY_MS * 2,
    );
    expect(ended).toMatchObject({
      channel_id: ch.id,
      stream_id: streamId,
      status: "cancelled",
      sender_id: sender,
    });
  });

  it("stream.end broadcasts the given status and clears the expiry timer", async () => {
    const { ch, sender, senderWs, memberWs, outsiderWs } =
      await setupChannel("str7");
    const streamId = randomUUID();

    sendFrame(senderWs, streamUpdate(ch.id, streamId));
    await waitForMessage(memberWs, "stream.updated");
    sendFrame(senderWs, {
      type: "stream.end",
      channel_id: ch.id,
      stream_id: streamId,
      status: "failed",
    });

    const ended = await waitForMessage(memberWs, "stream.ended");
    expect(ended).toMatchObject({
      channel_id: ch.id,
      stream_id: streamId,
      status: "failed",
      sender_id: sender,
    });
    await roundTrip(outsiderWs);
    expect(received(outsiderWs, "stream.ended")).toEqual([]);
  });

  it("cancels the sender's live streams for viewers when its last socket closes", async () => {
    const { ch, sender, senderWs, memberWs } = await setupChannel("str8");
    const streamIds = [randomUUID(), randomUUID()].sort();

    for (const id of streamIds) sendFrame(senderWs, streamUpdate(ch.id, id));
    await waitForMessage(memberWs, "stream.updated");
    await waitForMessage(memberWs, "stream.updated");

    senderWs.close();
    const ended = [
      await waitForMessage(memberWs, "stream.ended"),
      await waitForMessage(memberWs, "stream.ended"),
    ];
    expect(
      ended.map((f) => (f as { stream_id: string }).stream_id).sort(),
    ).toEqual(streamIds);
    for (const frame of ended) {
      expect(frame).toMatchObject({
        channel_id: ch.id,
        status: "cancelled",
        sender_id: sender,
      });
    }
  });

  it("keeps streams alive while the sender has another open socket", async () => {
    const { ch, sender, senderWs, memberWs } = await setupChannel("str9");
    const secondSocket = await connect(sender);
    const streamId = randomUUID();

    sendFrame(senderWs, streamUpdate(ch.id, streamId));
    await waitForMessage(memberWs, "stream.updated");

    senderWs.close();
    // That closing one of two sockets cancels nothing is
    // test/ws-timers.test.ts's. The surviving socket keeps driving the
    // Stream; expiry still applies.
    sendFrame(secondSocket, streamUpdate(ch.id, streamId, { text: "more" }));
    await waitForMessage(memberWs, "stream.updated");
    const ended = await waitForMessage(
      memberWs,
      "stream.ended",
      STREAM_EXPIRY_MS * 3,
    );
    expect(ended).toMatchObject({ stream_id: streamId, status: "cancelled" });
    secondSocket.close();
  });

  it("never writes a row to messages", async () => {
    expect(await countMessages()).toBe(messageRowsBefore);
  });
});
