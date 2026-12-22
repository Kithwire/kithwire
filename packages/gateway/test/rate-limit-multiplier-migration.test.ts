import { afterAll, expect, it } from "vitest";
import { createFixturePool } from "./helpers/database";
import {
  applyMigrations,
  migrationFiles,
  privateSchema,
} from "./helpers/legacy-schema";

// Migration 019 adds users.rate_limit_multiplier under the ACCESS EXCLUSIVE
// lock every ADD COLUMN takes, so it must not read the table: the constant
// default is catalog-only and the range CHECK is added NOT VALID. Migration
// 020 validates it in its own transaction under SHARE UPDATE EXCLUSIVE, which
// lets reads and writes of users continue while it scans.
const ADD_COLUMN = "019_user_rate_limit_multiplier.sql";
const VALIDATE = "020_validate_user_rate_limit_multiplier.sql";
const USERS = 20_000;

const pool = createFixturePool();
const { schema, inSchema } = privateSchema(pool, "kithwire_multiplier");

afterAll(async () => {
  await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await pool.end();
});

// Sequential scans of the schema's users table, as the statistics report
// them once flushed.
const usersScans = () =>
  inSchema(async (client) => {
    await client.query("SELECT pg_stat_force_next_flush()");
    await client.query("SELECT pg_stat_clear_snapshot()");
    const { rows } = await client.query(
      "SELECT seq_scan FROM pg_stat_user_tables WHERE schemaname = $1 AND relname = 'users'",
      [schema],
    );
    return Number(rows[0].seq_scan);
  });

// The locks on the schema's users table held by the given backend.
const usersLocks = (pid: number) =>
  pool
    .query(
      `SELECT l.mode FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE l.pid = $1 AND n.nspname = $2 AND c.relname = 'users' AND l.granted`,
      [pid, schema],
    )
    .then(({ rows }) => rows.map((row) => row.mode as string).sort());

it("adds the column without reading users, then validates the range without blocking writes", async () => {
  const files = await migrationFiles();
  const before = files.slice(0, files.indexOf(ADD_COLUMN));
  await inSchema(async (client) => {
    await client.query(`CREATE SCHEMA ${schema}`);
    await applyMigrations(client, before);
    await client.query(
      "INSERT INTO users (application_id,id) SELECT 'default', 'user-' || n FROM generate_series(1,$1) n",
      [USERS],
    );
  });

  const scansBefore = await usersScans();
  await inSchema(async (client) => {
    await client.query("BEGIN");
    const pid = (await client.query("SELECT pg_backend_pid() AS pid")).rows[0]
      .pid;
    await applyMigrations(client, [ADD_COLUMN]);
    expect(await usersLocks(pid)).toContain("AccessExclusiveLock");
    await client.query("COMMIT");
  });
  expect(await usersScans()).toBe(scansBefore);

  await inSchema(async (validator) => {
    await validator.query("BEGIN");
    const pid = (await validator.query("SELECT pg_backend_pid() AS pid"))
      .rows[0].pid;
    await applyMigrations(validator, [VALIDATE]);
    expect(await usersLocks(pid)).toEqual(["ShareUpdateExclusiveLock"]);
    // While the validation holds its lock, another session reads and writes.
    await inSchema(async (writer) => {
      await writer.query("SET lock_timeout = '2s'");
      await writer.query(
        "UPDATE users SET rate_limit_multiplier = 3 WHERE id = 'user-1'",
      );
      await writer.query(
        "INSERT INTO users (application_id,id) VALUES ('default','during-validation')",
      );
    });
    await validator.query("COMMIT");
  });

  const { rows } = await inSchema((client) =>
    client.query(
      "SELECT convalidated FROM pg_constraint WHERE conname = 'users_rate_limit_multiplier_check' AND connamespace = $1::regnamespace",
      [schema],
    ),
  );
  expect(rows).toEqual([{ convalidated: true }]);
  await expect(
    inSchema((client) =>
      client.query(
        "UPDATE users SET rate_limit_multiplier = 0 WHERE id = 'user-2'",
      ),
    ),
  ).rejects.toThrow(/users_rate_limit_multiplier_check/);
});
