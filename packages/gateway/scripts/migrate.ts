import { readdir, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import pg from "pg";
import { config } from "dotenv";

config({
  path: resolve(import.meta.dirname, "../../../.env"),
  quiet: true,
});
const databaseUrl = process.env["DATABASE_URL"];
if (!databaseUrl)
  throw new Error("Missing required environment variable: DATABASE_URL");
const client = new pg.Client({
  connectionString: databaseUrl,
  connectionTimeoutMillis: 5000,
});
const sqlDirectory = pathToFileURL(
  `${resolve(import.meta.dirname, "../sql")}/`,
);

// Adopt only complete, known legacy migrations. A partial legacy installation
// must be repaired explicitly rather than silently marked as migrated.
const legacyObjects: Record<
  string,
  { relations?: string[]; triggers?: string[] }
> = {
  "001_schema.sql": {
    relations: [
      "channels",
      "channel_participants",
      "messages",
      "read_receipts",
      "attachments",
    ],
  },
  "002_triggers.sql": {
    triggers: ["trg_message_notify", "trg_membership_notify"],
  },
  "003_indexes.sql": {
    relations: [
      "idx_messages_channel_id",
      "idx_messages_fts",
      "idx_channels_type_status",
      "idx_participants_user_id",
      "idx_read_receipts_channel",
    ],
  },
  "004_message_update_trigger.sql": { triggers: ["trg_message_update_notify"] },
};

const isPresent = async (query: string, name: string) =>
  (await client.query(query, [name])).rows[0].present === true;

const RELATION_PRESENT = "SELECT to_regclass($1) IS NOT NULL AS present";
const TRIGGER_PRESENT = `SELECT EXISTS (
  SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE t.tgname = $1 AND n.nspname = current_schema() AND NOT t.tgisinternal
) AS present`;

// How many of a known legacy migration's objects already exist, of how many.
async function legacyObjectsFound(name: string) {
  const { relations = [], triggers = [] } = legacyObjects[name] ?? {};
  let found = 0;
  for (const relation of relations)
    if (await isPresent(RELATION_PRESENT, relation)) found++;
  for (const trigger of triggers)
    if (await isPresent(TRIGGER_PRESENT, trigger)) found++;
  return { found, expected: relations.length + triggers.length };
}

// Applies one migration, or adopts it when a complete legacy install already
// has its objects, and records it; returns what it did.
async function applyMigration(name: string) {
  const { found, expected } = await legacyObjectsFound(name);
  if (found > 0 && found !== expected)
    throw new Error(
      `Partial legacy migration ${name}: found ${found}/${expected} objects; repair the schema before retrying`,
    );
  if (found === 0)
    await client.query(await readFile(new URL(name, sqlDirectory), "utf8"));
  await client.query("INSERT INTO schema_migrations(name) VALUES ($1)", [name]);
  return found === 0 ? "apply" : "adopt";
}

// Each migration in its own transaction, skipping the recorded ones.
async function runMigration(name: string) {
  await client.query("BEGIN");
  try {
    const applied = await client.query(
      "SELECT 1 FROM schema_migrations WHERE name = $1",
      [name],
    );
    const outcome = applied.rowCount ? "skip" : await applyMigration(name);
    await client.query("COMMIT");
    console.log(`${outcome} ${name}`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function migrate() {
  try {
    await client.connect();
    // Serialize concurrent deploys, including creation of the tracking table.
    await client.query("SELECT pg_advisory_lock(70785701)");
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
    const files = (await readdir(sqlDirectory))
      .filter((name) => name.endsWith(".sql"))
      .sort();
    for (const name of files) await runMigration(name);
  } finally {
    await client.end(); // releases the session advisory lock, including on failure
  }
}
migrate().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
