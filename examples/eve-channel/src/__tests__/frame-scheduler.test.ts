import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// The gateway's own limiter, configured exactly as `RateLimiters` does for
// Streams: a GCRA bucket of 10 frames per user refilled every second, shared by
// all Kinds and `stream.end`.
import { CONFIG_DEFAULTS } from "../../../../packages/gateway/src/config";
import { GcraLimiter } from "../../../../packages/gateway/src/rate-limit/limiter";
import { STREAM_RATE_WINDOW_MS } from "../../../../packages/gateway/src/rate-limit/rate-limiters";
import { KithwireEveAdapter } from "../adapter";
import { type StreamFrame, StreamFrameScheduler } from "../frame-scheduler";
import { AGENT_ID, makeClient, makeEve } from "./helpers";

/** A gateway stand-in: every frame the adapter sends is checked by the real limiter. */
function makeGateway() {
  const limiter = new GcraLimiter(
    CONFIG_DEFAULTS.rateLimitStreamFramesPerUserPerSec,
    STREAM_RATE_WINDOW_MS,
  );
  const accepted: StreamFrame[] = [];
  let rejected = 0;
  const receive = (frame: StreamFrame) => {
    if (limiter.allow(AGENT_ID, Date.now())) accepted.push(frame);
    else rejected++;
  };
  return { receive, accepted, rejected: () => rejected };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-18T00:00:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("StreamFrameScheduler against the gateway RateLimiter", () => {
  it("keeps three Kinds in two channels under the shared bucket and delivers the final snapshots", () => {
    const gateway = makeGateway();
    const scheduler = new StreamFrameScheduler(gateway.receive);
    const kinds = ["text", "reasoning", "activity"] as const;

    // The burst from the review: every Kind in every channel at 0/310/620/930 ms.
    for (let step = 0; step < 4; step++) {
      for (const channelId of ["ch-a", "ch-b"]) {
        for (const kind of kinds) {
          scheduler.update({
            channelId,
            streamId: `s-${channelId}`,
            kind,
            text: `${kind}-${step}`,
          });
        }
      }
      vi.advanceTimersByTime(310);
    }
    vi.advanceTimersByTime(5_000);

    expect(gateway.rejected()).toBe(0);
    for (const channelId of ["ch-a", "ch-b"]) {
      for (const kind of kinds) {
        const last = gateway.accepted
          .filter(
            (f) =>
              f.type === "update" &&
              f.channelId === channelId &&
              f.kind === kind,
          )
          .at(-1);
        expect(last).toMatchObject({ text: `${kind}-3` });
      }
    }
  });

  it("never exceeds framesPerSecond in any trailing second under a sustained flood", () => {
    const gateway = makeGateway();
    const sentAt: number[] = [];
    const flood = new StreamFrameScheduler((frame) => {
      sentAt.push(Date.now());
      gateway.receive(frame);
    });
    for (let t = 0; t < 3_000; t += 20) {
      for (const channelId of ["a", "b", "c"]) {
        flood.update({
          channelId,
          streamId: channelId,
          kind: "text",
          text: `${t}`,
        });
        flood.update({
          channelId,
          streamId: channelId,
          kind: "reasoning",
          text: `${t}`,
        });
      }
      vi.advanceTimersByTime(20);
    }
    vi.advanceTimersByTime(2_000);
    expect(gateway.rejected()).toBe(0);
    for (const [i, t] of sentAt.entries()) {
      const inWindow = sentAt
        .slice(0, i + 1)
        .filter((u) => u > t - 1000).length;
      expect(inWindow).toBeLessThanOrEqual(8);
    }
  });

  it("sends stream.end ahead of queued snapshots and drops the ended Stream's snapshots", () => {
    const gateway = makeGateway();
    const scheduler = new StreamFrameScheduler(gateway.receive);
    // Fill the update budget (6 = 8 - reserve 2) in one instant.
    for (const channelId of ["c1", "c2", "c3", "c4", "c5", "c6", "c7"]) {
      scheduler.update({
        channelId,
        streamId: `s-${channelId}`,
        kind: "text",
        text: "x",
      });
    }
    expect(gateway.accepted).toHaveLength(6); // c7 is queued

    scheduler.end({ channelId: "c7", streamId: "s-c7", status: "cancelled" });
    // The reserve lets the end go out immediately, and c7's snapshot is gone.
    expect(gateway.accepted.at(-1)).toMatchObject({
      type: "end",
      channelId: "c7",
    });
    vi.advanceTimersByTime(2_000);
    expect(
      gateway.accepted.filter(
        (f) => f.type === "update" && f.channelId === "c7",
      ),
    ).toHaveLength(0);
    expect(gateway.rejected()).toBe(0);
  });

  it("cancelling mid-burst through the adapter clears the placeholder at once with no 4029", async () => {
    const gateway = makeGateway();
    const kithwire = makeClient();
    kithwire.client.streamMessage = (channelId, streamId, kind, text) =>
      gateway.receive({ type: "update", channelId, streamId, kind, text });
    kithwire.client.endStream = (channelId, streamId, status) =>
      gateway.receive({ type: "end", channelId, streamId, status });
    const adapter = new KithwireEveAdapter(
      kithwire.client,
      makeEve().dispatcher,
      {
        agentUserId: AGENT_ID,
      },
    );

    for (const channelId of ["ch-a", "ch-b"]) adapter.turnStarted(channelId);
    for (let step = 0; step < 4; step++) {
      for (const channelId of ["ch-a", "ch-b"]) {
        adapter.messageAppended(channelId, "word ");
        adapter.reasoningAppended(channelId, "thought ");
        adapter.actionsRequested(channelId, {
          actions: [
            {
              callId: `${channelId}-${step}`,
              kind: "tool-call",
              toolName: "t",
            },
          ],
        });
      }
      vi.advanceTimersByTime(150);
    }
    const before = gateway.accepted.length;
    adapter.turnCancelled("ch-a");
    expect(gateway.accepted.length).toBe(before + 1);
    expect(gateway.accepted.at(-1)).toMatchObject({
      type: "end",
      channelId: "ch-a",
      status: "cancelled",
    });

    vi.advanceTimersByTime(5_000);
    expect(gateway.rejected()).toBe(0);
    // Nothing for ch-a after its end; ch-b's final snapshots still arrive.
    const endIndex = gateway.accepted.findIndex((f) => f.type === "end");
    expect(
      gateway.accepted.slice(endIndex + 1).some((f) => f.channelId === "ch-a"),
    ).toBe(false);
    expect(
      gateway.accepted
        .filter(
          (f) =>
            f.type === "update" && f.channelId === "ch-b" && f.kind === "text",
        )
        .at(-1),
    ).toMatchObject({ text: "word word word word " });
  });
});

describe("StreamFrameScheduler bookkeeping", () => {
  it("forgets a channel once its coalescing gap has elapsed, so a long-lived Agent does not grow", () => {
    let now = 1_000_000;
    const sent: StreamFrame[] = [];
    const scheduler = new StreamFrameScheduler((frame) => sent.push(frame), {
      framesPerSecond: 1_000,
      coalesceMs: 300,
      now: () => now,
    });
    for (let i = 0; i < 50; i++) {
      scheduler.update({
        channelId: `channel-${i}`,
        streamId: `s-${i}`,
        kind: "text",
        text: "hi",
      });
    }
    expect(sent).toHaveLength(50);
    now += 300;
    scheduler.update({
      channelId: "channel-0",
      streamId: "s-0",
      kind: "text",
      text: "hi again",
    });
    expect(sent).toHaveLength(51);
    expect(scheduler.trackedKeys).toBe(1);
    scheduler.dispose();
  });
});
