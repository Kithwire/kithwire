import { randomBytes } from "node:crypto";
import pg from "pg";
import { KEY_GRANTABLE_ACTIONS } from "../../../gateway/src/auth/admin-actions";
import {
  API_KEY_DISPLAY_LENGTH,
  apiKeyHash,
} from "../../../gateway/src/auth/api-key-secret";
import { randomApiKeySecret } from "../../../gateway/test/helpers/admin-auth";
import {
  DATABASE_URL,
  probeDatabase,
} from "../../../gateway/test/helpers/database";
import {
  startTestGateway,
  type TestConfigOverrides,
  type TestGateway,
} from "../../../gateway/test/helpers/gateway";
import {
  applyMigrations,
  migrationFiles,
} from "../../../gateway/test/helpers/legacy-schema";

export interface PrivateGateway {
  readonly gateway: TestGateway;
  /**
   * Creates an Application and its first API key, holding every grant, as
   * `pnpm app:create` and `pnpm apikey:create` do; resolves the key.
   */
  application(
    id: string,
    name: string,
  ): Promise<{ keyId: string; secret: string }>;
  stop(): Promise<void>;
}

/**
 * The real gateway (the gateway suites' own harness) over a migrated database
 * created for this suite beside TEST_DATABASE_URL's and dropped with it. The
 * gateway suites clear the shared test database and count its notifications,
 * and Turbo runs them at the same time as this package's tests, so this suite
 * never touches that database.
 */
export async function startPrivateGateway(
  overrides: TestConfigOverrides = {},
): Promise<PrivateGateway> {
  await probeDatabase();
  const name = `kithwire_server_sdk_${randomBytes(6).toString("hex")}`;
  const shared = new pg.Client({ connectionString: DATABASE_URL });
  await shared.connect();
  await shared.query(`CREATE DATABASE ${name}`);
  const url = new URL(DATABASE_URL);
  url.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: url.href, max: 1 });
  // DROP DATABASE ... WITH (FORCE) can race with pool.end()'s closing socket
  // and deliver 57P01 after pg.Pool detaches its own listener.
  pool.on("error", () => {});
  pool.on("connect", (pgClient) => {
    pgClient.on("error", () => {});
  });
  const client = await pool.connect();
  try {
    await applyMigrations(client, await migrationFiles());
  } finally {
    client.release();
  }
  // The Console's Operators are not this SDK's callers; a small footprint
  // leaves the server's connections to the suites running beside this one.
  const gateway = await startTestGateway({
    databaseUrl: url.href,
    console: { enabled: false },
    dbPoolMax: 2,
    dbReadPoolMax: 2,
    listenerConnections: 1,
    ...overrides,
  });
  return {
    gateway,
    application: async (id, applicationName) => {
      const secret = randomApiKeySecret();
      await pool.query("INSERT INTO applications (id,name) VALUES ($1,$2)", [
        id,
        applicationName,
      ]);
      const { rows } = await pool.query<{ id: string }>(
        "INSERT INTO api_keys (application_id,name,prefix,secret_hash,grants) VALUES ($1,'full-access',$2,decode($3,'hex'),$4) RETURNING id",
        [
          id,
          secret.slice(0, API_KEY_DISPLAY_LENGTH),
          apiKeyHash(secret),
          KEY_GRANTABLE_ACTIONS,
        ],
      );
      const keyId = rows[0]?.id;
      if (keyId === undefined) throw new Error("The API key was not written");
      return { keyId, secret };
    },
    stop: async () => {
      await gateway.stop();
      await pool.end();
      await shared.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await shared.end();
    },
  };
}
