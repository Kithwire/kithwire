import { PgClient } from "@effect/sql-pg";
import { assert, beforeAll, layer } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { SqlError } from "effect/sql";
import { GatewayConfig } from "../src/config";
import { AttachmentRow } from "../src/db/attachments";
import { ChannelRow } from "../src/db/channels";
import { MessageRow } from "../src/db/message-row";
import { ParticipantRow } from "../src/db/participants";
import { int8Array } from "../src/db/pg-codecs";
import { postgresClientLayer } from "../src/db/postgres-client";
import { ReadReceiptRow } from "../src/db/read-receipts";
import { createFixturePool, probeDatabase } from "./helpers/database";
import { testConfig } from "./helpers/gateway";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { test, expect } from "vitest";

const TestDatabase = postgresClientLayer.pipe(
  Layer.provide(GatewayConfig.layer(testConfig())),
);

const BEYOND_SAFE_INTEGER = 9_007_199_254_740_993n;
const BEYOND_INT32 = 3_000_000_000;
const SAFE_RANGE_MESSAGE = "outside the JavaScript safe integer range";

const rowSchemas = {
  channels: ChannelRow,
  channel_participants: ParticipantRow,
  messages: MessageRow,
  read_receipts: ReadReceiptRow,
  attachments: AttachmentRow,
};

beforeAll(probeDatabase);

test("identity migration preserves legacy IDs and rejects new invalid IDs", async () => {
  const pool = createFixturePool();
  const client = await pool.connect();
  const schema = `kithwire_migration_${randomUUID().replaceAll("-", "")}`;
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    await client.query(
      await readFile(new URL("../sql/001_schema.sql", import.meta.url), "utf8"),
    );
    const channel = randomUUID();
    await client.query("INSERT INTO channels(id,type) VALUES ($1,'direct')", [
      channel,
    ]);
    await client.query(
      "INSERT INTO channel_participants(channel_id,user_id,role,metadata) VALUES ($1,'user/42','admin','{\"agent\":true}')",
      [channel],
    );
    const message = await client.query(
      "INSERT INTO messages(channel_id,sender_id,client_msg_id) VALUES ($1,'sender with spaces',$2) RETURNING id",
      [channel, randomUUID()],
    );
    await client.query(
      "INSERT INTO read_receipts(channel_id,user_id,last_read_msg_id) VALUES ($1,'reader%legacy',$2)",
      [channel, message.rows[0].id],
    );
    await client.query(
      await readFile(
        new URL("../sql/006_applications_and_sessions.sql", import.meta.url),
        "utf8",
      ),
    );
    expect(
      (await client.query("SELECT id FROM users ORDER BY id")).rows.map(
        (row) => row.id,
      ),
    ).toEqual(["reader%legacy", "sender with spaces", "user/42"]);
    expect(
      (
        await client.query(
          "SELECT application_id,user_id,is_admin FROM channel_participants",
        )
      ).rows,
    ).toEqual([
      { application_id: "default", user_id: "user/42", is_admin: false },
    ]);
    expect(
      (await client.query("SELECT sender_id FROM messages")).rows[0].sender_id,
    ).toBe("sender with spaces");
    expect(
      (await client.query("SELECT user_id FROM read_receipts")).rows[0].user_id,
    ).toBe("reader%legacy");
    await expect(
      client.query(
        "INSERT INTO users(application_id,id) VALUES ('default','new/invalid')",
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await client.query(
      "INSERT INTO users(application_id,id) VALUES ('default','new-valid')",
    );
  } finally {
    await client.query("RESET search_path");
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    client.release();
    await pool.end();
  }
});

test("refuses a channel or participant that names no application", async () => {
  const pool = createFixturePool();
  try {
    await expect(
      pool.query("INSERT INTO channels(type) VALUES ('no-application')"),
    ).rejects.toMatchObject({ code: "23502" });
    const channel = await pool.query(
      "INSERT INTO channels(application_id,type) VALUES ('default','with-application') RETURNING id",
    );
    await expect(
      pool.query(
        "INSERT INTO channel_participants(channel_id,user_id,role) VALUES ($1,'nobody','member')",
        [channel.rows[0].id],
      ),
    ).rejects.toMatchObject({ code: "23502" });
    await pool.query("DELETE FROM channels WHERE id = $1", [
      channel.rows[0].id,
    ]);
  } finally {
    await pool.end();
  }
});

layer(TestDatabase, { timeout: "30 seconds" })("Postgres client", (it) => {
  it.effect("decodes int8 and count(*) as JavaScript numbers", () =>
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const rows = yield* sql<{
        id: number;
        total: number;
      }>`SELECT 42::int8 AS id, count(*) AS total FROM generate_series(1, 3)`;
      assert.strictEqual(JSON.stringify(rows[0]), '{"id":42,"total":3}');
    }),
  );

  it.effect.each(["9007199254740993", "-9007199254740993"])(
    "decodes int8 %s as an error, not a rounded number",
    (literal) =>
      Effect.gen(function* () {
        const sql = yield* PgClient.PgClient;
        const error =
          yield* sql`${sql.unsafe(`SELECT ${literal}::int8 AS id`)}`.pipe(
            Effect.flip,
          );
        assert.isTrue(SqlError.isSqlError(error));
        assert.include(String(error.reason.cause), SAFE_RANGE_MESSAGE);
        // The pool replaces the connection the codec error closed.
        const afterwards = yield* sql<{ id: number }>`SELECT 7::int8 AS id`;
        assert.strictEqual(afterwards[0]?.id, 7);
      }),
  );

  it.effect("encodes numbers and arrays of numbers as int8 parameters", () =>
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const single = yield* sql<{
        id: number;
      }>`SELECT ${BEYOND_INT32}::int8 AS id`;
      assert.strictEqual(single[0]?.id, BEYOND_INT32);
      const many = yield* sql<{
        id: number;
      }>`SELECT unnest(${int8Array([1, BEYOND_INT32])}::int8[]) AS id`;
      assert.deepStrictEqual(
        many.map((row) => row.id),
        [1, BEYOND_INT32],
      );
    }),
  );

  it.effect("refuses to encode an int8 parameter beyond the safe range", () =>
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const error = yield* sql`SELECT ${BEYOND_SAFE_INTEGER}::int8 AS id`.pipe(
        Effect.flip,
      );
      assert.isTrue(SqlError.isSqlError(error));
      assert.include(String(error.reason.cause), SAFE_RANGE_MESSAGE);
    }),
  );

  it.effect("round-trips a jsonb parameter built with sql.json", () =>
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const value = { list: [1, "two", { three: null }], nested: { ok: true } };
      const rows = yield* sql<{
        value: unknown;
      }>`SELECT ${sql.json(value)}::jsonb AS value`;
      assert.deepStrictEqual(rows[0]?.value, value);
    }),
  );

  it.effect("serializes timestamptz to the ISO string pg produced", () =>
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const query =
        "SELECT '2026-09-29 10:11:12.345+05:30'::timestamptz AS created_at";
      const rows = yield* sql<{ created_at: Date }>`${sql.unsafe(query)}`;
      const fixture = createFixturePool();
      const expected = yield* Effect.promise(() => fixture.query(query)).pipe(
        Effect.ensuring(Effect.promise(() => fixture.end())),
      );
      assert.instanceOf(rows[0]?.created_at, Date);
      assert.strictEqual(
        JSON.stringify(rows[0]),
        JSON.stringify(expected.rows[0]),
      );
      assert.strictEqual(
        JSON.stringify(rows[0]),
        '{"created_at":"2026-09-29T04:41:12.345Z"}',
      );
    }),
  );

  // Generated columns (messages.search_vector, sql/009) are derived by
  // Postgres for its indexes; reads list MESSAGE_COLUMNS and never fetch them.
  it.effect(
    "has a row schema field for every stored column of every table",
    () =>
      Effect.gen(function* () {
        const sql = yield* PgClient.PgClient;
        for (const [table, schema] of Object.entries(rowSchemas)) {
          const columns = yield* sql<{
            column_name: string;
          }>`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ${table} AND is_generated = 'NEVER' ORDER BY ordinal_position`;
          assert.deepStrictEqual(
            Object.keys(schema.fields).sort(),
            columns.map((column) => column.column_name).sort(),
            table,
          );
        }
      }),
  );
});
