import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KithwireEveAdapter } from "../adapter";
import { AGENT_INPUT_CUSTOM_TYPE } from "../agent-input-card";
import {
  MESSAGE_CONTENT_MAX,
  STREAM_ACTIVITY_MAX_ITEMS,
  STREAM_REASONING_MAX,
  STREAM_TEXT_MAX,
} from "@kithwire/chat-core";
import type { KithwireAdapterOptions } from "../types";
import { AGENT_ID, CHANNEL_ID, makeClient, makeEve, makeMsg } from "./helpers";

function setup(options: Partial<KithwireAdapterOptions> = {}) {
  const kithwire = makeClient();
  const eve = makeEve();
  const errors: unknown[] = [];
  const adapter = new KithwireEveAdapter(
    kithwire.client,
    eve.dispatcher,
    { agentUserId: AGENT_ID, ...options },
    (_context, error) => errors.push(error),
  );
  adapter.start();
  return { adapter, kithwire, eve, errors };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-17T00:00:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("Kithwire → Eve", () => {
  it("forwards a human message to the session addressed by channel id", async () => {
    const { kithwire, eve } = setup();
    kithwire.emitMessage(makeMsg({ content: "where is my order?" }));
    await flush();
    expect(eve.calls).toEqual([
      [
        "send",
        CHANNEL_ID,
        "where is my order?",
        {
          authenticator: "kithwire",
          principalType: "user",
          principalId: "alice",
          attributes: { channel_id: CHANNEL_ID },
        },
      ],
    ]);
  });

  it("ignores the Agent's own messages", async () => {
    const { kithwire, eve } = setup();
    kithwire.emitMessage(makeMsg({ senderId: AGENT_ID }));
    await flush();
    expect(eve.calls).toEqual([]);
  });

  it("ignores system, custom, and deleted messages", async () => {
    const { kithwire, eve } = setup();
    kithwire.emitMessage(makeMsg({ type: "system" }));
    kithwire.emitMessage(
      makeMsg({ type: "custom", customType: "action_card" }),
    );
    kithwire.emitMessage(makeMsg({ isDeleted: true }));
    await flush();
    expect(eve.calls).toEqual([]);
  });

  it("sends attachments as URL file parts for fetchFile to resolve", async () => {
    const { kithwire, eve } = setup();
    kithwire.emitMessage(
      makeMsg({
        type: "file",
        content: "see attached",
        attachments: [
          {
            id: 7,
            storageKey: "k",
            fileName: "scan.png",
            mimeType: "image/png",
            fileSize: 10,
            url: "https://rustfs.local/kithwire/k?X-Amz-Signature=abc",
          },
        ],
      }),
    );
    await flush();
    expect(eve.calls[0]?.[2]).toEqual([
      { type: "text", text: "see attached" },
      {
        type: "file",
        data: new URL("https://rustfs.local/kithwire/k?X-Amz-Signature=abc"),
        mediaType: "image/png",
        filename: "scan.png",
      },
    ]);
  });

  it("reports dispatcher failures instead of throwing into the client", async () => {
    const { kithwire, eve, errors } = setup();
    eve.dispatcher.send = async () => {
      throw new Error("eve down");
    };
    kithwire.emitMessage(makeMsg());
    await flush();
    expect(errors).toHaveLength(1);
  });
});

describe("Eve → Kithwire", () => {
  it("turn.started starts typing", () => {
    const { adapter, kithwire } = setup();
    adapter.turnStarted(CHANNEL_ID);
    expect(kithwire.calls).toEqual([["startTyping", CHANNEL_ID]]);
  });

  it("message.appended streams the accumulated text as kind text", () => {
    const { adapter, kithwire } = setup();
    adapter.turnStarted(CHANNEL_ID);
    adapter.messageAppended(CHANNEL_ID, "Your ");
    vi.advanceTimersByTime(300);
    adapter.messageAppended(CHANNEL_ID, "order");
    const frames = kithwire.of("streamMessage");
    expect(frames.map((f) => [f[3], f[4]])).toEqual([
      ["text", "Your "],
      ["text", "Your order"],
    ]);
    expect(frames[0]?.[2]).toBe(frames[1]?.[2]);
  });

  it("coalesces to at most one frame per coalesceMs per kind", () => {
    const { adapter, kithwire } = setup({ coalesceMs: 300 });
    adapter.turnStarted(CHANNEL_ID);
    for (let i = 0; i < 30; i++) {
      adapter.messageAppended(CHANNEL_ID, "a");
      adapter.reasoningAppended(CHANNEL_ID, "r");
      vi.advanceTimersByTime(50); // 1500 ms in total
    }
    vi.advanceTimersByTime(300);

    for (const kind of ["text", "reasoning"]) {
      const frames = kithwire.of("streamMessage").filter((f) => f[3] === kind);
      expect(frames.length).toBeLessThanOrEqual(1500 / 300 + 1);
      // The trailing edge always delivers the latest snapshot.
      expect(frames.at(-1)?.[4]).toHaveLength(30);
    }
  });

  it("reasoning.appended streams kind reasoning, head-truncated past the cap", () => {
    const { adapter, kithwire } = setup();
    adapter.turnStarted(CHANNEL_ID);
    adapter.reasoningAppended(
      CHANNEL_ID,
      `START${"x".repeat(STREAM_REASONING_MAX)}END`,
    );
    const [frame] = kithwire.of("streamMessage");
    const text = frame?.[4] as string;
    expect(frame?.[3]).toBe("reasoning");
    expect(text).toHaveLength(STREAM_REASONING_MAX);
    expect(text.startsWith("…")).toBe(true);
    expect(text.endsWith("END")).toBe(true);
  });

  it("keeps streamed text inside the gateway cap", () => {
    const { adapter, kithwire } = setup();
    adapter.messageAppended(CHANNEL_ID, "y".repeat(STREAM_TEXT_MAX + 50));
    expect(kithwire.of("streamMessage")[0]?.[4]).toHaveLength(STREAM_TEXT_MAX);
  });

  it("actions.requested and action.result stream the activity list with status", () => {
    const { adapter, kithwire } = setup();
    adapter.turnStarted(CHANNEL_ID);
    adapter.actionsRequested(CHANNEL_ID, {
      actions: [
        { callId: "c1", kind: "tool-call", toolName: "lookup_order" },
        { callId: "c2", kind: "tool-call", toolName: "grep" },
      ],
      presentation: { c2: { label: "grep useEveAgent" } },
    });
    vi.advanceTimersByTime(300);
    adapter.actionResult(CHANNEL_ID, {
      result: { callId: "c1", toolName: "lookup_order" },
      status: "completed",
    });
    vi.advanceTimersByTime(300);
    adapter.actionResult(CHANNEL_ID, {
      result: { callId: "c2" },
      status: "failed",
    });

    const frames = kithwire.of("streamMessage");
    expect(frames.every((f) => f[3] === "activity")).toBe(true);
    expect(JSON.parse(frames[0]?.[4] as string)).toEqual([
      {
        id: "c1",
        label: "lookup_order",
        status: "running",
        tool_call_id: "c1",
      },
      {
        id: "c2",
        label: "grep useEveAgent",
        status: "running",
        tool_call_id: "c2",
      },
    ]);
    expect(
      JSON.parse(frames.at(-1)?.[4] as string).map(
        (i: { status: string }) => i.status,
      ),
    ).toEqual(["done", "error"]);
  });

  it("caps the activity list at the gateway limit, dropping the oldest", () => {
    const { adapter, kithwire } = setup();
    adapter.actionsRequested(CHANNEL_ID, {
      actions: Array.from(
        { length: STREAM_ACTIVITY_MAX_ITEMS + 3 },
        (_, i) => ({
          callId: `c${i}`,
          kind: "tool-call",
          toolName: "t",
        }),
      ),
    });
    const items = JSON.parse(kithwire.of("streamMessage")[0]?.[4] as string);
    expect(items).toHaveLength(STREAM_ACTIVITY_MAX_ITEMS);
    expect(items[0].id).toBe("c3");
  });

  it("keeps activity ids inside the gateway's 128-character limit", () => {
    const { adapter, kithwire } = setup();
    const callId = `call_${"9".repeat(200)}`;
    adapter.actionsRequested(CHANNEL_ID, {
      actions: [{ callId, kind: "tool-call", toolName: "t" }],
    });
    adapter.actionResult(CHANNEL_ID, {
      result: { callId, toolName: "t" },
      status: "completed",
    });
    vi.advanceTimersByTime(1000);
    const frames = kithwire.of("streamMessage");
    const items = JSON.parse(frames.at(-1)?.[4] as string);
    expect(items).toHaveLength(1);
    expect(Array.from(items[0].id).length).toBeLessThanOrEqual(128);
    expect(items[0].tool_call_id).toBe(items[0].id);
    expect(items[0].status).toBe("done");
  });

  it("input.requested sends an agent.input card carrying the question, options, and tool_call_id", async () => {
    const { adapter, kithwire } = setup();
    await adapter.inputRequested(CHANNEL_ID, [
      {
        requestId: "req_A",
        kind: "question",
        prompt: "Ship how?",
        options: [
          { id: "standard", label: "Standard" },
          { id: "express", label: "Express", style: "primary" },
        ],
        action: { callId: "call_9", toolName: "ask_question" },
      },
    ]);
    const [, channelId, params] = kithwire.of("sendMessage")[0] ?? [];
    expect(channelId).toBe(CHANNEL_ID);
    expect(params).toMatchObject({
      type: "custom",
      customType: AGENT_INPUT_CUSTOM_TYPE,
      content: "Ship how?",
      metadata: {
        request_id: "req_A",
        tool_call_id: "call_9",
        body: "Ship how?",
        actions: [
          { id: "standard", label: "Standard" },
          { id: "express", label: "Express", style: "primary" },
        ],
      },
    });
  });

  it("shortens an Agent Input prompt to fit the gateway's content and metadata caps", async () => {
    const { adapter, kithwire } = setup();
    const prompt = "é".repeat(MESSAGE_CONTENT_MAX * 2);
    await adapter.inputRequested(CHANNEL_ID, [
      {
        requestId: "req_long",
        kind: "question",
        prompt,
        options: [{ id: "ok", label: "OK" }],
        action: { callId: "call_1", toolName: "ask_question" },
      },
    ]);
    const params = kithwire.of("sendMessage")[0]?.[2] as {
      content: string;
      metadata: { body: string; actions: unknown[] };
    };
    expect(Array.from(params.content)).toHaveLength(MESSAGE_CONTENT_MAX);
    expect(
      new TextEncoder().encode(JSON.stringify(params.metadata)).length,
    ).toBeLessThanOrEqual(10240);
    expect(prompt.startsWith(params.metadata.body.slice(0, -1))).toBe(true);
    expect(params.metadata.actions).toEqual([{ id: "ok", label: "OK" }]);
  });

  it("refuses an Agent Input whose options alone exceed the metadata cap", async () => {
    const { adapter, kithwire } = setup();
    await expect(
      adapter.inputRequested(CHANNEL_ID, [
        {
          requestId: "req_huge",
          kind: "question",
          prompt: "Pick",
          options: Array.from({ length: 200 }, (_, i) => ({
            id: `option-${i}`,
            label: "x".repeat(60),
          })),
          action: { callId: "call_1", toolName: "ask_question" },
        },
      ]),
    ).rejects.toThrow(/exceed the metadata cap/);
    expect(kithwire.of("sendMessage")).toEqual([]);
  });

  it("a Card Action on that card resumes the session with the chosen option", async () => {
    const { adapter, kithwire, eve } = setup();
    await adapter.inputRequested(CHANNEL_ID, [
      {
        requestId: "req_A",
        kind: "tool-approval",
        prompt: "Refund?",
        options: [{ id: "approve", label: "Approve" }],
        action: { callId: "call_9", toolName: "refund" },
      },
    ]);
    const event = {
      channelId: CHANNEL_ID,
      messageId: 100,
      action: "approve",
      data: {},
      userId: "bob",
      at: "2026-09-17T00:00:01.000Z",
    };
    kithwire.emitCardActioned(event);
    kithwire.emitCardActioned(event); // a second click does not answer twice
    await flush();
    expect(eve.calls).toEqual([
      [
        "respond",
        CHANNEL_ID,
        [{ requestId: "req_A", optionId: "approve" }],
        expect.objectContaining({ principalId: "bob" }),
      ],
    ]);
  });

  it("answers with free text when the Card Action carries data.text", async () => {
    const { adapter, kithwire, eve } = setup();
    await adapter.inputRequested(CHANNEL_ID, [
      {
        requestId: "req_B",
        kind: "question",
        prompt: "Which address?",
        allowFreeform: true,
        action: { callId: "call_1", toolName: "ask_question" },
      },
    ]);
    kithwire.emitCardActioned({
      channelId: CHANNEL_ID,
      messageId: 100,
      action: "freeform",
      data: { text: "221B Baker Street" },
      userId: "alice",
      at: "2026-09-17T00:00:01.000Z",
    });
    await flush();
    expect(eve.calls[0]?.[2]).toEqual([
      { requestId: "req_B", text: "221B Baker Street" },
    ]);
  });

  it("ignores Card Actions on other cards and from the Agent itself", async () => {
    const { adapter, kithwire, eve } = setup();
    await adapter.inputRequested(CHANNEL_ID, [
      {
        requestId: "req_A",
        kind: "question",
        prompt: "?",
        action: { callId: "c", toolName: "ask_question" },
      },
    ]);
    const base = {
      channelId: CHANNEL_ID,
      action: "x",
      data: {},
      at: "2026-09-17T00:00:01.000Z",
    };
    kithwire.emitCardActioned({ ...base, messageId: 555, userId: "bob" });
    kithwire.emitCardActioned({ ...base, messageId: 100, userId: AGENT_ID });
    await flush();
    expect(eve.calls).toEqual([]);
  });

  it("message.completed sends the Message with clientMsgId equal to the stream id", async () => {
    const { adapter, kithwire } = setup();
    adapter.turnStarted(CHANNEL_ID);
    adapter.messageAppended(CHANNEL_ID, "Shipped.");
    const streamId = kithwire.of("streamMessage")[0]?.[2];
    await adapter.messageCompleted(CHANNEL_ID, {
      message: "Shipped.",
      finishReason: "stop",
    });
    expect(kithwire.of("sendMessage")).toEqual([
      [
        "sendMessage",
        CHANNEL_ID,
        {
          content: "Shipped.",
          clientMsgId: streamId,
          metadata: { agent: true },
        },
      ],
    ]);
  });

  it("drops a pending coalesced frame once the Message is sent", async () => {
    const { adapter, kithwire } = setup();
    adapter.messageAppended(CHANNEL_ID, "a");
    adapter.messageAppended(CHANNEL_ID, "b"); // pending, inside the window
    await adapter.messageCompleted(CHANNEL_ID, {
      message: "ab",
      finishReason: "stop",
    });
    vi.advanceTimersByTime(1000);
    expect(kithwire.of("streamMessage")).toHaveLength(1);
  });

  it("sends one Message per completed block with fresh stream ids, folding activity into the last", async () => {
    const { adapter, kithwire } = setup();
    adapter.turnStarted(CHANNEL_ID);
    adapter.messageAppended(CHANNEL_ID, "Let me check.");
    await adapter.messageCompleted(CHANNEL_ID, {
      message: "Let me check.",
      finishReason: "tool-calls",
    });
    adapter.actionsRequested(CHANNEL_ID, {
      actions: [{ callId: "c1", kind: "tool-call", toolName: "lookup_order" }],
    });
    vi.advanceTimersByTime(300);
    adapter.actionResult(CHANNEL_ID, {
      result: { callId: "c1", toolName: "lookup_order" },
      status: "completed",
    });
    vi.advanceTimersByTime(300);
    adapter.messageAppended(CHANNEL_ID, "It shipped.");
    await adapter.messageCompleted(CHANNEL_ID, {
      message: "It shipped.",
      finishReason: "stop",
    });

    const sent = kithwire.of("sendMessage").map((c) => c[2]) as Array<{
      clientMsgId: string;
      metadata: Record<string, unknown>;
    }>;
    expect(sent).toHaveLength(2);
    expect(sent[0]?.clientMsgId).not.toBe(sent[1]?.clientMsgId);
    expect(sent[0]?.metadata).toEqual({ agent: true });
    expect(sent[1]?.metadata).toEqual({
      agent: true,
      activity: [
        { id: "c1", label: "lookup_order", status: "done", tool_call_id: "c1" },
      ],
    });
    // Frames after the first block ride the second block's stream id.
    const lateFrames = kithwire.of("streamMessage").slice(1);
    expect(lateFrames.every((f) => f[2] === sent[1]?.clientMsgId)).toBe(true);
  });

  it("does not persist reasoning by default", async () => {
    const { adapter, kithwire } = setup();
    adapter.reasoningAppended(CHANNEL_ID, "thinking hard");
    await adapter.messageCompleted(CHANNEL_ID, {
      message: "done",
      finishReason: "stop",
    });
    expect(kithwire.of("sendMessage")[0]?.[2]).toMatchObject({
      metadata: { agent: true },
    });
    expect(
      (kithwire.of("sendMessage")[0]?.[2] as { metadata: object }).metadata,
    ).not.toHaveProperty("reasoning");
  });

  it("persists reasoning when configured, within the metadata byte cap", async () => {
    const { adapter, kithwire } = setup({ persistReasoning: true });
    adapter.reasoningAppended(CHANNEL_ID, "思".repeat(STREAM_REASONING_MAX)); // 3 bytes each
    await adapter.messageCompleted(CHANNEL_ID, {
      message: "done",
      finishReason: "stop",
    });
    const { metadata } = kithwire.of("sendMessage")[0]?.[2] as {
      metadata: Record<string, unknown>;
    };
    expect(typeof metadata["reasoning"]).toBe("string");
    expect(
      new TextEncoder().encode(JSON.stringify(metadata)).length,
    ).toBeLessThanOrEqual(10 * 1024);
  });

  it("splits a reply longer than the message cap, summary on the last part", async () => {
    const { adapter, kithwire } = setup();
    adapter.actionsRequested(CHANNEL_ID, {
      actions: [{ callId: "c1", kind: "tool-call", toolName: "t" }],
    });
    await adapter.messageCompleted(CHANNEL_ID, {
      message: "z".repeat(MESSAGE_CONTENT_MAX + 10),
      finishReason: "stop",
    });
    const sent = kithwire.of("sendMessage").map((c) => c[2]) as Array<{
      content: string;
      metadata: Record<string, unknown>;
    }>;
    expect(sent.map((s) => s.content.length)).toEqual([
      MESSAGE_CONTENT_MAX,
      10,
    ]);
    expect(sent[0]?.metadata).not.toHaveProperty("activity");
    expect(sent[1]?.metadata).toHaveProperty("activity");
  });

  it("never splits a character at a part or snapshot boundary", async () => {
    const { adapter, kithwire } = setup();
    const reply = `${"a".repeat(MESSAGE_CONTENT_MAX - 1)}😀${"b".repeat(10)}`;
    adapter.reasoningAppended(
      CHANNEL_ID,
      `😀${"r".repeat(STREAM_REASONING_MAX)}`,
    );
    await adapter.messageCompleted(CHANNEL_ID, {
      message: reply,
      finishReason: "stop",
    });
    const parts = kithwire
      .of("sendMessage")
      .map((c) => (c[2] as { content: string }).content);
    const snapshot = kithwire.of("streamMessage")[0]?.[4] as string;
    for (const text of [...parts, snapshot]) {
      expect(text.isWellFormed()).toBe(true);
      expect(Array.from(text).length).toBeLessThanOrEqual(STREAM_REASONING_MAX);
    }
    expect(parts.join("")).toBe(reply);
    expect(Array.from(parts[0] ?? "")).toHaveLength(MESSAGE_CONTENT_MAX);
  });

  it("an empty delivery clears the placeholder instead of sending a Message", async () => {
    const { adapter, kithwire } = setup();
    adapter.messageAppended(CHANNEL_ID, "hm");
    const streamId = kithwire.of("streamMessage")[0]?.[2];
    await adapter.messageCompleted(CHANNEL_ID, {
      message: null,
      finishReason: "stop",
    });
    expect(kithwire.of("sendMessage")).toEqual([]);
    expect(kithwire.of("endStream")).toEqual([
      ["endStream", CHANNEL_ID, streamId, "cancelled"],
    ]);
  });

  it("turn.cancelled ends the Stream as cancelled and stops typing", () => {
    const { adapter, kithwire } = setup();
    adapter.turnStarted(CHANNEL_ID);
    adapter.messageAppended(CHANNEL_ID, "partial");
    const streamId = kithwire.of("streamMessage")[0]?.[2];
    adapter.turnCancelled(CHANNEL_ID);
    expect(kithwire.calls.slice(-2)).toEqual([
      ["endStream", CHANNEL_ID, streamId, "cancelled"],
      ["stopTyping", CHANNEL_ID],
    ]);
  });

  it("turn.cancelled before any frame sends no stream.end", () => {
    const { adapter, kithwire } = setup();
    adapter.turnStarted(CHANNEL_ID);
    adapter.turnCancelled(CHANNEL_ID);
    expect(kithwire.of("endStream")).toEqual([]);
  });

  it("turn.failed ends the Stream as failed, then persists an error Message the gateway accepts", async () => {
    const { adapter, kithwire } = setup();
    adapter.turnStarted(CHANNEL_ID);
    adapter.messageAppended(CHANNEL_ID, "partial");
    const streamId = kithwire.of("streamMessage")[0]?.[2];
    await adapter.turnFailed(CHANNEL_ID, {
      code: "MODEL_CALL_FAILED",
      message: "boom",
    });

    const tail = kithwire.calls.slice(-3);
    expect(tail[0]).toEqual(["endStream", CHANNEL_ID, streamId, "failed"]);
    expect(tail[2]?.[0]).toBe("sendMessage");
    // Participants may only send text / file / custom; `system` is rejected.
    expect(tail[2]?.[2]).not.toHaveProperty("type");
    expect(tail[2]?.[2]).toMatchObject({
      metadata: { agent: true, error: { code: "MODEL_CALL_FAILED" } },
    });
    // The internal error text stays out of the channel.
    expect((tail[2]?.[2] as { content: string }).content).not.toContain("boom");
  });

  it("reports the turn.failed → session.failed cascade once", async () => {
    const { adapter, kithwire } = setup();
    adapter.turnStarted(CHANNEL_ID);
    const failure = { code: "MODEL_CALL_FAILED", message: "boom" };
    await adapter.turnFailed(CHANNEL_ID, failure);
    await adapter.turnFailed(CHANNEL_ID, failure);
    expect(kithwire.of("sendMessage")).toHaveLength(1);

    // A later turn that fails again is a new failure.
    adapter.turnStarted(CHANNEL_ID);
    await adapter.turnFailed(CHANNEL_ID, failure);
    expect(kithwire.of("sendMessage")).toHaveLength(2);
  });

  it("turn.completed stops typing and clears a placeholder no Message replaced", () => {
    const { adapter, kithwire } = setup();
    adapter.turnStarted(CHANNEL_ID);
    adapter.reasoningAppended(CHANNEL_ID, "thought, but no answer");
    adapter.turnCompleted(CHANNEL_ID);
    expect(kithwire.of("endStream")).toHaveLength(1);
    expect(kithwire.calls.at(-1)).toEqual(["stopTyping", CHANNEL_ID]);
  });

  it("keeps turns in different channels apart", () => {
    const { adapter, kithwire } = setup();
    adapter.messageAppended("channel-a", "A");
    adapter.messageAppended("channel-b", "B");
    const [a, b] = kithwire.of("streamMessage");
    expect([a?.[1], a?.[4]]).toEqual(["channel-a", "A"]);
    expect([b?.[1], b?.[4]]).toEqual(["channel-b", "B"]);
    expect(a?.[2]).not.toBe(b?.[2]);
  });
});
