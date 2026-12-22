import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatClientImpl } from "../client/chat-client-impl";
import {
  decodeServerFrame,
  FrameDecodeError,
  SERVER_FRAME_TYPES,
} from "../protocol/decode-server-frame";
import { WebSocketTransport } from "../transport/websocket-transport";
import type { Message } from "../types/message";
import { FakeSockets } from "./support/fake-sockets";
import { memoryStorage } from "./support/memory-storage";

const fixtures = JSON.parse(
  readFileSync(
    new URL("../../conformance/fixtures.json", import.meta.url),
    "utf8",
  ),
) as { serverFrames: Array<Record<string, unknown>> };

const channelId = "11111111-1111-4111-8111-111111111111";
const row = {
  id: 42,
  channel_id: channelId,
  sender_id: "alice",
  type: "text",
  content: "hello",
  metadata: {},
  client_msg_id: "22222222-2222-4222-8222-222222222222",
  created_at: "2026-10-05T00:00:00Z",
};
const decode = (frame: unknown) => decodeServerFrame(JSON.stringify(frame));

afterEach(() => vi.useRealTimers());

describe("decodeServerFrame", () => {
  it("knows every server frame type the conformance fixtures list", () => {
    expect(fixtures.serverFrames.map((frame) => frame.type).sort()).toEqual(
      [...SERVER_FRAME_TYPES].sort(),
    );
  });

  it.each(minimalFrames())("accepts a minimal %s frame", (_, frame) => {
    expect(decode(frame)).toEqual(frame);
  });

  it("accepts decimal-string ids and null optional fields", () => {
    const frame = {
      ...row,
      type: "message.new",
      id: "42",
      msg_type: "custom",
      custom_type: null,
      parent_id: null,
    };
    expect(decode(frame)).toEqual(frame);
  });

  it("reports an unknown frame type instead of throwing", () => {
    const decoded = decode({ type: "reaction.added", emoji: "+1" });
    expect(decoded).toBeInstanceOf(FrameDecodeError);
    expect(decoded).toMatchObject({
      reason: "unknown_type",
      frameType: "reaction.added",
    });
  });

  it.each([
    ["not JSON", "{"],
    ["a JSON array", "[]"],
    ["binary data", new ArrayBuffer(2)],
  ])("reports %s as not a frame", (_, raw) => {
    expect(decodeServerFrame(raw)).toMatchObject({ reason: "not_json" });
  });

  it.each([
    [
      { type: "typing.update", channel_id: channelId, user_id: "bob" },
      "is_typing",
    ],
    [{ type: "message.deleted", channel_id: channelId, id: "4x" }, "id"],
    [
      {
        type: "message.deleted",
        channel_id: channelId,
        id: "9007199254740993",
      },
      "id",
    ],
    [{ type: "presence.update", user_id: "bob", status: "away" }, "status"],
    [
      {
        type: "sync.response",
        channel_id: channelId,
        has_more: false,
        messages: [row, { ...row, id: -1 }],
      },
      "messages[1].id",
    ],
  ])("names the first field that breaks %j", (frame, path) => {
    expect(decode(frame)).toMatchObject({
      reason: "malformed",
      frameType: frame.type,
      message: `Malformed ${frame.type} frame: ${path}`,
    });
  });
});

describe("strings a strict decoder cannot read", () => {
  it.each([
    '{"type":"connection.closing","reason":"\\ud800"}',
    '{"type":"connection.closing","reason":"ok","\\udc00":1}',
  ])("refuses a frame with a lone surrogate: %s", (raw) => {
    expect(decodeServerFrame(raw)).toMatchObject({
      reason: "malformed",
      frameType: "connection.closing",
    });
  });

  it("accepts a frame whose surrogates are paired", () => {
    expect(
      decodeServerFrame(
        '{"type":"connection.closing","reason":"\\ud83d\\ude00"}',
      ),
    ).toEqual({ type: "connection.closing", reason: "😀" });
  });
});

describe("a client beside a newer gateway", () => {
  it("reports frames it cannot use and keeps delivering the rest", async () => {
    vi.useFakeTimers();
    const sockets = new FakeSockets();
    const client = new ChatClientImpl(
      new WebSocketTransport({ createSocket: sockets.create, random: () => 1 }),
      "http://gw",
      async () => "token",
      memoryStorage().storage,
    );
    const problems: string[] = [];
    client.onProtocolError((error) => {
      if (error instanceof FrameDecodeError) problems.push(error.reason);
    });
    const messages: Message[] = [];
    client.onMessage((message) => messages.push(message));
    const connecting = client.connect("alice");
    await vi.advanceTimersByTimeAsync(0);
    const socket = sockets.latest();
    socket.establish();
    await connecting;
    socket.receive({ type: "reaction.added", emoji: "+1" });
    socket.receive({ type: "message.new", channel_id: channelId });
    socket.receive({ ...row, type: "message.new", msg_type: "text" });
    expect(problems).toEqual(["unknown_type", "malformed"]);
    expect(messages.map((message) => message.id)).toEqual([42]);
    await client.disconnect();
  });
});

function minimalFrames(): Array<[string, Record<string, unknown>]> {
  const at = "2026-10-05T00:00:00Z";
  const user = { channel_id: channelId, user_id: "bob" };
  const stream = { channel_id: channelId, stream_id: "s", sender_id: "bob" };
  const frames: Array<Record<string, unknown>> = [
    { type: "connection.established", user_id: "alice", connected_at: at },
    { type: "connection.closing", reason: "shutdown" },
    {
      type: "message.ack",
      ref: "r",
      id: 1,
      channel_id: channelId,
      client_msg_id: "c",
      created_at: at,
    },
    { ...row, type: "message.new", msg_type: "text" },
    {
      type: "message.updated",
      id: 1,
      channel_id: channelId,
      content: "",
      metadata: {},
      updated_at: at,
    },
    { type: "message.deleted", id: 1, channel_id: channelId },
    { type: "typing.update", ...user, is_typing: false },
    { type: "stream.updated", ...stream, kind: "activity", text: "[]" },
    { type: "stream.ended", ...stream, status: "failed" },
    {
      type: "card.actioned",
      ...user,
      message_id: 1,
      action: "approve",
      data: {},
      at,
    },
    { type: "card.ack", ref: "r", message_id: 1 },
    { type: "presence.update", user_id: "bob", status: "offline" },
    { type: "read.updated", ...user, last_read_msg_id: 1 },
    {
      type: "sync.response",
      channel_id: channelId,
      messages: [row],
      has_more: false,
    },
    {
      type: "participant.joined",
      ...user,
      role: "member",
      joined_at: at,
      metadata: {},
    },
    { type: "participant.left", ...user },
    {
      type: "participant.updated",
      ...user,
      role: "admin",
      joined_at: at,
      metadata: {},
    },
    { type: "error", code: 4029, message: "Rate limit exceeded" },
    { type: "channel.capabilities", channel_id: channelId, capabilities: [] },
  ];
  return frames.map((frame) => [String(frame.type), frame]);
}
