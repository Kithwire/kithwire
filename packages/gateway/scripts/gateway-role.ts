import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { config } from "dotenv";
import pg from "pg";

// The role a deployed gateway connects as: it reads and writes Kithwire's rows
// and can do nothing to the schema. Run after `db:migrate`, as the role that
// migrates (DATABASE_URL), naming the URL the gateway will use
// (GATEWAY_DATABASE_URL). Safe to repeat, which is also how the role's
// password is rotated: it is set to the URL's on every run.
//
// What the gateway needs, and all it gets: CONNECT, USAGE on the schema,
// SELECT/INSERT/UPDATE/DELETE on its tables (SELECT alone on
// schema_migrations) and USAGE/SELECT on their sequences, now and for
// whatever a later migration creates. LISTEN, NOTIFY, advisory locks and the
// dispatcher's session settings need no grant.

config({
  path: resolve(import.meta.dirname, "../../../.env"),
  quiet: true,
});

const ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;
// Unchanged by SASLprep, so the verifier below is the one Postgres would make.
const PASSWORD = /^[\x21-\x7e]+$/;

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
};

interface GatewayLogin {
  readonly role: string;
  readonly password: string;
  readonly database: string;
}

function gatewayLogin(url: string): GatewayLogin {
  const parsed = new URL(url);
  const role = decodeURIComponent(parsed.username);
  const password = decodeURIComponent(parsed.password);
  if (!ROLE_NAME.test(role))
    throw new Error(
      "GATEWAY_DATABASE_URL must name a role of lowercase letters, digits and '_'",
    );
  if (!PASSWORD.test(password))
    throw new Error(
      "GATEWAY_DATABASE_URL must carry a password of printable ASCII characters",
    );
  return {
    role,
    password,
    database: decodeURIComponent(parsed.pathname.slice(1)),
  };
}

// What `CREATE ROLE … PASSWORD` stores for a SCRAM-SHA-256 password
// (RFC 5802), computed here so the password itself is in no statement:
// Postgres logs a failed statement's text.
function scramVerifier(password: string): string {
  const salt = randomBytes(16);
  const iterations = 4096;
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const keyed = (label: string) =>
    createHmac("sha256", salted).update(label).digest();
  const storedKey = createHash("sha256").update(keyed("Client Key")).digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey.toString("base64")}:${keyed("Server Key").toString("base64")}`;
}

interface Session {
  readonly owner: string;
  readonly database: string;
  readonly schema: string;
  readonly migrated: boolean;
}

interface ExistingRole {
  readonly privileged: boolean;
  readonly member: boolean;
}

const quoted = pg.escapeIdentifier;

async function refuseUnsuitable(
  client: pg.Client,
  { role, database }: GatewayLogin,
  session: Session,
): Promise<boolean> {
  if (!session.migrated)
    throw new Error("No schema_migrations table: run db:migrate first");
  if (database !== session.database)
    throw new Error(
      `GATEWAY_DATABASE_URL names database ${database}; DATABASE_URL is ${session.database}`,
    );
  if (role === session.owner)
    throw new Error(
      `${role} is the role that migrates: the gateway needs a role of its own`,
    );
  const { rows } = await client.query<ExistingRole>(
    `SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls AS privileged,
            EXISTS (SELECT 1 FROM pg_auth_members WHERE member = pg_roles.oid) AS member
     FROM pg_roles WHERE rolname = $1`,
    [role],
  );
  const existing = rows[0];
  if (existing?.privileged || existing?.member)
    throw new Error(
      `Role ${role} exists with more than a gateway may hold (an attribute or a role membership): name another role`,
    );
  return existing !== undefined;
}

async function grant(
  client: pg.Client,
  { role, password }: GatewayLogin,
  session: Session,
  exists: boolean,
) {
  const gateway = quoted(role);
  const schema = quoted(session.schema);
  const later = `ALTER DEFAULT PRIVILEGES FOR ROLE ${quoted(session.owner)} IN SCHEMA ${schema}`;
  const statements = [
    `${exists ? "ALTER" : "CREATE"} ROLE ${gateway} WITH LOGIN PASSWORD ${pg.escapeLiteral(scramVerifier(password))}`,
    `GRANT CONNECT ON DATABASE ${quoted(session.database)} TO ${gateway}`,
    `GRANT USAGE ON SCHEMA ${schema} TO ${gateway}`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${schema} TO ${gateway}`,
    `REVOKE INSERT, UPDATE, DELETE ON ${schema}.schema_migrations FROM ${gateway}`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${schema} TO ${gateway}`,
    `${later} GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${gateway}`,
    `${later} GRANT USAGE, SELECT ON SEQUENCES TO ${gateway}`,
  ];
  for (const statement of statements) await client.query(statement);
}

// The gateway's own URL must work before a gateway is started with it.
async function signInAsGateway(url: string) {
  const gateway = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: 5000,
  });
  await gateway.connect();
  try {
    await gateway.query("SELECT 1 FROM applications LIMIT 1");
  } finally {
    await gateway.end();
  }
}

async function provision() {
  const gatewayUrl = required("GATEWAY_DATABASE_URL");
  const login = gatewayLogin(gatewayUrl);
  const client = new pg.Client({
    connectionString: required("DATABASE_URL"),
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  try {
    const { rows } = await client.query<Session>(
      `SELECT current_user AS owner, current_database() AS database, current_schema() AS schema,
              to_regclass('schema_migrations') IS NOT NULL AS migrated`,
    );
    const session = rows[0]!;
    await client.query("BEGIN");
    try {
      // Role and grant changes of two deploys at once would collide.
      await client.query("SELECT pg_advisory_xact_lock(70785702)");
      const exists = await refuseUnsuitable(client, login, session);
      await grant(client, login, session, exists);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
    await signInAsGateway(gatewayUrl);
    console.log(
      `Role ${login.role} reads and writes Kithwire's tables in ${session.database}; it owns nothing and cannot change the schema.`,
    );
  } finally {
    await client.end();
  }
}

provision().catch((error: unknown) => {
  // The message only: a pg error object can carry the failed statement.
  console.error(error instanceof Error ? error.message : "Provisioning failed");
  process.exitCode = 1;
});
