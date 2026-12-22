import { ReadDatabase } from "./postgres-client";
import { textArray, uuidArray } from "./pg-codecs";
import { PgClient } from "@effect/sql-pg";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { BigintColumn, JsonbObjectColumn, TimestamptzColumn } from "./columns";
import { repositoryCall } from "./repository-call";
import { Metrics } from "../observability/metrics";

export const ParticipantRow = Schema.Struct({
  channel_id: Schema.String,
  application_id: Schema.String,
  is_admin: Schema.Boolean,
  user_id: Schema.String,
  role: Schema.String,
  metadata: Schema.NullOr(JsonbObjectColumn),
  joined_at: TimestamptzColumn,
  left_at: Schema.NullOr(TimestamptzColumn),
  // Migration 021's change marks, read by the membership gap.
  changed_at: TimestamptzColumn,
  change_xid: BigintColumn,
  // The membership's activation (migration 021): new on each insert or
  // reactivation, kept through every other update.
  activation: BigintColumn,
});
export type ParticipantRow = typeof ParticipantRow.Type;

// A participant with its user's row in the same Application, when there is
// one: `has_user` is false for a participant whose user row is gone.
export const ParticipantProfileRow = Schema.Struct({
  ...ParticipantRow.fields,
  has_user: Schema.Boolean,
  nickname: Schema.NullOr(Schema.String),
  profile_url: Schema.NullOr(Schema.String),
});
export type ParticipantProfileRow = typeof ParticipantProfileRow.Type;

// A participant as clients see it: the profile follows the sender profile on
// message.new (the nickname is the user id when the user has none, and the
// avatar only when set); both are absent when there is no user row.
export type ParticipantWithProfile = ParticipantRow & {
  readonly nickname?: string;
  readonly profile_url?: string;
};

export const withProfile = ({
  has_user,
  nickname,
  profile_url,
  ...participant
}: ParticipantProfileRow): ParticipantWithProfile =>
  has_user
    ? {
        ...participant,
        nickname: nickname ?? participant.user_id,
        ...(profile_url ? { profile_url } : {}),
      }
    : participant;

// The channel already has its configured number of active members
// (GatewayConfig.channelMaxMembers).
export class ChannelMemberLimitReached extends Schema.TaggedError<ChannelMemberLimitReached>()(
  "ChannelMemberLimitReached",
  {},
) {}

// Metadata defaults to {} when a participant is added without any.
export const ParticipantDetails = Schema.Struct({
  userId: Schema.String,
  role: Schema.String,
  metadata: Schema.optional(JsonbObjectColumn),
});
export type ParticipantDetails = typeof ParticipantDetails.Type;

const NewParticipant = Schema.Struct({
  channelId: Schema.String,
  isAdmin: Schema.optional(Schema.Boolean),
  ...ParticipantDetails.fields,
});

const Membership = Schema.Struct({
  channelId: Schema.String,
  userId: Schema.String,
});

// A membership as stored now, for recovery after missed notifications.
export const StoredMembership = Schema.Struct({
  channel_id: Schema.String,
  user_id: Schema.String,
  active: Schema.Boolean,
  // Postgres's own text, as notifications carry it.
  joined_at: Schema.String,
  activation: BigintColumn,
  role: Schema.String,
});
export type StoredMembership = typeof StoredMembership.Type;

// A user's active membership of a channel, as socket setup reads it, with
// its activation (migration 021).
export const UserMembership = Schema.Struct({
  channel_id: Schema.String,
  activation: BigintColumn,
});
export type UserMembership = typeof UserMembership.Type;

// Shared with ChannelRepository, which reads and writes participants inside
// its own transactions and timings.
export const participantQueries = (sql: PgClient.PgClient) => ({
  // The active members with their users' profiles, in one statement.
  listActive: SqlSchema.findAll({
    Request: Schema.String,
    Result: ParticipantProfileRow,
    execute: (channelId) =>
      sql`SELECT p.*, u.id IS NOT NULL AS has_user, u.nickname, u.profile_url
          FROM channel_participants p
          LEFT JOIN users u ON u.application_id = p.application_id AND u.id = p.user_id
          WHERE p.channel_id = ${channelId} AND p.left_at IS NULL`,
  }),
  insert: SqlSchema.void({
    Request: NewParticipant,
    execute: (p) =>
      sql`INSERT INTO channel_participants (application_id, channel_id, user_id, role, metadata, is_admin)
          SELECT application_id, ${p.channelId}, ${p.userId}, ${p.role}, ${sql.json(p.metadata ?? {})}, ${p.isAdmin ?? false} FROM channels WHERE id = ${p.channelId}`,
  }),
  findActiveMembership: SqlSchema.findOneOption({
    Request: Membership,
    Result: Schema.Struct({ present: Schema.Int }),
    execute: ({ channelId, userId }) =>
      sql`SELECT 1 AS present FROM channel_participants WHERE channel_id = ${channelId} AND user_id = ${userId} AND left_at IS NULL`,
  }),
  listChannelIds: SqlSchema.findAll({
    Request: Schema.Struct({
      userId: Schema.String,
      applicationId: Schema.String,
    }),
    Result: Schema.Struct({ channel_id: Schema.String }),
    execute: ({ userId, applicationId }) =>
      sql`SELECT channel_id FROM channel_participants WHERE application_id = ${applicationId} AND user_id = ${userId} AND left_at IS NULL`,
  }),
  upsert: SqlSchema.void({
    Request: NewParticipant,
    execute: (p) =>
      sql`INSERT INTO channel_participants (application_id, channel_id, user_id, role, metadata)
          SELECT application_id, ${p.channelId}, ${p.userId}, ${p.role}, ${sql.json(p.metadata ?? {})} FROM channels WHERE id = ${p.channelId}
          ON CONFLICT (channel_id, user_id)
          DO UPDATE SET is_admin = CASE WHEN channel_participants.left_at IS NULL THEN channel_participants.is_admin ELSE false END, left_at = NULL, role = EXCLUDED.role, metadata = EXCLUDED.metadata, joined_at = CASE WHEN channel_participants.left_at IS NULL THEN channel_participants.joined_at ELSE NOW() END`,
  }),
  setAdmin: SqlSchema.findOneOption({
    Request: Schema.Struct({
      ...Membership.fields,
      applicationId: Schema.String,
      isAdmin: Schema.Boolean,
    }),
    Result: Schema.Struct({ user_id: Schema.String }),
    execute: ({ applicationId, channelId, userId, isAdmin }) =>
      sql`UPDATE channel_participants SET is_admin = ${isAdmin} WHERE application_id = ${applicationId} AND channel_id = ${channelId} AND user_id = ${userId} AND left_at IS NULL RETURNING user_id`,
  }),
  findActive: SqlSchema.findOneOption({
    Request: Membership,
    Result: ParticipantRow,
    execute: ({ channelId, userId }) =>
      sql`SELECT * FROM channel_participants WHERE channel_id = ${channelId} AND user_id = ${userId} AND left_at IS NULL`,
  }),
  stored: SqlSchema.findAll({
    Request: Schema.Array(Membership),
    Result: StoredMembership,
    execute: (memberships) =>
      sql`SELECT p.channel_id::text AS channel_id, p.user_id, p.left_at IS NULL AS active, p.joined_at::text AS joined_at, p.activation, p.role
          FROM unnest(${uuidArray(memberships.map((m) => m.channelId))}, ${textArray(memberships.map((m) => m.userId))}) AS k(channel_id, user_id)
          JOIN channel_participants p ON p.channel_id = k.channel_id AND p.user_id = k.user_id`,
  }),
  markLeft: SqlSchema.void({
    Request: Membership,
    execute: ({ channelId, userId }) =>
      sql`UPDATE channel_participants SET left_at = NOW(), is_admin = false WHERE channel_id = ${channelId} AND user_id = ${userId} AND left_at IS NULL`,
  }),
});

// What an add reads to keep the channel within its member limit.
// The user's active memberships with their activations.
const userMembershipsQuery = (sql: PgClient.PgClient) =>
  SqlSchema.findAll({
    Request: Schema.Struct({
      userId: Schema.String,
      applicationId: Schema.String,
    }),
    Result: UserMembership,
    execute: ({ userId, applicationId }) =>
      sql`SELECT channel_id, activation FROM channel_participants WHERE application_id = ${applicationId} AND user_id = ${userId} AND left_at IS NULL`,
  });

const seatQueries = (sql: PgClient.PgClient) => ({
  // Held until the transaction ends, so adds to one channel count their
  // members one after another. NO KEY UPDATE leaves the KEY SHARE locks of
  // message and participant foreign keys free.
  lockChannel: SqlSchema.findOneOption({
    Request: Schema.String,
    Result: Schema.Struct({ id: Schema.String }),
    execute: (channelId) =>
      sql`SELECT id FROM channels WHERE id = ${channelId} FOR NO KEY UPDATE`,
  }),
  count: SqlSchema.findOne({
    Request: Membership,
    Result: Schema.Struct({ active: Schema.Int, member: Schema.Boolean }),
    execute: ({ channelId, userId }) =>
      sql`SELECT count(*)::int AS active, COALESCE(bool_or(user_id = ${userId}), false) AS member
          FROM channel_participants WHERE channel_id = ${channelId} AND left_at IS NULL`,
  }),
});

type ParticipantQueries = ReturnType<typeof participantQueries>;
type RepositoryCall = ReturnType<typeof repositoryCall>;

const membershipReads = (
  queries: ParticipantQueries,
  userMemberships: ReturnType<typeof userMembershipsQuery>,
  call: RepositoryCall,
) => ({
  isParticipant: Effect.fn("ParticipantRepository.isParticipant")(
    (channelId: string, userId: string) =>
      queries
        .findActiveMembership({ channelId, userId })
        .pipe(Effect.map(Option.isSome)),
    call,
  ),
  findActive: Effect.fn("ParticipantRepository.findActive")(
    (channelId: string, userId: string) =>
      queries.findActive({ channelId, userId }),
    call,
  ),
  stored: Effect.fn("ParticipantRepository.stored")(
    (memberships: ReadonlyArray<{ channelId: string; userId: string }>) =>
      memberships.length === 0
        ? Effect.succeed([])
        : queries.stored(memberships),
    call,
  ),
  getUserChannelIds: Effect.fn("ParticipantRepository.getUserChannelIds")(
    (userId: string, applicationId: string) =>
      queries
        .listChannelIds({ userId, applicationId })
        .pipe(Effect.map((rows) => rows.map((row) => row.channel_id))),
    call,
  ),
  getUserMemberships: Effect.fn("ParticipantRepository.getUserMemberships")(
    (userId: string, applicationId: string) =>
      userMemberships({ userId, applicationId }),
    call,
  ),
});

const membershipWrites = (
  sql: PgClient.PgClient,
  queries: ParticipantQueries,
  seats: ReturnType<typeof seatQueries>,
  call: RepositoryCall,
) => ({
  // Re-adding an active member updates it and never counts against the limit.
  add: Effect.fn("ParticipantRepository.add")(
    (channelId: string, member: ParticipantDetails, maxMembers: number) =>
      sql.withTransaction(
        Effect.gen(function* () {
          yield* seats.lockChannel(channelId);
          const taken = yield* seats.count({
            channelId,
            userId: member.userId,
          });
          if (!taken.member && taken.active >= maxMembers)
            return yield* new ChannelMemberLimitReached({});
          yield* queries.upsert({ channelId, ...member });
        }),
      ),
    call,
  ),
  remove: Effect.fn("ParticipantRepository.remove")(
    (channelId: string, userId: string) =>
      queries.markLeft({ channelId, userId }),
    call,
  ),
  setAdmin: Effect.fn("ParticipantRepository.setAdmin")(
    (
      applicationId: string,
      channelId: string,
      userId: string,
      isAdmin: boolean,
    ) =>
      queries
        .setAdmin({ applicationId, channelId, userId, isAdmin })
        .pipe(Effect.map(Option.isSome)),
    call,
  ),
});

export class ParticipantRepository extends Context.Service<
  ParticipantRepository,
  {
    isParticipant(channelId: string, userId: string): Effect.Effect<boolean>;
    /** The participant while they are in the channel. */
    findActive(
      channelId: string,
      userId: string,
    ): Effect.Effect<Option.Option<ParticipantRow>>;
    getUserChannelIds(
      userId: string,
      applicationId: string,
    ): Effect.Effect<ReadonlyArray<string>>;
    /** The user's active memberships with their joined_at, for socket setup. */
    getUserMemberships(
      userId: string,
      applicationId: string,
    ): Effect.Effect<ReadonlyArray<UserMembership>>;
    /** These memberships' rows, left ones included; deleted ones are absent. */
    stored(
      memberships: ReadonlyArray<{ channelId: string; userId: string }>,
    ): Effect.Effect<ReadonlyArray<StoredMembership>>;
    /** Adds or re-activates a member while the channel has room for it. */
    add(
      channelId: string,
      member: ParticipantDetails,
      maxMembers: number,
    ): Effect.Effect<void, ChannelMemberLimitReached>;
    remove(channelId: string, userId: string): Effect.Effect<void>;
    setAdmin(
      applicationId: string,
      channelId: string,
      userId: string,
      isAdmin: boolean,
    ): Effect.Effect<boolean>;
  }
>()("@kithwire/gateway/db/ParticipantRepository") {
  static readonly layer = Layer.effect(
    ParticipantRepository,
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const queries = participantQueries(sql);
      const call = repositoryCall(yield* Metrics);
      const read = yield* ReadDatabase;
      return ParticipantRepository.of({
        ...membershipReads(
          participantQueries(read),
          userMembershipsQuery(read),
          call,
        ),
        ...membershipWrites(sql, queries, seatQueries(sql), call),
      });
    }),
  );
}
