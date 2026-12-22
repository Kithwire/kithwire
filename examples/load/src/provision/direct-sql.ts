import { Result } from "effect";
import pg from "pg";
import {
  issueSessionToken,
  SigningKeys,
} from "../../../../packages/gateway/src/auth/keys";
import { decodeSecretJson } from "../../../../packages/gateway/src/auth/secret-json";
import { chunk } from "../concurrency";
import type { ProvisionedFixture } from "./service-api";
import type { FixturePlan, PlannedChannel, PlannedUser } from "./shapes";

const ISSUER = "load-direct-sql";
const ROWS_PER_STATEMENT = 5000;

export interface DirectSqlOptions {
  databaseUrl: string;
  applicationId: string;
  signingKeys: string;
  nowMs: number;
}

async function collaborativePolicy(client: pg.Client, app: string) {
  const result = await client.query<{ session_ttl_seconds: number }>(
    `UPDATE applications SET policy = '{"preset":"collaborative"}', policy_version = policy_version + 1, updated_at = NOW()
     WHERE id = $1 RETURNING session_ttl_seconds`,
    [app],
  );
  const ttl = result.rows[0]?.session_ttl_seconds;
  if (ttl === undefined)
    throw new Error(
      `Application "${app}" does not exist; create it with pnpm app:create ${app} <name>`,
    );
  return ttl;
}

async function insertUsers(
  client: pg.Client,
  app: string,
  users: PlannedUser[],
) {
  for (const rows of chunk(users, ROWS_PER_STATEMENT))
    await client.query(
      `INSERT INTO users (application_id, id, nickname, metadata)
       SELECT $1, u.id, u.id, CASE WHEN u.role = 'agent' THEN '{"agent":true}'::jsonb ELSE '{}'::jsonb END
       FROM unnest($2::text[], $3::text[]) AS u(id, role)
       ON CONFLICT (application_id, id) DO UPDATE SET status = 'active', updated_at = NOW()`,
      [app, rows.map((user) => user.id), rows.map((user) => user.role)],
    );
}

async function insertSessions(
  client: pg.Client,
  app: string,
  users: PlannedUser[],
  expiresAt: number,
): Promise<Map<string, string>> {
  const sessions = new Map<string, string>();
  for (const rows of chunk(users, ROWS_PER_STATEMENT)) {
    const result = await client.query<{ id: string; user_id: string }>(
      `INSERT INTO sessions (application_id, user_id, issued_by, expires_at)
       SELECT $1, u, $2, $3 FROM unnest($4::text[]) AS u RETURNING id, user_id`,
      [app, ISSUER, new Date(expiresAt), rows.map((user) => user.id)],
    );
    for (const row of result.rows) sessions.set(row.user_id, row.id);
  }
  return sessions;
}

async function insertChannels(
  client: pg.Client,
  app: string,
  channels: PlannedChannel[],
): Promise<string[]> {
  const ids: string[] = [];
  for (const rows of chunk(channels, ROWS_PER_STATEMENT)) {
    const result = await client.query<{ id: string }>(
      `INSERT INTO channels (application_id, type)
       SELECT $1, t FROM unnest($2::text[]) AS t RETURNING id`,
      [app, rows.map((channel) => channel.type)],
    );
    ids.push(...result.rows.map((row) => row.id));
  }
  return ids;
}

async function insertParticipants(
  client: pg.Client,
  app: string,
  channels: PlannedChannel[],
  ids: string[],
) {
  const rows = channels.flatMap((channel, index) =>
    channel.members.map((member) => ({ channelId: ids[index]!, ...member })),
  );
  for (const batch of chunk(rows, ROWS_PER_STATEMENT))
    await client.query(
      `INSERT INTO channel_participants (application_id, channel_id, user_id, role)
       SELECT $1, p.channel_id, p.user_id, p.role
       FROM unnest($2::uuid[], $3::text[], $4::text[]) AS p(channel_id, user_id, role)`,
      [
        app,
        batch.map((row) => row.channelId),
        batch.map((row) => row.userId),
        batch.map((row) => row.role),
      ],
    );
}

/**
 * Bulk rows in one transaction, for runs too large for the service API. Tokens
 * are signed offline with the gateway's own issueSessionToken; the session's
 * expires_at is whole seconds because the gateway compares it with exp × 1000.
 */
export async function provisionViaSql(
  plan: FixturePlan,
  options: DirectSqlOptions,
): Promise<ProvisionedFixture> {
  const keys = Result.getOrThrowWith(
    decodeSecretJson(SigningKeys, options.signingKeys),
    (problem) => new Error(`SESSION_SIGNING_KEYS ${problem}`),
  );
  const app = options.applicationId;
  const client = new pg.Client({ connectionString: options.databaseUrl });
  await client.connect();
  try {
    await client.query("BEGIN");
    const ttlSeconds = await collaborativePolicy(client, app);
    const nowSeconds = Math.floor(options.nowMs / 1000);
    const expiresAt = (nowSeconds + ttlSeconds) * 1000;
    await insertUsers(client, app, plan.users);
    const sessions = await insertSessions(client, app, plan.users, expiresAt);
    const ids = await insertChannels(client, app, plan.channels);
    await insertParticipants(client, app, plan.channels, ids);
    await client.query("COMMIT");
    const users = plan.users.map((user) => ({
      id: user.id,
      role: user.role,
      token: issueSessionToken(
        {
          applicationId: app,
          userId: user.id,
          sessionId: sessions.get(user.id)!,
          expiresAt,
        },
        keys,
        nowSeconds,
      ),
    }));
    const channels = plan.channels.map((channel, index) => ({
      id: ids[index]!,
      members: channel.members.map((member) => member.userId),
    }));
    return { users, channels, expiresAt };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}
