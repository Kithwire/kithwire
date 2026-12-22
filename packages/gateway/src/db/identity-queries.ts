import type { PgClient } from "@effect/sql-pg";
import { Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { ChannelStatus, Policy } from "../auth/policy";
import { JsonbObjectColumn, TimestamptzColumn } from "./columns";

export const ApplicationRow = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  policy: Policy,
  policy_version: Schema.Int,
  session_ttl_seconds: Schema.Int,
  session_max_ttl_seconds: Schema.Int,
  created_at: TimestamptzColumn,
  updated_at: TimestamptzColumn,
});
export type ApplicationRow = typeof ApplicationRow.Type;

export const UserStatus = Schema.Literals(["active", "disabled"]);
export type UserStatus = typeof UserStatus.Type;

export const UserRow = Schema.Struct({
  application_id: Schema.String,
  id: Schema.String,
  nickname: Schema.NullOr(Schema.String),
  profile_url: Schema.NullOr(Schema.String),
  metadata: JsonbObjectColumn,
  status: UserStatus,
  rate_limit_multiplier: Schema.Int,
  created_at: TimestamptzColumn,
  updated_at: TimestamptzColumn,
});
export type UserRow = typeof UserRow.Type;

// Multiplies every per-User rate limit of a User (migration 019,
// src/rate-limit/user-rate-limits.ts); 1 keeps the configured limits.
export const RATE_LIMIT_MULTIPLIER_MAX = 100;
export const RateLimitMultiplier = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: RATE_LIMIT_MULTIPLIER_MAX }),
);

// Only the fields present are changed.
export const UserUpdates = Schema.Struct({
  nickname: Schema.optional(Schema.String),
  profile_url: Schema.optional(Schema.String),
  metadata: Schema.optional(JsonbObjectColumn),
  rate_limit_multiplier: Schema.optional(RateLimitMultiplier),
});
export type UserUpdates = typeof UserUpdates.Type;

const UserKey = Schema.Struct({ app: Schema.String, id: Schema.String });
const UserChange = Schema.Struct({ ...UserKey.fields, updates: UserUpdates });

export const ReadableMembersRow = Schema.Struct({
  channel_status: ChannelStatus,
  policy: Policy,
  members: Schema.Array(
    Schema.Struct({ id: Schema.String, is_admin: Schema.Boolean }),
  ),
});
export type ReadableMembersRow = typeof ReadableMembersRow.Type;

export const applicationQueries = (sql: PgClient.PgClient) => ({
  find: SqlSchema.findOneOption({
    Request: Schema.String,
    Result: ApplicationRow,
    execute: (id) => sql`SELECT * FROM applications WHERE id = ${id}`,
  }),
  setPolicy: SqlSchema.findOneOption({
    Request: Schema.Struct({ app: Schema.String, policy: Policy }),
    Result: ApplicationRow,
    execute: ({ app, policy }) =>
      sql`UPDATE applications SET policy = ${sql.json(policy)}, policy_version = policy_version + 1, updated_at = NOW() WHERE id = ${app} RETURNING *`,
  }),
});

export const userQueries = (sql: PgClient.PgClient) => ({
  find: SqlSchema.findOneOption({
    Request: UserKey,
    Result: UserRow,
    execute: ({ app, id }) =>
      sql`SELECT * FROM users WHERE application_id = ${app} AND id = ${id}`,
  }),
  // Postgres checks an INSERT's new id (sql/006) before resolving ON
  // CONFLICT, so this only suits ids within the new-user contract.
  upsert: SqlSchema.findOne({
    Request: UserChange,
    Result: UserRow,
    execute: ({ app, id, updates }) =>
      sql`INSERT INTO users (application_id,id,nickname,profile_url,metadata,rate_limit_multiplier)
        VALUES (${app},${id},${updates.nickname ?? null},${updates.profile_url ?? null},${sql.json(updates.metadata ?? {})},${updates.rate_limit_multiplier ?? 1})
        ON CONFLICT (application_id,id) DO UPDATE SET
        nickname = CASE WHEN ${updates.nickname !== undefined} THEN EXCLUDED.nickname ELSE users.nickname END,
        profile_url = CASE WHEN ${updates.profile_url !== undefined} THEN EXCLUDED.profile_url ELSE users.profile_url END,
        metadata = CASE WHEN ${updates.metadata !== undefined} THEN EXCLUDED.metadata ELSE users.metadata END,
        rate_limit_multiplier = CASE WHEN ${updates.rate_limit_multiplier !== undefined} THEN EXCLUDED.rate_limit_multiplier ELSE users.rate_limit_multiplier END,
        updated_at = NOW() RETURNING *`,
  }),
  update: SqlSchema.findOneOption({
    Request: UserChange,
    Result: UserRow,
    execute: ({ app, id, updates }) =>
      sql`UPDATE users SET
        nickname = CASE WHEN ${updates.nickname !== undefined} THEN ${updates.nickname ?? null} ELSE nickname END,
        profile_url = CASE WHEN ${updates.profile_url !== undefined} THEN ${updates.profile_url ?? null} ELSE profile_url END,
        metadata = CASE WHEN ${updates.metadata !== undefined} THEN ${sql.json(updates.metadata ?? {})} ELSE metadata END,
        rate_limit_multiplier = CASE WHEN ${updates.rate_limit_multiplier !== undefined} THEN ${updates.rate_limit_multiplier ?? 1} ELSE rate_limit_multiplier END,
        updated_at = NOW() WHERE application_id = ${app} AND id = ${id} RETURNING *`,
  }),
  rateLimitMultiplier: SqlSchema.findOneOption({
    Request: UserKey,
    Result: Schema.Struct({ rate_limit_multiplier: Schema.Int }),
    execute: ({ app, id }) =>
      sql`SELECT rate_limit_multiplier FROM users WHERE application_id = ${app} AND id = ${id}`,
  }),
  // The same, locking the row for the transaction's write.
  lockRateLimitMultiplier: SqlSchema.findOneOption({
    Request: UserKey,
    Result: Schema.Struct({ rate_limit_multiplier: Schema.Int }),
    execute: ({ app, id }) =>
      sql`SELECT rate_limit_multiplier FROM users WHERE application_id = ${app} AND id = ${id} FOR UPDATE`,
  }),
  setStatus: SqlSchema.findOneOption({
    Request: Schema.Struct({ ...UserKey.fields, status: UserStatus }),
    Result: UserRow,
    execute: ({ app, id, status }) =>
      sql`UPDATE users SET status = ${status}, updated_at = NOW() WHERE application_id = ${app} AND id = ${id} RETURNING *`,
  }),
  readableMembers: SqlSchema.findOneOption({
    Request: Schema.Struct({ app: Schema.String, channelId: Schema.String }),
    Result: ReadableMembersRow,
    execute: ({ app, channelId }) =>
      sql`SELECT a.policy, c.status AS channel_status,
          jsonb_agg(jsonb_build_object('id',u.id,'is_admin',p.is_admin)) AS members
          FROM users u
          JOIN channel_participants p ON p.application_id = u.application_id AND p.user_id = u.id
          JOIN channels c ON c.id = p.channel_id AND c.application_id = p.application_id
          JOIN applications a ON a.id = c.application_id
          WHERE u.application_id = ${app} AND c.id = ${channelId}
          AND u.status = 'active' AND p.left_at IS NULL
          GROUP BY a.policy, c.status`,
  }),
});
