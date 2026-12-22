import { randomUUID } from "node:crypto";
import { it, expect } from "@effect/vitest";
import { PgClient } from "@effect/sql-pg";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { makeOutboxRecovery } from "../src/fanout/outbox-recovery";
import { servicesLayer } from "../src/gateway-layer";
import { Connections } from "../src/ws/connections";
import { testConfig } from "./helpers/gateway";
import { makeTestConnection } from "./helpers/test-connection";

const layer = Connections.layer.pipe(
  Layer.provideMerge(servicesLayer(testConfig())),
);

it.effect(
  "observes pending time after commit, never the age of an open transaction",
  () =>
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const connections = yield* Connections;
      const connection = yield* makeTestConnection("outbox-observation");
      const channel = randomUUID();
      yield* sql`INSERT INTO channels(id,application_id,type) VALUES (${channel},'default','test')`;
      yield* connections.add(connection, [channel]);
      const recover = yield* makeOutboxRecovery;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`INSERT INTO messages(channel_id,sender_id,type,content,client_msg_id)
        VALUES (${channel},'outbox-observation','text','slow commit',${randomUUID()})`;
          // A real old enqueue timestamp reproduces a WAL/transaction stall;
          // TestClock advances the checker's clock without sleeping in the test.
          yield* sql`UPDATE message_outbox SET enqueued_at=clock_timestamp()-interval '10 seconds' WHERE channel_id=${channel}`;
          yield* TestClock.adjust(10000);
          yield* recover();
          expect(connection.closes).toEqual([]);
        }),
      );
      yield* recover();
      expect(connection.closes).toEqual([]);
      yield* TestClock.adjust(4999);
      yield* recover();
      expect(connection.closes).toEqual([]);
      yield* TestClock.adjust(1);
      yield* recover();
      expect(connection.closes).toEqual([
        { code: 1011, reason: `sync:${channel}` },
      ]);
      yield* sql`DELETE FROM messages WHERE channel_id=${channel}`;
      yield* sql`DELETE FROM channels WHERE id=${channel}`;
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "rotates a full observation cohort so a later channel is also recovered",
  () =>
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const connections = yield* Connections;
      const first = randomUUID();
      const last = randomUUID();
      const a = yield* makeTestConnection("outbox-cohort-first");
      const b = yield* makeTestConnection("outbox-cohort-last");
      yield* sql`INSERT INTO channels(id,application_id,type) VALUES (${first},'default','test'), (${last},'default','test')`;
      yield* connections.add(a, [first]);
      yield* connections.add(b, [last]);
      // Only recovery runs here; real queue rows need no message payload to be observed.
      yield* sql`INSERT INTO message_outbox(message_id,channel_id,event,row_data,topic,payload)
      SELECT n, CASE WHEN n <= 10000 THEN ${first}::uuid ELSE ${last}::uuid END,
        'inserted','{}'::jsonb,'test','{}' FROM generate_series(1,10001) n`;
      const recover = yield* makeOutboxRecovery;
      yield* recover();
      yield* TestClock.adjust(5000);
      yield* recover();
      expect(a.closes).toEqual([{ code: 1011, reason: `sync:${first}` }]);
      expect(b.closes).toEqual([]);
      yield* recover();
      yield* TestClock.adjust(5000);
      yield* recover();
      expect(b.closes).toEqual([{ code: 1011, reason: `sync:${last}` }]);
      yield* sql`DELETE FROM channels WHERE id IN (${first}, ${last})`;
    }).pipe(Effect.provide(layer)),
);
