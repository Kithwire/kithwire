import { createHash, randomBytes } from "node:crypto";
import { Redacted } from "effect";
import pg from "pg";
import { KEY_GRANTABLE_ACTIONS } from "../../src/auth/admin-actions";
import {
  API_KEY_DISPLAY_LENGTH,
  apiKeyHash,
} from "../../src/auth/api-key-secret";
import { isApplicationId } from "../../src/auth/identifiers";
import { DATABASE_URL } from "./database";
import type { TestGateway } from "./gateway";

// One small pool per database (a suite may run its gateway over a private
// schema), closed with the test process.
const pools = new Map<string, pg.Pool>();
const poolFor = (databaseUrl: string) => {
  let pool = pools.get(databaseUrl);
  if (pool === undefined) {
    pool = new pg.Pool({
      connectionString: databaseUrl,
      max: 2,
      allowExitOnIdle: true,
    });
    pools.set(databaseUrl, pool);
  }
  return pool;
};

export const adminPath = (app: string, suffix = "") =>
  `/admin/v1/applications/${app}${suffix}`;

export const randomApiKeySecret = () =>
  `kithwire_sk_${randomBytes(32).toString("base64url")}`;

export interface ProvisionedApiKey {
  readonly id: string;
  readonly secret: string;
}

export interface ApiKeyOptions {
  readonly name?: string;
  readonly grants?: ReadonlyArray<string>;
  readonly expiresAt?: Date | null;
  readonly secret?: string;
}

// Writes an API key of `app` straight into the database, as
// `pnpm apikey:create` does.
export async function provisionApiKey(
  app: string,
  {
    name = `test-${randomBytes(6).toString("hex")}`,
    grants = KEY_GRANTABLE_ACTIONS,
    expiresAt = null,
    secret = randomApiKeySecret(),
  }: ApiKeyOptions = {},
  databaseUrl = DATABASE_URL,
): Promise<ProvisionedApiKey> {
  const { rows } = await poolFor(databaseUrl).query(
    "INSERT INTO api_keys (application_id,name,prefix,secret_hash,grants,expires_at) VALUES ($1,$2,$3,decode($4,'hex'),$5,$6) RETURNING id",
    [
      app,
      name,
      secret.slice(0, API_KEY_DISPLAY_LENGTH),
      apiKeyHash(secret),
      grants,
      expiresAt,
    ],
  );
  return { id: rows[0].id, secret };
}

// The key every helper call of `app` uses: all grantable actions, its secret
// derived from the application so it survives resetDatabase.
const fullAccessSecret = (app: string) =>
  `kithwire_sk_${createHash("sha256").update(`kithwire-test:${app}`).digest("base64url")}`;

// Ensures `app`'s full-access key exists, unrevoked and unexpired, and returns
// its secret; the default application's when `app` is not one (a path the
// gateway refuses before reading any key).
export async function fullAccessKey(
  app: string,
  databaseUrl = DATABASE_URL,
): Promise<string> {
  const owner = isApplicationId(app) ? app : "default";
  const secret = fullAccessSecret(owner);
  const { rowCount } = await poolFor(databaseUrl).query(
    `INSERT INTO api_keys (application_id,name,prefix,secret_hash,grants)
     SELECT id,'kithwire-test-full-access',$2,decode($3,'hex'),$4 FROM applications WHERE id = $1
     ON CONFLICT (secret_hash) DO UPDATE SET revoked_at = NULL, expires_at = NULL, grants = EXCLUDED.grants`,
    [
      owner,
      secret.slice(0, API_KEY_DISPLAY_LENGTH),
      apiKeyHash(secret),
      KEY_GRANTABLE_ACTIONS,
    ],
  );
  return rowCount === 0 && owner !== "default"
    ? fullAccessKey("default", databaseUrl)
    : secret;
}

export const adminHeaders = (secret: string) => ({
  "Content-Type": "application/json",
  Authorization: `Bearer ${secret}`,
});

// The application segment of an Admin API path.
const applicationOf = (path: string) => path.split("/")[4] ?? "";

// A request with the full-access key of the path's application to the
// gateway at `httpUrl`, whose database is `databaseUrl`.
export async function adminFetch(
  httpUrl: string,
  method: string,
  path: string,
  body?: unknown,
  databaseUrl = DATABASE_URL,
): Promise<Response> {
  const secret = await fullAccessKey(applicationOf(path), databaseUrl);
  return fetch(httpUrl + path, {
    method,
    headers: adminHeaders(secret),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

// adminFetch against a started test gateway and its own database.
export const adminRequest = (
  gateway: TestGateway,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> =>
  adminFetch(
    gateway.httpUrl,
    method,
    path,
    body,
    Redacted.value(gateway.config.databaseUrl),
  );
