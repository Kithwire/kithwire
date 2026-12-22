import { randomUUID } from "node:crypto";
import { beforeAll, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { resetDatabase } from "./helpers/database";
import { clockGateway } from "./helpers/clock-gateway";
import { generateTestJWT } from "./helpers/jwt";
import { createChannel } from "./helpers/rest-channels";
import {
  createTestClient,
  received,
  roundTrip,
  sendFrame,
  waitForMessage,
} from "./helpers/ws-client";

beforeAll(resetDatabase);

it.effect(
  "refuses the frame past the bucket's capacity with 4029",
  () =>
    Effect.gen(function* () {
      const gateway = yield* clockGateway({
        rateLimitStreamFramesPerUserPerSec: 1,
      });
      yield* Effect.promise(async () => {
        const ch = await createChannel(gateway.httpUrl, [
          { user_id: "rate_sender", role: "agent" },
          { user_id: "rate_member", role: "member" },
        ]);
        const connect = async (userId: string) => {
          const ws = await createTestClient(
            gateway.wsUrl,
            await generateTestJWT(userId),
          );
          await waitForMessage(ws, "connection.established");
          return ws;
        };
        const [senderWs, memberWs] = await Promise.all([
          connect("rate_sender"),
          connect("rate_member"),
        ]);
        const streamId = randomUUID();
        const update = (text: string) => ({
          type: "stream.update",
          channel_id: ch.id,
          stream_id: streamId,
          kind: "text",
          text,
        });
        sendFrame(senderWs, update("admitted"));
        // Finish the first handler before sending the second: neither ingress
        // coalescing nor a wall-clock refill can change which frame is refused.
        expect((await waitForMessage(memberWs, "stream.updated"))["text"]).toBe(
          "admitted",
        );
        sendFrame(senderWs, update("refused"));
        expect((await waitForMessage(senderWs, "error"))["code"]).toBe(4029);
        await roundTrip(memberWs);
        expect(received(memberWs, "stream.updated")).toEqual([]);
        senderWs.close();
        memberWs.close();
      });
    }),
  15000,
);
