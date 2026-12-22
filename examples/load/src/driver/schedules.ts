import { randomUUID } from "node:crypto";
import type { StreamUpdateFrame } from "@kithwire/chat-core";
import { delay } from "../concurrency";
import type { ReaderPlan, SenderPlan, StreamerPlan } from "../plan";
import type { DriverContext } from "./context";
import type { ReceivedMessage } from "./receiver";
import { restGet } from "./rest";
import { streamKey, streamRef, streamText } from "./tagging";
import type { VirtualUser } from "./virtual-user";

export type Stop = () => Promise<void>;

const HISTORY_PAGE = 50;
const SEARCH_LIMIT = 20;
export const SEARCH_TERM = "load";

/** Runs `tick` every `intervalMs` from a random phase, so users do not fire in lockstep. */
function every(intervalMs: number, tick: () => void): Stop {
  let interval: NodeJS.Timeout | undefined;
  const phase = setTimeout(() => {
    tick();
    interval = setInterval(tick, intervalMs);
  }, Math.random() * intervalMs);
  return async () => {
    clearTimeout(phase);
    clearInterval(interval);
  };
}

export function startSender(
  user: VirtualUser,
  plan: SenderPlan,
  content: string,
): Stop {
  let next = 0;
  return every(60_000 / plan.messagesPerMin, () =>
    user.sendMessage(
      plan.channels[next++ % plan.channels.length]!,
      plan.cohort,
      content,
    ),
  );
}

function snapshotSize(plan: StreamerPlan, seq: number): number {
  const { min, max } = plan.snapshotBytes;
  const progress =
    plan.updatesPerStream === 1 ? 1 : (seq - 1) / (plan.updatesPerStream - 1);
  return Math.round(min + (max - min) * progress);
}

function sendStreamSnapshot(
  user: VirtualUser,
  plan: StreamerPlan,
  context: DriverContext,
  channelId: string,
  streamId: string,
  seq: number,
): void {
  const { config, stats, ledger, now } = context;
  const sentAt = now();
  const key = streamKey(streamId, seq);
  const filler = "x".repeat(snapshotSize(plan, seq));
  const frame: StreamUpdateFrame = {
    type: "stream.update",
    ref: streamRef({
      key,
      channelId,
      sentAt,
      streamId,
      seq,
      streamKind: "text",
    }),
    channel_id: channelId,
    stream_id: streamId,
    kind: "text",
    text: streamText(config.runId, streamId, seq, sentAt, filler),
  };
  if (!user.send(frame)) return stats.count("stream.skipped.disconnected");
  ledger.addSent({
    key,
    kind: "stream",
    streamId,
    streamKind: "text",
    seq,
    channelId,
    senderId: user.id,
    sentAt,
    outcome: "sent",
    cohort: "normal",
  });
  stats.tick("stream.sent");
}

/** Back-to-back Streams: growing text snapshots, then the final Message whose client_msg_id is the stream_id. */
export function startStreamer(
  user: VirtualUser,
  plan: StreamerPlan,
  context: DriverContext,
): Stop {
  const { ledger, now } = context;
  let stopped = false;
  const loop = async () => {
    for (let n = 0; !stopped; n++) {
      const channelId = plan.channels[n % plan.channels.length]!;
      const streamId = randomUUID();
      for (let seq = 1; seq <= plan.updatesPerStream && !stopped; seq++) {
        sendStreamSnapshot(user, plan, context, channelId, streamId, seq);
        await delay(1000 / plan.updatesPerSec);
      }
      ledger.completeStream({
        channelId,
        streamId,
        senderId: user.id,
        at: now(),
      });
      const final = `load ${"x".repeat(snapshotSize(plan, plan.updatesPerStream))}`;
      user.sendMessage(channelId, "normal", final, streamId);
      await delay(plan.gapMs);
    }
  };
  const running = delay(Math.random() * plan.gapMs).then(loop);
  return async () => {
    stopped = true;
    await running;
  };
}

/** Alternates history paging and search for one user; a tick is skipped while the previous read runs. */
export function startReader(
  token: string,
  plan: ReaderPlan,
  context: DriverContext,
): Stop {
  let busy = false;
  let next = 0;
  const history = async (channelId: string) => {
    let before: number | undefined;
    for (let page = 0; page < plan.pages; page++) {
      const cursor = before === undefined ? "" : `&before=${before}`;
      const result = await restGet<{
        messages: ReceivedMessage[];
        has_more: boolean;
      }>(
        context,
        token,
        `/channels/${channelId}/messages?limit=${HISTORY_PAGE}${cursor}`,
      );
      context.stats.latency("rest.history", result.ms);
      if (!result.body?.has_more) return;
      before = Math.min(...result.body.messages.map((m) => Number(m.id)));
    }
  };
  const search = async (channelId: string) => {
    const result = await restGet(
      context,
      token,
      `/channels/${channelId}/messages/search?q=${SEARCH_TERM}&limit=${SEARCH_LIMIT}`,
    );
    context.stats.latency("rest.search", result.ms);
  };
  return every(1000 / plan.requestsPerSec, () => {
    if (busy) return context.stats.count("rest.skipped.busy");
    busy = true;
    const turn = next++;
    const channelId = plan.channels[turn % plan.channels.length]!;
    const read = turn % 2 === 0 ? history(channelId) : search(channelId);
    void read.finally(() => {
      busy = false;
    });
  });
}
