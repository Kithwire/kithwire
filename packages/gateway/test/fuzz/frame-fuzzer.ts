import { randomUUID } from "node:crypto";
import { fuzzParameters } from "@kithwire/chat-core/testing";
import fc from "fast-check";
import type pg from "pg";
import WebSocket from "ws";
import { expect } from "vitest";
import { rawFrameArbitrary } from "../helpers/frame-arbitraries";
import type { TestGateway } from "../helpers/gateway";
import { generateTestJWT } from "../helpers/jwt";
import { labelledSamples } from "../helpers/metrics";
import { createChannel } from "../helpers/rest-channels";
import {
  createTestClient,
  roundTrip,
  sendFrame,
  takeAll,
  waitForFrame,
  waitForMessage,
} from "../helpers/ws-client";

const FRAMES_TOTAL = "kithwire_ws_frames_total";
const REFUSAL_CODES = new Set([4000, 4001, 4003, 4004, 4029, 4090]);
const SILENT_TYPES = new Set([
  "read.update",
  "typing.start",
  "typing.stop",
  "stream.update",
  "stream.end",
]);
// Replies to the sender: at most one per frame (sync.response is per channel).
const REPLY_TYPES = new Set(["error", "message.ack", "card.ack"]);

// Limits a fuzzer should not spend its frames on: refusals by rate are
// legitimate but cover nothing.
export const FUZZ_GATEWAY_LIMITS = {
  rateLimitMessagesPerUserPerMin: 1_000_000,
  rateLimitMessagesPerChannelPerMin: 1_000_000,
  rateLimitStreamFramesPerUserPerSec: 1_000_000,
  rateLimitSyncChannelsPerUserPerMin: 1_000_000,
  rateLimitSearchesPerUserPerMin: 1_000_000,
};

interface World {
  readonly fuzzer: WebSocket;
  readonly channelIds: string[];
  readonly foreignChannelId: string;
  readonly cardIds: number[];
  readonly messageIds: number[];
}

// A fuzzing user in one channel with a member, a card and some messages,
// and a channel it is not in.
async function makeWorld(gateway: TestGateway, prefix: string): Promise<World> {
  const own = await createChannel(gateway.httpUrl, [
    { user_id: `${prefix}-fuzzer`, role: "member" },
    { user_id: `${prefix}-member`, role: "member" },
  ]);
  const foreign = await createChannel(gateway.httpUrl, [
    { user_id: `${prefix}-stranger`, role: "member" },
  ]);
  const fuzzer = await createTestClient(
    gateway.wsUrl,
    await generateTestJWT(`${prefix}-fuzzer`),
  );
  await waitForMessage(fuzzer, "connection.established");
  const send = async (frame: Record<string, unknown>) => {
    const ref = randomUUID();
    sendFrame(fuzzer, {
      type: "message.send",
      ref,
      channel_id: own.id,
      client_msg_id: randomUUID(),
      ...frame,
    });
    const ack = await waitForFrame(fuzzer, (f) => f["ref"] === ref);
    return ack["id"] as number;
  };
  const cardId = await send({ msg_type: "custom", custom_type: "poll" });
  const messageIds: number[] = [];
  for (let i = 0; i < 20; i++)
    messageIds.push(await send({ content: `m${i}` }));
  return {
    fuzzer,
    channelIds: [own.id, foreign.id],
    foreignChannelId: foreign.id,
    cardIds: [cardId],
    messageIds,
  };
}

const total = (samples: Map<string, number>) =>
  [...samples.values()].reduce((sum, value) => sum + value, 0);

// The result label of the one frame counted between two scrapes.
const resultOf = (before: Map<string, number>, after: Map<string, number>) => {
  const changed = [...after].filter(
    ([label, value]) => value !== (before.get(label) ?? 0),
  );
  expect(changed, "frames counted").toHaveLength(1);
  return changed[0]?.[0].match(/result="([^"]+)"/)?.[1];
};

async function framesCounted(gateway: TestGateway, expected: number) {
  for (let attempt = 0; attempt < 500; attempt++) {
    const samples = await labelledSamples(gateway.httpUrl, FRAMES_TOTAL);
    if (total(samples) >= expected) return samples;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`${FRAMES_TOTAL} never reached ${expected}`);
}

const parse = (raw: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(raw);
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

async function persistedState(pool: pg.Pool, world: World) {
  const result = await pool.query(
    `SELECT count(*)::int AS messages,
            coalesce(sum(jsonb_array_length(coalesce(metadata->'_actions','[]'::jsonb)))::int, 0) AS actions
       FROM messages WHERE channel_id = ANY($1::uuid[])`,
    [world.channelIds],
  );
  return result.rows[0] as { messages: number; actions: number };
}

// Sends generated frames from one socket and checks, per frame, the
// invariants of docs/protocol.md: at most one reply, the frame's ref echoed,
// only refusal codes (never 5000), the socket left open, silence towards
// non-members for silent frames, nothing persisted by a refused frame, no
// handler defect logged, and kithwire_ws_frames_total counting every frame.
export async function fuzzFrames(
  gateway: TestGateway,
  pool: pg.Pool,
  {
    prefix,
    defaultRuns,
    beforeFrame,
  }: {
    prefix: string;
    defaultRuns: number;
    // Runs before each frame with a generated number, for chaos overlays.
    beforeFrame?: (chaos: number) => void;
  },
) {
  const world = await makeWorld(gateway, prefix);
  let sent = total(await labelledSamples(gateway.httpUrl, FRAMES_TOTAL));
  await fc.assert(
    fc.asyncProperty(rawFrameArbitrary(world), fc.nat(), async (raw, chaos) => {
      beforeFrame?.(chaos);
      const frame = parse(raw);
      const ref = typeof frame?.["ref"] === "string" ? frame["ref"] : undefined;
      takeAll(world.fuzzer);
      const before = await labelledSamples(gateway.httpUrl, FRAMES_TOTAL);
      const persisted = await persistedState(pool, world);
      world.fuzzer.send(raw);
      sent += 1;
      const result = resultOf(before, await framesCounted(gateway, sent));
      expect(
        result === "ok" || REFUSAL_CODES.has(Number(result)),
        `answered ${result}`,
      ).toBe(true);
      if (result !== "ok") {
        const error = await waitForMessage(world.fuzzer, "error");
        expect(error["code"]).toBe(Number(result));
        expect(error["ref"]).toBe(ref);
        expect(await persistedState(pool, world)).toEqual(persisted);
      }
      await roundTrip(world.fuzzer);
      sent += 1;
      const replies = takeAll(world.fuzzer).filter((f) =>
        REPLY_TYPES.has(String(f["type"])),
      );
      if (result === "ok") {
        expect(replies.length, "more than one reply").toBeLessThanOrEqual(1);
        for (const reply of replies) expect(reply["ref"]).toBe(ref);
      } else expect(replies, "a reply besides the refusal").toEqual([]);
      if (
        SILENT_TYPES.has(String(frame?.["type"])) &&
        frame?.["channel_id"] === world.foreignChannelId
      )
        expect(["ok", "4000"]).toContain(result);
      expect(world.fuzzer.readyState).toBe(WebSocket.OPEN);
      expect(
        gateway.logs.filter((log) => log["message"] === "frame handler failed"),
      ).toEqual([]);
    }),
    fuzzParameters(defaultRuns),
  );
  expect(total(await framesCounted(gateway, sent))).toBe(sent);
}
