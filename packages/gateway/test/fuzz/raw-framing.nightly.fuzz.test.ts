import { fuzzParameters, fuzzTimeout } from "@kithwire/chat-core/testing";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetDatabase } from "../helpers/database";
import { startTestGateway, type TestGateway } from "../helpers/gateway";
import { generateTestJWT } from "../helpers/jwt";
import { metricValue } from "../helpers/metrics";
import { connectRaw, encodeRawFrame, type RawFrame } from "../helpers/raw-ws";
import { createChannel } from "../helpers/rest-channels";
import { createTestClient, waitForMessage } from "../helpers/ws-client";

const USERS = ["raw-a", "raw-b", "raw-c"];
const CONNECTIONS_PER_USER = 3;
const CLOSE_DEADLINE_MS = 5000;
const POLL_DEADLINE_MS = 10000;

let gateway: TestGateway;
let channelId: string;
let baseline: { connections: number; listens: number };

beforeAll(async () => {
  await resetDatabase();
  gateway = await startTestGateway({
    wsMaxConnectionsPerUser: CONNECTIONS_PER_USER,
    wsMaxPayloadBytes: 4096,
  });
  channelId = (
    await createChannel(
      gateway.httpUrl,
      USERS.map((user_id) => ({ user_id, role: "member" })),
    )
  ).id;
  baseline = await gauges();
}, 15000);

afterAll(async () => {
  await gateway?.stop();
}, 15000);

const gauges = async () => ({
  connections: await metricValue(gateway.httpUrl, "kithwire_ws_connections"),
  listens: await metricValue(gateway.httpUrl, "kithwire_listener_topics"),
});

const bytes = (maxLength: number) =>
  fc.uint8Array({ maxLength }).map((array) => Buffer.from(array));
const text = (value: string) => Buffer.from(value, "utf8");
const closePayload = fc.oneof(
  fc
    .tuple(
      fc.constantFrom(
        1000,
        1001,
        1002,
        1005,
        1006,
        1015,
        999,
        3000,
        4999,
        5000,
      ),
      fc.oneof(fc.string({ maxLength: 20 }).map(text), bytes(20)),
    )
    .map(([code, reason]) => {
      const head = Buffer.alloc(2);
      head.writeUInt16BE(code);
      return Buffer.concat([head, reason]);
    }),
  bytes(1),
);
const typing = () =>
  text(JSON.stringify({ type: "typing.start", channel_id: channelId }));
const INVALID_UTF8 = [
  Buffer.from([0xff, 0xfe]),
  Buffer.from([0xc0, 0x80]),
  Buffer.from([0xed, 0xa0, 0x80]),
  Buffer.from([0x7b, 0x22, 0xe2, 0x82]),
];

// Built once the channel exists: frames name it.
const frameGroups = (): fc.Arbitrary<ReadonlyArray<RawFrame>> => {
  // A text message split into fragments, with control frames between them.
  const fragmented = fc
    .tuple(
      fc.integer({ min: 1, max: 12 }),
      fc.array(fc.constantFrom(9, 10), { maxLength: 4 }),
    )
    .map(([pieces, controls]): RawFrame[] => {
      const payload = typing();
      const size = Math.ceil(payload.length / pieces);
      const frames: RawFrame[] = [];
      for (let i = 0; i < pieces; i++) {
        frames.push({
          opcode: i === 0 ? 1 : 0,
          fin: i === pieces - 1,
          payload: payload.subarray(i * size, (i + 1) * size),
        });
        const control = controls[i];
        if (control !== undefined)
          frames.push({ opcode: control, payload: text("x") });
      }
      return frames;
    });

  return fc.oneof<fc.Arbitrary<ReadonlyArray<RawFrame>>[]>(
    fc.constant([{ opcode: 1, payload: typing() }]),
    bytes(64).map((payload) => [{ opcode: 2, payload }]),
    fc
      .integer({ min: 0, max: 300 })
      .map((size) => [{ opcode: 9, payload: Buffer.alloc(size, 0x61) }]),
    bytes(10).map((payload) => [{ opcode: 10, payload }]),
    fc
      .constantFrom(3, 4, 5, 6, 7, 11, 12, 13, 14, 15)
      .map((opcode) => [{ opcode, payload: text("{}") }]),
    fc
      .integer({ min: 1, max: 7 })
      .map((rsv) => [{ opcode: 1, rsv, payload: typing() }]),
    fc.constantFrom(...INVALID_UTF8).map((payload) => [{ opcode: 1, payload }]),
    closePayload.map((payload) => [{ opcode: 8, payload }]),
    fc.constant([{ opcode: 0, payload: text("orphan continuation") }]),
    fc.constant([{ opcode: 1, payload: typing(), masked: false }]),
    fc.constant([{ opcode: 1, payload: Buffer.alloc(5000, 0x20) }]),
    fragmented,
  );
};

const sessionArbitrary = () =>
  fc.record({
    user: fc.constantFrom(...USERS),
    // Half-close while the connection is still being set up.
    established: fc.boolean(),
    frames: fc
      .array(frameGroups(), { maxLength: 6 })
      .map((groups) => groups.flat()),
    // How the written bytes are cut into TCP writes.
    chunk: fc.integer({ min: 1, max: 64 }),
    ending: fc.constantFrom("end", "destroy"),
  });

describe("raw WebSocket framing", () => {
  it(
    "never takes the gateway down or leaks a connection, a LISTEN or a slot",
    async () => {
      await fc.assert(
        fc.asyncProperty(sessionArbitrary(), async (run) => {
          const raw = await connectRaw(gateway, run.user, {
            established: run.established,
          });
          const wire = Buffer.concat(run.frames.map(encodeRawFrame));
          for (let i = 0; i < wire.length; i += run.chunk)
            raw.socket.write(wire.subarray(i, i + run.chunk));
          if (run.ending === "destroy") raw.socket.destroy();
          else raw.socket.end();
          const outcome = await Promise.race([
            raw.closed.then(() => "closed"),
            new Promise((resolve) =>
              setTimeout(() => resolve("open"), CLOSE_DEADLINE_MS),
            ),
          ]);
          raw.socket.destroy();
          expect(outcome, "the gateway kept a half-closed socket").toBe(
            "closed",
          );
          expect((await fetch(`${gateway.httpUrl}/health`)).status).toBe(200);
        }),
        fuzzParameters(100),
      );

      await expect
        .poll(gauges, { timeout: POLL_DEADLINE_MS })
        .toEqual(baseline);
      // Every slot was given back: each user can open all of theirs again.
      const sockets = await Promise.all(
        USERS.flatMap((user) =>
          Array.from({ length: CONNECTIONS_PER_USER }, async () => {
            const ws = await createTestClient(
              gateway.wsUrl,
              await generateTestJWT(user),
            );
            await waitForMessage(ws, "connection.established");
            return ws;
          }),
        ),
      );
      for (const ws of sockets) ws.close();
    },
    fuzzTimeout() ?? 600_000,
  );
});
