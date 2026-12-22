import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatClientImpl } from "../client/chat-client-impl";
import { ProtocolError } from "../client/errors";
import { StubTransport } from "./support/stub-transport";
import { memoryStorage } from "./support/memory-storage";

function setup() {
  const { storage } = memoryStorage();
  const transport = new StubTransport();
  const client = new ChatClientImpl(
    transport,
    "http://localhost",
    async () => "token",
    storage,
  );
  return { transport, client };
}
afterEach(() => vi.useRealTimers());

describe("unacknowledged message replay", () => {
  it("keeps the send pending during a long disconnect and resolves the original row on replay", async () => {
    vi.useFakeTimers();
    const { transport, client } = setup();
    transport.change("connected");
    const pending = client.sendMessage("aaaaaaaa-0000-4000-8000-000000000001", {
      content: "hello",
    });
    const first = transport.frames[0]!;
    if (first.type !== "message.send") throw new Error("missing send");
    let settled = false;
    pending.promise.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    transport.change("reconnecting");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toBe(false);
    expect(pending.localMessage.sendingStatus).toBe("pending");
    transport.change("connected");
    expect(transport.frames[1]?.type).toBe("sync.request");
    expect(transport.frames[2]).toEqual(first);
    transport.emit({
      type: "error",
      ref: first.ref,
      code: 4090,
      message: "Duplicate message",
      id: 42,
      created_at: "2026-09-10T00:00:00Z",
    });
    await expect(pending.promise).resolves.toMatchObject({
      id: 42,
      sendingStatus: "sent",
      clientMsgId: first.client_msg_id,
      createdAt: "2026-09-10T00:00:00Z",
      updatedAt: "2026-09-10T00:00:00Z",
    });
    transport.change("reconnecting");
    transport.change("connected");
    expect(
      transport.frames.filter((f) => f.type === "message.send"),
    ).toHaveLength(2);
  });
  it("does not time out an offline send or send it twice when first connected", async () => {
    vi.useFakeTimers();
    const { transport, client } = setup();
    const pending = client.sendMessage("aaaaaaaa-0000-4000-8000-000000000001", {
      content: "offline",
    });
    await vi.advanceTimersByTimeAsync(60_000);
    transport.change("connected");
    expect(transport.frames).toHaveLength(1);
    const frame = transport.frames[0]!;
    if (frame.type !== "message.send") throw new Error("missing send");
    transport.emit({
      type: "message.ack",
      ref: frame.ref,
      id: 43,
      channel_id: "aaaaaaaa-0000-4000-8000-000000000001",
      client_msg_id: frame.client_msg_id,
      created_at: "2026-09-10T00:00:00Z",
    });
    await expect(pending.promise).resolves.toMatchObject({ id: 43 });
  });
});

it("honors a configured send timeout", async () => {
  vi.useFakeTimers();
  const { transport, client } = setup();
  client.configure({
    timeouts: { sendMs: 25 },
    cache: { staleThresholdMs: 100 },
  });
  transport.change("connected");
  const pending = client.sendMessage("aaaaaaaa-0000-4000-8000-000000000001", {
    content: "timeout",
  });
  const rejected = expect(pending.promise).rejects.toThrow(
    "Message send timeout",
  );
  await vi.advanceTimersByTimeAsync(25);
  await rejected;
});

describe("a clientMsgId reused while its send is pending", () => {
  const clientMsgId = "55555555-5555-4555-8555-555555555555";

  it("shares the first send's outcome and sends it once", async () => {
    vi.useFakeTimers();
    const { transport, client } = setup();
    transport.change("connected");
    const first = client.sendMessage("aaaaaaaa-0000-4000-8000-000000000001", {
      content: "hi",
      clientMsgId,
    });
    const retry = client.sendMessage("aaaaaaaa-0000-4000-8000-000000000001", {
      content: "hi",
      clientMsgId,
    });
    const sent = transport.sent("message.send");
    expect(sent).toHaveLength(1);
    transport.emit({
      type: "message.ack",
      ref: sent[0]!.ref,
      id: 7,
      channel_id: "aaaaaaaa-0000-4000-8000-000000000001",
      client_msg_id: clientMsgId,
      created_at: "2026-09-10T00:00:00Z",
    });
    await expect(first.promise).resolves.toMatchObject({ id: 7 });
    await expect(retry.promise).resolves.toMatchObject({ id: 7 });
  });

  it("settles both callers when the client disconnects before the ack", async () => {
    const { transport, client } = setup();
    const first = client.sendMessage("aaaaaaaa-0000-4000-8000-000000000001", {
      content: "hi",
      clientMsgId,
    });
    const retry = client.sendMessage("aaaaaaaa-0000-4000-8000-000000000001", {
      content: "hi",
      clientMsgId,
    });
    await client.disconnect();
    await expect(first.promise).rejects.toThrow("Connection closed");
    await expect(retry.promise).rejects.toThrow("Connection closed");
    expect(transport.sent("message.send")).toEqual([]);
  });
});

describe("error frames", () => {
  it("rejects a duplicate answer that does not carry the stored message", async () => {
    const { transport, client } = setup();
    transport.change("connected");
    const pending = client.sendMessage("aaaaaaaa-0000-4000-8000-000000000001", {
      content: "hello",
    });
    const [frame] = transport.sent("message.send");
    transport.emit({
      type: "error",
      ref: frame!.ref,
      code: 4090,
      message: "Duplicate message",
    });
    await expect(pending.promise).rejects.toMatchObject({
      name: "ProtocolError",
      code: 4090,
      ref: frame!.ref,
    });
  });

  it("rejects a refused send with the gateway's code", async () => {
    const { transport, client } = setup();
    transport.change("connected");
    const pending = client.sendMessage("aaaaaaaa-0000-4000-8000-000000000001", {
      content: "hello",
    });
    const [frame] = transport.sent("message.send");
    transport.emit({
      type: "error",
      ref: frame!.ref,
      code: 4003,
      message: "Not a participant of this channel",
    });
    await expect(pending.promise).rejects.toBeInstanceOf(ProtocolError);
    await expect(pending.promise).rejects.toMatchObject({ code: 4003 });
  });

  it("reports error frames that answer no pending send", () => {
    const { transport, client } = setup();
    const reported: ProtocolError[] = [];
    client.onProtocolError((error) => {
      if (error instanceof ProtocolError) reported.push(error);
    });
    transport.emit({ type: "error", code: 4029, message: "Rate limited" });
    transport.emit({
      type: "error",
      ref: "unknown-ref",
      code: 4000,
      message: "Bad request",
    });
    expect(reported.map(({ code, ref }) => ({ code, ref }))).toEqual([
      { code: 4029, ref: undefined },
      { code: 4000, ref: "unknown-ref" },
    ]);
  });
});
