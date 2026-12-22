// An Agent is one user in every conversation it serves, so its
// replies share the gateway's 30-a-minute message bucket. These tests run the
// adapter over the real core client and a gateway stand-in that applies the
// gateway's own limiter and its one-row-per-client_msg_id rule.
import { ErrorCodes } from "@kithwire/chat-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KithwireEveAdapter } from "../adapter";
import { UndeliveredMessageError } from "../message-sender";
import type { KithwireAdapterOptions } from "../types";
import { AGENT_ID, CHANNEL_ID, makeEve } from "./helpers";
import { makeGatewayClient } from "./scripted-gateway";

function setup(options: Partial<KithwireAdapterOptions> = {}) {
  const { gateway, client } = makeGatewayClient();
  const eve = makeEve();
  const reports: Array<{ context: string; error: unknown }> = [];
  const adapter = new KithwireEveAdapter(
    client,
    eve.dispatcher,
    { agentUserId: AGENT_ID, sendRetry: { random: () => 0.5 }, ...options },
    (context, error) => reports.push({ context, error }),
  );
  adapter.start();
  return { adapter, gateway, eve, reports };
}

const reply = (message: string) => ({ message, finishReason: "stop" });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-04T00:00:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("an Agent's replies under the gateway's message rate limit", () => {
  it("delivers every reply, once, when it answers in more channels at once than its bucket allows", async () => {
    const { adapter, gateway, reports } = setup();
    const channels = Array.from(
      { length: 36 },
      (_, index) =>
        `aaaaaaaa-0000-4000-8000-${String(index).padStart(12, "0")}`,
    );

    const completed = Promise.all(
      channels.map((channelId) =>
        adapter.messageCompleted(channelId, reply(`Answer for ${channelId}`)),
      ),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await completed;

    expect(gateway.rateLimited).toBeGreaterThan(0);
    expect(gateway.stored.map((message) => message.channelId).sort()).toEqual(
      [...channels].sort(),
    );
    expect(
      gateway.stored.every(
        (message) => message.content === `Answer for ${message.channelId}`,
      ),
    ).toBe(true);
    expect(reports).toEqual([]);
  });

  it("keeps each channel's replies in order while the bucket refills", async () => {
    const { adapter, gateway, reports } = setup();
    const channels = [
      "aaaaaaaa-0000-4000-8000-00000000000a",
      "aaaaaaaa-0000-4000-8000-00000000000b",
      "aaaaaaaa-0000-4000-8000-00000000000c",
    ];
    const rounds = Array.from({ length: 12 }, (_, round) => round);

    const completed = Promise.all(
      rounds.flatMap((round) =>
        channels.map((channelId) =>
          adapter.messageCompleted(channelId, reply(`${channelId} #${round}`)),
        ),
      ),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await completed;

    expect(gateway.rateLimited).toBeGreaterThan(0);
    for (const channelId of channels) {
      expect(
        gateway.stored
          .filter((message) => message.channelId === channelId)
          .map((message) => message.content),
      ).toEqual(rounds.map((round) => `${channelId} #${round}`));
    }
    expect(reports).toEqual([]);
  });

  it("sends the parts of a long reply in order, the card after them", async () => {
    const { adapter, gateway } = setup();
    // Leave the Agent two Messages of budget, then ask for three and a card.
    const busy = Array.from({ length: 28 }, (_, index) =>
      adapter.messageCompleted(`other-${index}`, reply("Earlier answer")),
    );
    await vi.advanceTimersByTimeAsync(0);
    await Promise.all(busy);

    const long = adapter.messageCompleted(
      CHANNEL_ID,
      reply(`${"a".repeat(5000)}${"b".repeat(5000)}${"c".repeat(10)}`),
    );
    const asked = adapter.inputRequested(CHANNEL_ID, [
      {
        requestId: "req_A",
        kind: "question",
        prompt: "Ship it?",
        options: [{ id: "yes", label: "Yes" }],
        action: { callId: "call_1", toolName: "ask_question" },
      },
    ]);
    await vi.advanceTimersByTimeAsync(60_000);
    await Promise.all([long, asked]);

    expect(
      gateway.stored
        .filter((message) => message.channelId === CHANNEL_ID)
        .map((message) => message.content.slice(0, 8)),
    ).toEqual(["aaaaaaaa", "bbbbbbbb", "cccccccc", "Ship it?"]);
  });

  it("reports a reply the gateway never has room for, fails its Stream and does not fail the turn", async () => {
    const { adapter, gateway, reports } = setup();
    adapter.turnStarted(CHANNEL_ID);
    adapter.messageAppended(CHANNEL_ID, "Working on it");
    await vi.advanceTimersByTimeAsync(300);
    const [placeholder] = gateway.otherFrames.filter(
      (frame) => frame.type === "stream.update",
    );
    gateway.refuseEverything();

    const completed = adapter.messageCompleted(CHANNEL_ID, reply("Done."));
    await vi.advanceTimersByTimeAsync(60_000);

    await expect(completed).resolves.toBeUndefined();
    expect(gateway.stored).toEqual([]);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.context).toBe(
      `reply not delivered to channel ${CHANNEL_ID}`,
    );
    expect(reports[0]?.error).toBeInstanceOf(UndeliveredMessageError);
    expect(reports[0]?.error).toMatchObject({
      channelId: CHANNEL_ID,
      clientMsgId: placeholder?.stream_id,
      cause: { code: ErrorCodes.RATE_LIMIT_EXCEEDED },
    });
    expect(
      gateway.otherFrames.filter((frame) => frame.type === "stream.end"),
    ).toMatchObject([
      {
        channel_id: CHANNEL_ID,
        stream_id: placeholder?.stream_id,
        status: "failed",
      },
    ]);
  });

  it("stops retrying at the configured deadline", async () => {
    const { adapter, gateway, reports } = setup({
      sendRetry: { deadlineMs: 5000, random: () => 0.5 },
    });
    gateway.refuseEverything();

    const completed = adapter.messageCompleted(CHANNEL_ID, reply("Done."));
    await vi.advanceTimersByTimeAsync(5000);
    await completed;

    // At 0 s, 0.75 s, 2.25 s and the 5 s deadline.
    expect(reports[0]?.error).toMatchObject({ attempts: 4 });
    expect(gateway.rateLimited).toBe(4);
  });

  it("reports the failure notice of a failed turn when that cannot be delivered either", async () => {
    const { adapter, gateway, reports } = setup();
    gateway.refuseEverything();

    const failed = adapter.turnFailed(CHANNEL_ID, {
      code: "MODEL_CALL_FAILED",
      message: "upstream",
    });
    await vi.advanceTimersByTimeAsync(60_000);

    await expect(failed).resolves.toBeUndefined();
    expect(reports.map((report) => report.context)).toEqual([
      `failure notice not delivered to channel ${CHANNEL_ID}`,
    ]);
  });

  it("reports replies still waiting for budget when the adapter is disposed", async () => {
    const { adapter, gateway, reports } = setup();
    gateway.refuseEverything();

    const completed = adapter.messageCompleted(CHANNEL_ID, reply("Done."));
    await vi.advanceTimersByTimeAsync(1000);
    adapter.dispose();
    await completed;

    expect(reports).toHaveLength(1);
    expect(reports[0]?.error).toBeInstanceOf(UndeliveredMessageError);
    const sends = gateway.rateLimited;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(gateway.rateLimited).toBe(sends);
  });
});

describe("a Message the gateway stored without acknowledging it", () => {
  it("is not stored twice: the repeat's 4090 counts as delivered", async () => {
    const { adapter, gateway, reports } = setup();
    gateway.loseAcks(1);

    const completed = adapter.messageCompleted(CHANNEL_ID, reply("Done."));
    await vi.advanceTimersByTimeAsync(10_000);
    await completed;

    expect(gateway.stored.map((message) => message.content)).toEqual(["Done."]);
    expect(gateway.duplicates).toBe(1);
    expect(reports).toEqual([]);
  });

  it("still routes the answer to an input request to Eve", async () => {
    const { adapter, gateway, eve } = setup();
    gateway.loseAcks(1);

    const asked = adapter.inputRequested(CHANNEL_ID, [
      {
        requestId: "req_A",
        kind: "tool-approval",
        prompt: "Refund?",
        options: [{ id: "approve", label: "Approve" }],
        action: { callId: "call_9", toolName: "refund" },
      },
    ]);
    await vi.advanceTimersByTimeAsync(10_000);
    await asked;
    const card = gateway.stored.at(-1);
    gateway.emit({
      type: "card.actioned",
      channel_id: CHANNEL_ID,
      message_id: card?.id ?? 0,
      action: "approve",
      data: {},
      user_id: "bob",
      at: "2026-12-04T00:00:11.000Z",
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(gateway.stored).toHaveLength(1);
    expect(eve.calls).toEqual([
      [
        "respond",
        CHANNEL_ID,
        [{ requestId: "req_A", optionId: "approve" }],
        expect.objectContaining({ principalId: "bob" }),
      ],
    ]);
  });
});
