import { messageTopic } from "../src/fanout/notify-topics";
import { randomUUID } from "node:crypto";
import { it, expect } from "@effect/vitest";
import { PgClient } from "@effect/sql-pg";
import { Clock, Effect, Layer } from "effect";
import { MessageRepository } from "../src/db/messages";
import { messageOutboxLayer } from "../src/fanout/message-outbox";
import { servicesLayer } from "../src/gateway-layer";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { testConfig } from "./helpers/gateway";

it.effect(
  "announces local inserts, edits, Card Actions and deletes without advancing the safety poll clock",
  () =>
    Effect.gen(function* () {
      yield* Effect.promise(resetDatabase);
      const pool = yield* Effect.acquireRelease(
        Effect.sync(createFixturePool),
        (pool) => Effect.promise(() => pool.end()),
      );
      const listener = yield* Effect.acquireRelease(
        Effect.promise(() => pool.connect()),
        (client) => Effect.sync(() => client.release()),
      );
      const channel = randomUUID();
      const payloads: Array<Record<string, unknown>> = [];
      listener.on("notification", (notification) => {
        payloads.push(JSON.parse(notification.payload!));
      });
      yield* Effect.promise(() =>
        listener.query(`LISTEN "${messageTopic(channel)}"`),
      );
      const start = yield* Clock.currentTimeMillis;
      yield* Effect.gen(function* () {
        const sql = yield* PgClient.PgClient;
        yield* sql`INSERT INTO channels(id,application_id,type) VALUES (${channel},'default','test')`;
        yield* Layer.build(messageOutboxLayer);
        // The initial empty drain has completed and is waiting on TestClock
        // (pg_stat_activity keeps the first 1024 bytes of a statement).
        yield* Effect.promise(() =>
          expect
            .poll(
              async () =>
                (
                  await pool.query(
                    "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND state='idle' AND query LIKE 'WITH picked AS (%SELECT id FROM message_outbox ORDER BY id%'",
                  )
                ).rows[0].n,
            )
            .toBeGreaterThan(0),
        );
        const messages = yield* MessageRepository;
        const row = yield* messages.insert({
          channelId: channel,
          senderId: "wake-sender",
          type: "custom",
          customType: "test",
          content: "wake",
          metadata: {},
          clientMsgId: randomUUID(),
        });
        yield* Effect.promise(() => expect.poll(() => payloads.length).toBe(1));
        yield* messages.update(row.id, channel, { content: "edited" });
        yield* Effect.promise(() => expect.poll(() => payloads.length).toBe(2));
        yield* messages.appendCardAction(row.id, channel, {
          user_id: "wake-sender",
          action: "accept",
          data: {},
          at: "2026-10-07T00:00:00Z",
        });
        yield* Effect.promise(() => expect.poll(() => payloads.length).toBe(3));
        yield* messages.softDelete(row.id, channel);
        yield* Effect.promise(() => expect.poll(() => payloads.length).toBe(4));
        expect(
          payloads.map((payload) => payload["event"] ?? "inserted"),
        ).toEqual(["inserted", "updated", "updated", "deleted"]);
        expect(yield* Clock.currentTimeMillis).toBe(start);
      }).pipe(Effect.provide(servicesLayer(testConfig())));
    }).pipe(Effect.scoped),
);
