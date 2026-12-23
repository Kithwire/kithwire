import pg from "pg";

export const DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://kithwire:kithwire@localhost:5432/kithwire";

// Children before parents, so each DELETE satisfies its foreign keys.
const DOMAIN_TABLES = [
  "push_events",
  "push_deliveries",
  "push_devices",
  "push_configs",
  "webhook_events",
  "webhook_deliveries",
  "webhook_endpoints",
  "message_outbox",
  "channel_dispatch_watermarks",
  "attachments",
  "upload_reservations",
  "read_receipts",
  "messages",
  "channel_participants",
  // After the participants: deleting them marks it (migration 021).
  "membership_deletion_watermark",
  "channel_activity",
  "channels",
  "sessions",
  "users",
  "api_keys",
  "audit_events",
  "operator_roles",
  "operator_verifications",
  "operator_sessions",
  "operator_accounts",
  "operators",
] as const;

const DEFAULT_APP_POLICY = JSON.stringify({
  preset: "collaborative",
  allow: { member: ["channel.update", "member.add", "member.remove"] },
});

const RESET_DELETES_SQL = [
  ...DOMAIN_TABLES.map((table) => `DELETE FROM ${table}`),
  "DELETE FROM applications WHERE id <> 'default'",
].join(";\n");

let sharedPool: pg.Pool | undefined;

export function getSharedFixturePool(): pg.Pool {
  if (!sharedPool) {
    sharedPool = new pg.Pool({
      connectionString: DATABASE_URL,
      max: 2,
      connectionTimeoutMillis: 1000,
      allowExitOnIdle: true,
    });
  }
  return sharedPool;
}

export function createFixturePool(): pg.Pool {
  return new pg.Pool({ connectionString: DATABASE_URL });
}

function unreachableError(cause: unknown): Error {
  const target = new URL(DATABASE_URL);
  if (target.password) target.password = "REDACTED";
  return new Error(
    `Test Postgres is unreachable at ${target}. Start Postgres or set TEST_DATABASE_URL.`,
    { cause },
  );
}

export async function resetDatabase(): Promise<void> {
  let client: pg.PoolClient;
  try {
    client = await getSharedFixturePool().connect();
  } catch (cause) {
    throw unreachableError(cause);
  }
  try {
    await client.query("BEGIN");
    await client.query(RESET_DELETES_SQL);
    await client.query(
      `UPDATE applications SET name = 'Default', policy = $1,
         session_ttl_seconds = DEFAULT, session_max_ttl_seconds = DEFAULT
       WHERE id = 'default'`,
      [DEFAULT_APP_POLICY],
    );
    await client.query("COMMIT");
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw cause;
  } finally {
    client.release();
  }
}

export async function probeDatabase(): Promise<void> {
  const client = new pg.Client({
    connectionString: DATABASE_URL,
    connectionTimeoutMillis: 1000,
    query_timeout: 1000,
  });
  try {
    await client.connect();
    await client.query("SELECT 1");
  } catch (cause) {
    throw unreachableError(cause);
  } finally {
    await client.end();
  }
}
