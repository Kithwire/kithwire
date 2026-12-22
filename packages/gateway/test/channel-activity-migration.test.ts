import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { createFixturePool } from "./helpers/database";
import {
  applyMigrations,
  migrationFiles,
  privateSchema,
} from "./helpers/legacy-schema";

// Migration 015 backfills channel_activity from the Messages an existing
// install holds, as the outbox dispatcher would have recorded them.
const ACTIVITY_MIGRATION = "015_channel_activity.sql";

const pool = createFixturePool();
const { schema, inSchema } = privateSchema(pool, "kithwire_activity");

afterAll(async () => {
  await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await pool.end();
});

it("records each Channel's newest Message, deleted or not, and nothing for a Channel without one", async () => {
  const files = await migrationFiles();
  const split = files.indexOf(ACTIVITY_MIGRATION);
  const seeded = await inSchema(async (client) => {
    await client.query(`CREATE SCHEMA ${schema}`);
    await applyMigrations(client, files.slice(0, split));
    await client.query(
      "INSERT INTO applications (id,name) VALUES ('alpha','Alpha')",
    );
    const channel = async (app: string) =>
      (
        await client.query(
          "INSERT INTO channels (application_id,type) VALUES ($1,'support') RETURNING id",
          [app],
        )
      ).rows[0].id as string;
    const message = (channelId: string, at: string, deleted = false) =>
      client.query(
        "INSERT INTO messages (channel_id,sender_id,content,client_msg_id,is_deleted,created_at) VALUES ($1,'pat','hi',$2,$3,$4)",
        [channelId, randomUUID(), deleted, at],
      );
    const busy = await channel("alpha");
    const quiet = await channel("default");
    await channel("alpha");
    await message(busy, "2026-01-01T00:00:00Z");
    await message(busy, "2026-01-02T00:00:00Z");
    await message(quiet, "2026-01-03T00:00:00Z");
    // The newest Message of `busy`, deleted since: creation still counts.
    await message(busy, "2026-01-04T00:00:00Z", true);
    await applyMigrations(client, [ACTIVITY_MIGRATION]);
    const { rows } = await client.query(
      "SELECT channel_id, application_id, last_message_at FROM channel_activity ORDER BY last_message_at",
    );
    return { rows, busy, quiet };
  });
  expect(seeded.rows).toEqual([
    {
      channel_id: seeded.quiet,
      application_id: "default",
      last_message_at: new Date("2026-01-03T00:00:00Z"),
    },
    {
      channel_id: seeded.busy,
      application_id: "alpha",
      last_message_at: new Date("2026-01-04T00:00:00Z"),
    },
  ]);
});
