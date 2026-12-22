import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import type { Pool, PoolClient } from "pg";
import { afterAll, beforeAll } from "vitest";
import { createFixturePool, DATABASE_URL } from "./database";
import { startTestGateway, type TestGateway } from "./gateway";
import { adminRequest } from "./admin-auth";

// Ids the schema allowed before migration 006 and still holds.
export const LEGACY_USER_IDS = [
  "user/42",
  "用户/患者",
  "reader%legacy",
  "sender with spaces",
  "o'brien",
  "legacy!*(user)",
];

const SQL_DIRECTORY = new URL("../../sql/", import.meta.url);
const IDENTITIES_MIGRATION = "006_applications_and_sessions.sql";

// Every migration file, in the order `pnpm db:migrate` applies them.
export const migrationFiles = async () =>
  (await readdir(SQL_DIRECTORY)).filter((name) => name.endsWith(".sql")).sort();

// Applies `files` in order on `client`, in its current search_path.
export const applyMigrations = (
  client: PoolClient,
  files: ReadonlyArray<string>,
) =>
  files.reduce(async (previous, file) => {
    await previous;
    await client.query(await readFile(new URL(file, SQL_DIRECTORY), "utf8"));
  }, Promise.resolve());

// A uniquely named schema of the test database, for migrations to run in as
// on a fresh install, and a way to run queries in it. The caller creates it
// (`CREATE SCHEMA`) and drops it.
export function privateSchema(pool: Pool, prefix: string) {
  const schema = `${prefix}_${randomUUID().replaceAll("-", "")}`;
  const inSchema = async <T>(run: (client: PoolClient) => Promise<T>) => {
    const client = await pool.connect();
    try {
      await client.query(`SET search_path TO ${schema}`);
      return await run(client);
    } finally {
      await client.query("RESET search_path");
      client.release();
    }
  };
  return { schema, inSchema };
}

// A gateway over a private schema migrated as a legacy install was: channel
// members with unrestricted ids written before migration 006, then every
// later migration. Being private, the schema also isolates the triggers and
// tables a suite adds.
export function useLegacySchemaGateway() {
  const pool = createFixturePool();
  const { schema, inSchema } = privateSchema(pool, "kithwire_legacy");
  let gateway: TestGateway | undefined;

  beforeAll(async () => {
    const files = await migrationFiles();
    const split = files.indexOf(IDENTITIES_MIGRATION);
    await inSchema(async (client) => {
      await client.query(`CREATE SCHEMA ${schema}`);
      await applyMigrations(client, files.slice(0, split));
      const channel = randomUUID();
      await client.query("INSERT INTO channels(id,type) VALUES ($1,'legacy')", [
        channel,
      ]);
      for (const id of LEGACY_USER_IDS)
        await client.query(
          "INSERT INTO channel_participants(channel_id,user_id,role) VALUES ($1,$2,'admin')",
          [channel, id],
        );
      await applyMigrations(client, files.slice(split));
    });
    const url = new URL(DATABASE_URL);
    url.searchParams.set("options", `-c search_path=${schema}`);
    gateway = await startTestGateway({ databaseUrl: url.toString() });
  }, 15000);

  afterAll(async () => {
    await gateway?.stop();
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.end();
  });

  const started = () => {
    if (!gateway) throw new Error("The legacy schema gateway has not started");
    return gateway;
  };

  return {
    pool,
    inSchema,
    get gateway() {
      return started();
    },
    admin: (method: string, path: string, body?: unknown) =>
      adminRequest(started(), method, path, body),
  };
}
