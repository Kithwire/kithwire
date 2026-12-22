import {
  type ChannelReadScope,
  makeChannelInboxLookups,
  type UserChannelFilter,
  type UserChannelPage,
  type UserUnreadSummary,
} from "./channel-inbox";
import type { TimePosition } from "./keyset-page";
import { textArray, uuidArray } from "./pg-codecs";
import { ReadDatabase } from "./postgres-client";
import { PgClient } from "@effect/sql-pg";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { JsonbObjectColumn, TimestamptzColumn } from "./columns";
import {
  type ParticipantDetails,
  ParticipantRow,
  type ParticipantWithProfile,
  participantQueries,
  withProfile,
} from "./participants";
import { repositoryCall } from "./repository-call";
import { Metrics } from "../observability/metrics";
import { ChannelStatus, Policy } from "../auth/policy";

export const ChannelRow = Schema.Struct({
  id: Schema.String,
  application_id: Schema.String,
  type: Schema.String,
  status: ChannelStatus,
  metadata: Schema.NullOr(JsonbObjectColumn),
  created_at: TimestamptzColumn,
  updated_at: TimestamptzColumn,
});
export type ChannelRow = typeof ChannelRow.Type;

export type ChannelWithParticipants = ChannelRow & {
  readonly participants: ReadonlyArray<ParticipantWithProfile>;
};

export const ChannelAuthority = Schema.Struct({
  id: Schema.String,
  application_id: Schema.String,
  status: ChannelStatus,
  participants: Schema.Array(
    Schema.Struct({ user_id: Schema.String, is_admin: Schema.Boolean }),
  ),
});
export type ChannelAuthority = typeof ChannelAuthority.Type;

// A channel with those of the asked-about users who are its active members,
// split by the explicit admin flag.
const DeliveryResource = Schema.Struct({
  id: Schema.String,
  application_id: Schema.String,
  status: ChannelRow.fields.status,
  policy: Policy,
  admin_ids: Schema.Array(Schema.String),
  member_ids: Schema.Array(Schema.String),
});
export type DeliveryResource = typeof DeliveryResource.Type;

const NewChannel = Schema.Struct({
  applicationId: Schema.String,
  type: Schema.String,
  metadata: JsonbObjectColumn,
});

export const ChannelUpdates = Schema.Struct({
  status: Schema.optional(ChannelRow.fields.status),
  metadata: Schema.optional(JsonbObjectColumn),
});
export type ChannelUpdates = typeof ChannelUpdates.Type;

const ChannelUpdate = Schema.Struct({
  channelId: Schema.String,
  ...ChannelUpdates.fields,
});

const channelQueries = (sql: PgClient.PgClient) => ({
  insert: SqlSchema.findOne({
    Request: NewChannel,
    Result: ChannelRow,
    execute: ({ type, metadata, applicationId }) =>
      sql`INSERT INTO channels (application_id, type, metadata) VALUES (${applicationId}, ${type}, ${sql.json(metadata)}) RETURNING *`,
  }),
  find: SqlSchema.findOneOption({
    Request: Schema.String,
    Result: ChannelRow,
    execute: (channelId) => sql`SELECT * FROM channels WHERE id = ${channelId}`,
  }),
  findMany: SqlSchema.findAll({
    Request: Schema.Array(Schema.String),
    Result: ChannelRow,
    execute: (ids) =>
      sql`SELECT * FROM channels WHERE id = ANY(${uuidArray(ids)})`,
  }),
  membersOfMany: SqlSchema.findAll({
    Request: Schema.Array(Schema.String),
    Result: ParticipantRow,
    execute: (ids) =>
      sql`SELECT * FROM channel_participants WHERE channel_id = ANY(${uuidArray(ids)}) AND left_at IS NULL`,
  }),
  // Only the asked-about users' memberships are read and aggregated, grouped
  // by channel alone: aggregating every member of large channels, or grouping
  // by the policy, is what made this read take ~850 ms for a user in 100
  // channels of 2,000 (docs/performance/2026-10-baseline.md).
  deliveryResources: SqlSchema.findAll({
    Request: Schema.Struct({
      channelIds: Schema.Array(Schema.String),
      applicationIds: Schema.Array(Schema.String),
      userIds: Schema.Array(Schema.String),
    }),
    Result: DeliveryResource,
    execute: ({ channelIds, applicationIds, userIds }) =>
      sql`WITH m AS (
          SELECT p.channel_id, p.application_id,
            array_agg(p.user_id) FILTER (WHERE p.is_admin) AS admin_ids,
            array_agg(p.user_id) FILTER (WHERE NOT p.is_admin) AS member_ids
          FROM channel_participants p
          WHERE p.channel_id = ANY(${uuidArray(channelIds)}) AND p.user_id = ANY(${textArray(userIds)}) AND p.left_at IS NULL
          GROUP BY p.channel_id, p.application_id)
        SELECT c.id, c.application_id, c.status, a.policy,
          COALESCE(m.admin_ids, '{}') AS admin_ids, COALESCE(m.member_ids, '{}') AS member_ids
        FROM channels c JOIN applications a ON a.id = c.application_id
        LEFT JOIN m ON m.channel_id = c.id AND m.application_id = c.application_id
        WHERE c.id = ANY(${uuidArray(channelIds)}) AND c.application_id = ANY(${textArray(applicationIds)})`,
  }),
  authorization: SqlSchema.findOneOption({
    Request: Schema.String,
    Result: ChannelAuthority,
    execute: (id) => sql`SELECT c.id, c.application_id, c.status,
      COALESCE(jsonb_agg(jsonb_build_object('user_id', p.user_id, 'is_admin', p.is_admin))
        FILTER (WHERE p.user_id IS NOT NULL), '[]'::jsonb) AS participants
      FROM channels c LEFT JOIN channel_participants p
        ON p.channel_id = c.id AND p.application_id = c.application_id AND p.left_at IS NULL
      WHERE c.id = ${id} GROUP BY c.id`,
  }),
  update: SqlSchema.findOneOption({
    Request: ChannelUpdate,
    Result: ChannelRow,
    execute: ({ channelId, status, metadata }) => {
      const assignments = [
        ...(status === undefined ? [] : [sql`status = ${status}`]),
        ...(metadata === undefined
          ? []
          : [sql`metadata = ${sql.json(metadata)}`]),
        sql`updated_at = NOW()`,
      ];
      return sql`UPDATE channels SET ${sql.csv(assignments)} WHERE id = ${channelId} RETURNING *`;
    },
  }),
});

// Each channel with its own application's members among `members`.
const withParticipants = (
  channels: ReadonlyArray<ChannelRow>,
  members: ReadonlyArray<ParticipantRow>,
): Array<ChannelWithParticipants> => {
  const byChannel = new Map<string, ParticipantRow[]>();
  for (const member of members) {
    const active = byChannel.get(member.channel_id) ?? [];
    active.push(member);
    byChannel.set(member.channel_id, active);
  }
  return channels.map((channel) => ({
    ...channel,
    participants: (byChannel.get(channel.id) ?? []).filter(
      (member) => member.application_id === channel.application_id,
    ),
  }));
};

// Channels with their active members, and the rows broadcast authorization
// reads.
const makeChannelLookups = Effect.gen(function* () {
  const sql = yield* ReadDatabase;
  const call = repositoryCall(yield* Metrics);
  const participants = participantQueries(sql);
  const queries = channelQueries(sql);

  const get = Effect.fn("ChannelRepository.get")(function* (channelId: string) {
    const channel = yield* queries.find(channelId);
    if (Option.isNone(channel)) return Option.none();
    const active = (yield* participants.listActive(channelId)).map(withProfile);
    return Option.some({ ...channel.value, participants: active });
  }, call);

  const getMany = Effect.fn("ChannelRepository.getMany")(function* (
    channelIds: ReadonlyArray<string>,
  ) {
    if (channelIds.length === 0) return [];
    const found = yield* queries.findMany([...new Set(channelIds)]);
    if (found.length === 0) return [];
    const members = yield* queries.membersOfMany(
      found.map((channel) => channel.id),
    );
    return withParticipants(found, members);
  }, call);

  const deliveryResources = Effect.fn("ChannelRepository.deliveryResources")(
    function* (
      channelIds: ReadonlyArray<string>,
      applicationIds: ReadonlyArray<string>,
      userIds: ReadonlyArray<string>,
    ) {
      if (
        channelIds.length === 0 ||
        applicationIds.length === 0 ||
        userIds.length === 0
      )
        return [];
      return yield* queries.deliveryResources({
        channelIds: [...new Set(channelIds)],
        applicationIds: [...new Set(applicationIds)],
        userIds: [...new Set(userIds)],
      });
    },
    call,
  );
  const authorization = Effect.fn("ChannelRepository.authorization")(
    queries.authorization,
    call,
  );
  return { get, getMany, deliveryResources, authorization };
});

export class ChannelRepository extends Context.Service<
  ChannelRepository,
  {
    create(
      type: string,
      metadata: Record<string, unknown>,
      participants: ReadonlyArray<ParticipantDetails>,
      applicationId: string,
      creatorAdminId?: string,
    ): Effect.Effect<ChannelWithParticipants>;
    get(
      channelId: string,
    ): Effect.Effect<Option.Option<ChannelWithParticipants>>;
    authorization(
      channelId: string,
    ): Effect.Effect<Option.Option<ChannelAuthority>>;
    getMany(
      channelIds: ReadonlyArray<string>,
    ): Effect.Effect<ReadonlyArray<ChannelWithParticipants>>;
    // The channels with which of `userIds` are their active members.
    deliveryResources(
      channelIds: ReadonlyArray<string>,
      applicationIds: ReadonlyArray<string>,
      userIds: ReadonlyArray<string>,
    ): Effect.Effect<ReadonlyArray<DeliveryResource>>;
    update(
      channelId: string,
      updates: ChannelUpdates,
    ): Effect.Effect<Option.Option<ChannelWithParticipants>>;
    listForUser(
      applicationId: string,
      userId: string,
      scope: ChannelReadScope,
      filter: UserChannelFilter,
      after: TimePosition | undefined,
      limit: number,
    ): Effect.Effect<UserChannelPage>;
    unreadSummaryForUser(
      applicationId: string,
      userId: string,
      scope: ChannelReadScope,
      filter: UserChannelFilter,
    ): Effect.Effect<UserUnreadSummary>;
  }
>()("@kithwire/gateway/db/ChannelRepository") {
  static readonly layer = Layer.effect(
    ChannelRepository,
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const call = repositoryCall(yield* Metrics);
      const participants = participantQueries(sql);
      const queries = channelQueries(sql);

      const create = Effect.fn("ChannelRepository.create")(function* (
        type: string,
        metadata: Record<string, unknown>,
        members: ReadonlyArray<ParticipantDetails>,
        applicationId: string,
        creatorAdminId?: string,
      ) {
        const channel = yield* sql.withTransaction(
          Effect.gen(function* () {
            const created = yield* queries.insert({
              type,
              metadata,
              applicationId,
            });
            yield* Effect.forEach(
              members,
              (member) =>
                participants.insert({
                  channelId: created.id,
                  ...member,
                  isAdmin: member.userId === creatorAdminId,
                }),
              { discard: true },
            );
            return created;
          }),
        );
        const active = (yield* participants.listActive(channel.id)).map(
          withProfile,
        );
        return { ...channel, participants: active };
      }, call);

      const update = Effect.fn("ChannelRepository.update")(function* (
        channelId: string,
        updates: ChannelUpdates,
      ) {
        const channel = yield* queries.update({ channelId, ...updates });
        if (Option.isNone(channel)) return Option.none();
        const active = (yield* participants.listActive(channelId)).map(
          withProfile,
        );
        return Option.some({ ...channel.value, participants: active });
      }, call);

      return ChannelRepository.of({
        ...(yield* makeChannelLookups),
        ...(yield* makeChannelInboxLookups),
        create,
        update,
      });
    }),
  );
}
