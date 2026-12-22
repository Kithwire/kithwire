import type { PgClient } from "@effect/sql-pg";
import { Context, Effect, Layer, type Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { ChannelStatus } from "../auth/policy";
import { Metrics } from "../observability/metrics";
import { JsonbObjectColumn, TimestamptzColumn } from "./columns";
import {
  keysetPage,
  MICROSECONDS_COLUMN,
  type TimePosition,
} from "./keyset-page";
import { ReadDatabase } from "./postgres-client";
import { repositoryCall } from "./repository-call";

// A Channel as the Admin API shows it, with its last Message's creation time
// (channel_activity); null when it has none.
export const AdminChannelRow = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  status: ChannelStatus,
  metadata: Schema.NullOr(JsonbObjectColumn),
  created_at: TimestamptzColumn,
  updated_at: TimestamptzColumn,
  last_message_at: Schema.NullOr(TimestamptzColumn),
});
export type AdminChannelRow = typeof AdminChannelRow.Type;

const ListedChannelRow = Schema.Struct({
  ...AdminChannelRow.fields,
  // The sort key in microseconds: last_message_at for active pages,
  // created_at otherwise.
  position_us: Schema.Int,
});
type ListedChannelRow = typeof ListedChannelRow.Type;

// A current member, as the Admin API lists it.
export const AdminParticipantRow = Schema.Struct({
  user_id: Schema.String,
  role: Schema.String,
  metadata: Schema.NullOr(JsonbObjectColumn),
  is_admin: Schema.Boolean,
  joined_at: TimestamptzColumn,
  left_at: Schema.NullOr(TimestamptzColumn),
});
export type AdminParticipantRow = typeof AdminParticipantRow.Type;

export type ChannelSort = "last_activity" | "created";

export interface ChannelFilter {
  readonly type?: string | undefined;
  readonly status?: ChannelStatus | undefined;
}

// Where a Channel list resumes. Under `last_activity`, Channels with Messages
// come first, most recently active first ("active"); those without follow,
// newest first ("created"). `sort=created` lists every Channel as "created".
export interface ChannelPosition extends TimePosition {
  readonly phase: "active" | "created";
}

const COLUMNS =
  "c.id, c.type, c.status, c.metadata, c.created_at, c.updated_at, a.last_message_at";

const PageRequest = Schema.Struct({
  app: Schema.String,
  type: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
  positionUs: Schema.NullOr(Schema.Int),
  positionId: Schema.NullOr(Schema.String),
  fetchLimit: Schema.Int,
});
type PageRequest = typeof PageRequest.Type;

const CreatedRequest = Schema.Struct({
  ...PageRequest.fields,
  // Only Channels without Messages: the tail of the activity order.
  withoutActivity: Schema.Boolean,
});

// The two orders a Channel list pages through.
const pageQueries = (read: PgClient.PgClient) => {
  const columns = read.literal(COLUMNS);
  const filters = ({ type, status }: PageRequest) => [
    ...(type === null ? [] : [read`c.type = ${type}`]),
    ...(status === null ? [] : [read`c.status = ${status}`]),
  ];
  const instant = (us: number) =>
    read`(TIMESTAMPTZ 'epoch' + ${us}::int8 * INTERVAL '1 microsecond')`;
  return {
    // Most recently active first, in channel_activity_application_recent's
    // order.
    active: SqlSchema.findAll({
      Request: PageRequest,
      Result: ListedChannelRow,
      execute: (request) => {
        const { positionUs: us, positionId: id } = request;
        const where = read.and([
          read`a.application_id = ${request.app}`,
          ...filters(request),
          ...(us === null || id === null
            ? []
            : [
                read`(a.last_message_at < ${instant(us)} OR (a.last_message_at = ${instant(us)} AND a.channel_id > ${id}::uuid))`,
              ]),
        ]);
        return read`SELECT ${columns}, ${read.literal(MICROSECONDS_COLUMN("a.last_message_at"))} AS position_us
          FROM channel_activity a JOIN channels c ON c.id = a.channel_id
          WHERE ${where} ORDER BY a.last_message_at DESC, a.channel_id LIMIT ${request.fetchLimit}`;
      },
    }),
    // Newest first, in channels_application_created's order.
    created: SqlSchema.findAll({
      Request: CreatedRequest,
      Result: ListedChannelRow,
      execute: (request) => {
        const { positionUs: us, positionId: id } = request;
        const where = read.and([
          read`c.application_id = ${request.app}`,
          ...filters(request),
          ...(request.withoutActivity ? [read`a.channel_id IS NULL`] : []),
          ...(us === null || id === null
            ? []
            : [read`(c.created_at, c.id) < (${instant(us)}, ${id}::uuid)`]),
        ]);
        return read`SELECT ${columns}, ${read.literal(MICROSECONDS_COLUMN("c.created_at"))} AS position_us
          FROM channels c LEFT JOIN channel_activity a ON a.channel_id = c.id
          WHERE ${where} ORDER BY c.created_at DESC, c.id DESC LIMIT ${request.fetchLimit}`;
      },
    }),
  };
};

const lookupQueries = (read: PgClient.PgClient) => {
  const columns = read.literal(COLUMNS);
  return {
    find: SqlSchema.findOneOption({
      Request: Schema.Struct({ app: Schema.String, id: Schema.String }),
      Result: AdminChannelRow,
      execute: ({ app, id }) =>
        read`SELECT ${columns} FROM channels c LEFT JOIN channel_activity a ON a.channel_id = c.id WHERE c.id = ${id} AND c.application_id = ${app}`,
    }),
    // Current members only, by user id: the primary key's order.
    participants: SqlSchema.findAll({
      Request: Schema.Struct({
        channelId: Schema.String,
        after: Schema.NullOr(Schema.String),
        fetchLimit: Schema.Int,
      }),
      Result: AdminParticipantRow,
      execute: ({ channelId, after, fetchLimit }) =>
        read`SELECT user_id, role, metadata, is_admin, joined_at, left_at FROM channel_participants
          WHERE ${read.and([
            read`channel_id = ${channelId}`,
            read`left_at IS NULL`,
            ...(after === null ? [] : [read`user_id > ${after}`]),
          ])} ORDER BY user_id LIMIT ${fetchLimit}`,
    }),
  };
};

const makeChannelQueries = Effect.map(ReadDatabase, (read) => ({
  ...pageQueries(read),
  ...lookupQueries(read),
}));

const positionOf =
  (phase: ChannelPosition["phase"]) =>
  (row: ListedChannelRow): ChannelPosition => ({
    phase,
    createdUs: row.position_us,
    id: row.id,
  });

const withoutPosition = ({ position_us: _, ...row }: ListedChannelRow) => row;

const makeList = Effect.gen(function* () {
  const queries = yield* makeChannelQueries;
  const call = repositoryCall(yield* Metrics);
  return Effect.fn("AdminChannelRepository.list")(function* (
    app: string,
    filter: ChannelFilter,
    sort: ChannelSort,
    after: ChannelPosition | undefined,
    limit: number,
  ) {
    const request = (position: ChannelPosition | undefined, count: number) => ({
      app,
      type: filter.type ?? null,
      status: filter.status ?? null,
      positionUs: position?.createdUs ?? null,
      positionId: position?.id ?? null,
      fetchLimit: count + 1,
    });
    const activityOrder = sort === "last_activity";
    if (activityOrder && after?.phase !== "created") {
      const rows = yield* queries.active(request(after, limit));
      const page = keysetPage(rows, limit, positionOf("active"));
      if (page.next !== undefined)
        return { channels: page.items.map(withoutPosition), next: page.next };
      // The active Channels end here; the page continues with the others.
      const remaining = limit - rows.length;
      const rest = yield* queries.created({
        ...request(undefined, remaining),
        withoutActivity: true,
      });
      const tail = rest.slice(0, remaining);
      const last = tail.at(-1);
      return {
        channels: [...rows, ...tail].map(withoutPosition),
        // A full page of active Channels resumes after its last one, where
        // the next page finds no more active ones and starts the others.
        next:
          rest.length <= remaining
            ? undefined
            : last === undefined
              ? positionOf("active")(rows.at(-1)!)
              : positionOf("created")(last),
      };
    }
    const rows = yield* queries.created({
      ...request(after, limit),
      withoutActivity: activityOrder,
    });
    const page = keysetPage(rows, limit, positionOf("created"));
    return { channels: page.items.map(withoutPosition), next: page.next };
  }, call);
});

// An Application's Channels and their members as the Admin API lists them, on
// the read pool. Every read is scoped to the Application.
export class AdminChannelRepository extends Context.Service<
  AdminChannelRepository,
  {
    list(
      app: string,
      filter: ChannelFilter,
      sort: ChannelSort,
      after: ChannelPosition | undefined,
      limit: number,
    ): Effect.Effect<{
      readonly channels: ReadonlyArray<AdminChannelRow>;
      readonly next: ChannelPosition | undefined;
    }>;
    find(
      app: string,
      channelId: string,
    ): Effect.Effect<Option.Option<AdminChannelRow>>;
    // Current members of a Channel the caller already scoped, by user id.
    participants(
      channelId: string,
      after: string | undefined,
      limit: number,
    ): Effect.Effect<{
      readonly participants: ReadonlyArray<AdminParticipantRow>;
      readonly next: string | undefined;
    }>;
  }
>()("@kithwire/gateway/db/AdminChannelRepository") {
  static readonly layer = Layer.effect(
    AdminChannelRepository,
    Effect.gen(function* () {
      const queries = yield* makeChannelQueries;
      const call = repositoryCall(yield* Metrics);
      return AdminChannelRepository.of({
        list: yield* makeList,
        find: Effect.fn("AdminChannelRepository.find")(
          (app: string, channelId: string) =>
            queries.find({ app, id: channelId }),
          call,
        ),
        participants: Effect.fn("AdminChannelRepository.participants")(
          function* (
            channelId: string,
            after: string | undefined,
            limit: number,
          ) {
            const rows = yield* queries.participants({
              channelId,
              after: after ?? null,
              fetchLimit: limit + 1,
            });
            const page = keysetPage(rows, limit, (row) => row.user_id);
            return { participants: page.items, next: page.next };
          },
          call,
        ),
      });
    }),
  );
}
