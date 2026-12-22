import type { PgClient } from "@effect/sql-pg";
import { CHANNEL_UNREAD_CAP } from "@kithwire/chat-core";
import { Effect, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import type { ChannelStatus } from "../auth/policy";
import { Metrics } from "../observability/metrics";
import { type AttachmentRow, attachmentQueries } from "./attachments";
import { BigintColumn, JsonbObjectColumn, TimestamptzColumn } from "./columns";
import {
  keysetPage,
  MICROSECONDS_COLUMN,
  type TimePosition,
} from "./keyset-page";
import { MESSAGE_COLUMNS, MessageRow } from "./message-row";
import {
  ParticipantProfileRow,
  type ParticipantWithProfile,
  withProfile,
} from "./participants";
import { int8Array, uuidArray } from "./pg-codecs";
import { ReadDatabase } from "./postgres-client";
import { repositoryCall } from "./repository-call";

const UNREAD_FETCH_LIMIT = CHANNEL_UNREAD_CAP + 1;
const MAX_LIST_PARTICIPANTS = 10;
const UNREAD_SUMMARY_CHANNEL_LIMIT = 1000;

export type ChannelReadScope = "all" | "admin_only" | "member_only" | "none";

export interface UserChannelFilter {
  readonly status?: ChannelStatus | undefined;
  readonly type?: string | undefined;
}

export interface UserChannelSender {
  readonly userId: string;
  readonly nickname: string;
  readonly profileUrl?: string;
}

export type UserChannelLastMessage = MessageRow & {
  readonly sender?: UserChannelSender;
  readonly attachments: ReadonlyArray<AttachmentRow>;
};

export interface UserChannelSummary {
  readonly id: string;
  readonly application_id: string;
  readonly type: string;
  readonly status: ChannelStatus;
  readonly metadata: Record<string, unknown> | null;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly is_admin: boolean;
  readonly participants: ReadonlyArray<ParticipantWithProfile>;
  readonly participant_count: number;
  readonly last_activity_at: Date;
  readonly last_message: UserChannelLastMessage | null;
  readonly last_read_msg_id: number | null;
  readonly unread_count: number;
  readonly unread_count_capped: boolean;
}

export interface UserChannelPage {
  readonly channels: ReadonlyArray<UserChannelSummary>;
  readonly next: TimePosition | undefined;
}

export interface UserUnreadSummary {
  readonly unread_channels: number;
  readonly unread_messages: number;
  readonly capped: boolean;
}

const InboxPageRow = Schema.Struct({
  id: Schema.String,
  application_id: Schema.String,
  type: Schema.String,
  status: Schema.Literals(["active", "ended", "archived"]),
  metadata: Schema.NullOr(JsonbObjectColumn),
  created_at: TimestamptzColumn,
  updated_at: TimestamptzColumn,
  is_admin: Schema.Boolean,
  last_message_id: Schema.NullOr(BigintColumn),
  last_activity_at: TimestamptzColumn,
  last_read_msg_id: Schema.NullOr(BigintColumn),
  position_us: Schema.Int,
  unread_raw: Schema.Int,
});

const LastMessageWithSenderRow = Schema.Struct({
  ...MessageRow.fields,
  has_sender: Schema.Boolean,
  sender_nickname: Schema.NullOr(Schema.String),
  sender_profile_url: Schema.NullOr(Schema.String),
});

const PreviewParticipantRow = Schema.Struct({
  ...ParticipantProfileRow.fields,
  participant_count: Schema.Int,
});

const UnreadSummaryRow = Schema.Struct({
  unread_channels: Schema.Int,
  unread_messages: Schema.Int,
  capped: Schema.Boolean,
});

const RoleScopeSchema = Schema.Literals(["all", "admin_only", "member_only"]);

const InboxListRequest = Schema.Struct({
  applicationId: Schema.String,
  userId: Schema.String,
  roleScope: RoleScopeSchema,
  status: Schema.NullOr(Schema.String),
  type: Schema.NullOr(Schema.String),
  positionUs: Schema.NullOr(Schema.Int),
  positionId: Schema.NullOr(Schema.String),
  fetchLimit: Schema.Int,
});

const UnreadSummaryRequest = Schema.Struct({
  applicationId: Schema.String,
  userId: Schema.String,
  roleScope: RoleScopeSchema,
  status: Schema.NullOr(Schema.String),
  type: Schema.NullOr(Schema.String),
});

const inboxQueries = (read: PgClient.PgClient) => {
  const messageCols = read.literal(
    MESSAGE_COLUMNS.map((column) => `m.${column}`).join(", "),
  );
  const instant = (us: number) =>
    read`(TIMESTAMPTZ 'epoch' + ${us}::int8 * INTERVAL '1 microsecond')`;

  const membershipFilters = (request: {
    applicationId: string;
    userId: string;
    roleScope: "all" | "admin_only" | "member_only";
    status: string | null;
    type: string | null;
  }) =>
    read.and([
      read`p.application_id = ${request.applicationId}`,
      read`p.user_id = ${request.userId}`,
      read`p.left_at IS NULL`,
      ...(request.roleScope === "admin_only"
        ? [read`p.is_admin = TRUE`]
        : request.roleScope === "member_only"
          ? [read`p.is_admin = FALSE`]
          : []),
      ...(request.status === null ? [] : [read`c.status = ${request.status}`]),
      ...(request.type === null ? [] : [read`c.type = ${request.type}`]),
    ]);

  const isVisibleSql = (userId: string) =>
    read`(
      m.metadata IS NULL
      OR m.metadata->'visible_to' IS NULL
      OR jsonb_typeof(m.metadata->'visible_to') <> 'array'
      OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(m.metadata->'visible_to') elem
        WHERE jsonb_typeof(elem) <> 'string'
      )
      OR (m.metadata->'visible_to') @> jsonb_build_array(${userId}::text)
    )`;

  return {
    listPage: SqlSchema.findAll({
      Request: InboxListRequest,
      Result: InboxPageRow,
      execute: (request) => {
        const where = membershipFilters(request);
        const visible = isVisibleSql(request.userId);
        const { positionUs: us, positionId: id } = request;
        const cursorPredicate =
          us === null || id === null
            ? read`TRUE`
            : read`(r.last_activity_at, r.id) < (${instant(us)}, ${id}::uuid)`;
        return read`WITH ranked AS (
            SELECT
              c.id, c.application_id, c.type, c.status, c.metadata,
              c.created_at, c.updated_at,
              p.is_admin, p.joined_at,
              lm.id AS last_message_id,
              date_trunc('milliseconds', COALESCE(lm.created_at, c.created_at)) AS last_activity_at,
              rr.last_read_msg_id
            FROM channel_participants p
            JOIN channels c
              ON c.id = p.channel_id AND c.application_id = p.application_id
            LEFT JOIN LATERAL (
              SELECT m.id, m.created_at
              FROM messages m
              WHERE m.channel_id = c.id
                AND NOT m.is_deleted
                AND ${visible}
              ORDER BY m.id DESC
              LIMIT 1
            ) lm ON TRUE
            LEFT JOIN read_receipts rr
              ON rr.channel_id = c.id AND rr.user_id = p.user_id
            WHERE ${where}
          ),
          page AS (
            SELECT r.*, ${read.literal(MICROSECONDS_COLUMN("r.last_activity_at"))} AS position_us
            FROM ranked r
            WHERE ${cursorPredicate}
            ORDER BY r.last_activity_at DESC, r.id DESC
            LIMIT ${request.fetchLimit}
          )
          SELECT
            pg.id, pg.application_id, pg.type, pg.status, pg.metadata,
            pg.created_at, pg.updated_at, pg.is_admin,
            pg.last_message_id, pg.last_activity_at, pg.last_read_msg_id,
            pg.position_us,
            (
              SELECT count(*)::int
              FROM (
                SELECT 1
                FROM messages m
                WHERE m.channel_id = pg.id
                  AND NOT m.is_deleted
                  AND m.id > COALESCE(pg.last_read_msg_id, 0)
                  AND m.sender_id <> ${request.userId}
                  AND m.type <> 'system'
                  AND m.created_at >= pg.joined_at
                  AND ${visible}
                ORDER BY m.id DESC
                LIMIT ${UNREAD_FETCH_LIMIT}
              ) u
            ) AS unread_raw
          FROM page pg
          ORDER BY pg.last_activity_at DESC, pg.id DESC`;
      },
    }),
    lastMessages: SqlSchema.findAll({
      Request: Schema.Struct({
        applicationId: Schema.String,
        messageIds: Schema.Array(BigintColumn),
      }),
      Result: LastMessageWithSenderRow,
      execute: ({ applicationId, messageIds }) =>
        read`SELECT ${messageCols},
            u.id IS NOT NULL AS has_sender,
            u.nickname AS sender_nickname,
            u.profile_url AS sender_profile_url
          FROM messages m
          LEFT JOIN users u
            ON u.application_id = ${applicationId} AND u.id = m.sender_id
          WHERE m.id = ANY(${int8Array(messageIds)})
            AND NOT m.is_deleted`,
    }),
    previewParticipants: SqlSchema.findAll({
      Request: Schema.Struct({
        applicationId: Schema.String,
        userId: Schema.String,
        channelIds: Schema.Array(Schema.String),
      }),
      Result: PreviewParticipantRow,
      execute: ({ applicationId, userId, channelIds }) =>
        read`WITH ranked AS (
            SELECT
              p.*,
              u.id IS NOT NULL AS has_user,
              u.nickname,
              u.profile_url,
              ROW_NUMBER() OVER (
                PARTITION BY p.channel_id
                ORDER BY (p.user_id = ${userId}), p.joined_at ASC, p.user_id ASC
              ) AS rn,
              COUNT(*) OVER (PARTITION BY p.channel_id)::int AS participant_count
            FROM channel_participants p
            LEFT JOIN users u
              ON u.application_id = p.application_id AND u.id = p.user_id
            WHERE p.channel_id = ANY(${uuidArray(channelIds)})
              AND p.application_id = ${applicationId}
              AND p.left_at IS NULL
          )
          SELECT
            channel_id, application_id, is_admin, user_id, role, metadata,
            joined_at, left_at, changed_at, change_xid, activation,
            has_user, nickname, profile_url, participant_count
          FROM ranked
          WHERE rn <= ${MAX_LIST_PARTICIPANTS}
          ORDER BY channel_id, rn`,
    }),
    unreadSummary: SqlSchema.findOne({
      Request: UnreadSummaryRequest,
      Result: UnreadSummaryRow,
      execute: (request) => {
        const where = membershipFilters(request);
        const visible = isVisibleSql(request.userId);
        return read`WITH user_channels AS (
            SELECT c.id, p.joined_at, rr.last_read_msg_id
            FROM channel_participants p
            JOIN channels c
              ON c.id = p.channel_id AND c.application_id = p.application_id
            LEFT JOIN LATERAL (
              SELECT m.created_at
              FROM messages m
              WHERE m.channel_id = c.id
                AND NOT m.is_deleted
                AND ${visible}
              ORDER BY m.id DESC
              LIMIT 1
            ) lm ON TRUE
            LEFT JOIN read_receipts rr
              ON rr.channel_id = c.id AND rr.user_id = p.user_id
            WHERE ${where}
            ORDER BY date_trunc('milliseconds', COALESCE(lm.created_at, c.created_at)) DESC, c.id DESC
            LIMIT ${UNREAD_SUMMARY_CHANNEL_LIMIT + 1}
          ),
          limited AS (
            SELECT id, joined_at, last_read_msg_id
            FROM user_channels
            LIMIT ${UNREAD_SUMMARY_CHANNEL_LIMIT}
          ),
          per_channel AS MATERIALIZED (
            SELECT
              l.id,
              (
                SELECT count(*)::int
                FROM (
                  SELECT 1
                  FROM messages m
                  WHERE m.channel_id = l.id
                    AND NOT m.is_deleted
                    AND m.id > COALESCE(l.last_read_msg_id, 0)
                    AND m.sender_id <> ${request.userId}
                    AND m.type <> 'system'
                    AND m.created_at >= l.joined_at
                    AND ${visible}
                  ORDER BY m.id DESC
                  LIMIT ${UNREAD_FETCH_LIMIT}
                ) u
              ) AS unread_raw
            FROM limited l
          )
          SELECT
            COALESCE(COUNT(*) FILTER (WHERE unread_raw > 0), 0)::int AS unread_channels,
            COALESCE(SUM(LEAST(unread_raw, ${CHANNEL_UNREAD_CAP})), 0)::int AS unread_messages,
            (
              (SELECT count(*) FROM user_channels) > ${UNREAD_SUMMARY_CHANNEL_LIMIT}
              OR COALESCE(BOOL_OR(unread_raw >= ${UNREAD_FETCH_LIMIT}), FALSE)
            ) AS capped
          FROM per_channel`;
      },
    }),
  };
};

export const makeChannelInboxLookups = Effect.gen(function* () {
  const read = yield* ReadDatabase;
  const call = repositoryCall(yield* Metrics);
  const queries = inboxQueries(read);
  const attachments = attachmentQueries(read);

  const listForUser = Effect.fn("ChannelRepository.listForUser")(function* (
    applicationId: string,
    userId: string,
    scope: ChannelReadScope,
    filter: UserChannelFilter,
    after: TimePosition | undefined,
    limit: number,
  ) {
    if (scope === "none") return { channels: [], next: undefined };

    // Run page selection and hydration under a single REPEATABLE READ snapshot
    // so concurrent deletions or membership removals never leak across queries.
    const { page, participantRows, messageRows, attachmentRows } =
      yield* read.withTransaction(
        Effect.gen(function* () {
          yield* read`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
          const rows = yield* queries.listPage({
            applicationId,
            userId,
            roleScope: scope,
            status: filter.status ?? null,
            type: filter.type ?? null,
            positionUs: after?.createdUs ?? null,
            positionId: after?.id ?? null,
            fetchLimit: limit + 1,
          });
          const page = keysetPage(rows, limit, (row) => ({
            createdUs: row.position_us,
            id: row.id,
          }));
          if (page.items.length === 0) {
            return {
              page,
              participantRows: [],
              messageRows: [],
              attachmentRows: [],
            };
          }
          const channelIds = page.items.map((row) => row.id);
          const messageIds = page.items
            .map((row) => row.last_message_id)
            .filter((id): id is number => id !== null);
          const participantRows = yield* queries.previewParticipants({
            applicationId,
            userId,
            channelIds,
          });
          const messageRows =
            messageIds.length > 0
              ? yield* queries.lastMessages({ applicationId, messageIds })
              : [];
          const activeMessageIds = messageRows.map((m) => m.id);
          const attachmentRows =
            activeMessageIds.length > 0
              ? yield* attachments.listByMessageIds(activeMessageIds)
              : [];
          return { page, participantRows, messageRows, attachmentRows };
        }),
      );
    if (page.items.length === 0) return { channels: [], next: undefined };

    const participantsByChannel = new Map<string, ParticipantWithProfile[]>();
    const countByChannel = new Map<string, number>();
    for (const row of participantRows) {
      const { participant_count, ...profileRow } = row;
      countByChannel.set(row.channel_id, participant_count);
      const list = participantsByChannel.get(row.channel_id) ?? [];
      list.push(withProfile(profileRow));
      participantsByChannel.set(row.channel_id, list);
    }

    const attachmentsByMessage = new Map<number, AttachmentRow[]>();
    for (const file of attachmentRows) {
      const list = attachmentsByMessage.get(file.message_id) ?? [];
      list.push(file);
      attachmentsByMessage.set(file.message_id, list);
    }

    const messageById = new Map<number, UserChannelLastMessage>();
    for (const row of messageRows) {
      const { has_sender, sender_nickname, sender_profile_url, ...msg } = row;
      messageById.set(row.id, {
        ...msg,
        ...(has_sender
          ? {
              sender: {
                userId: row.sender_id,
                nickname: sender_nickname ?? row.sender_id,
                ...(sender_profile_url
                  ? { profileUrl: sender_profile_url }
                  : {}),
              },
            }
          : {}),
        attachments: attachmentsByMessage.get(row.id) ?? [],
      });
    }

    const channels: UserChannelSummary[] = page.items.map((row) => {
      const capped = row.unread_raw > CHANNEL_UNREAD_CAP;
      return {
        id: row.id,
        application_id: row.application_id,
        type: row.type,
        status: row.status,
        metadata: row.metadata,
        created_at: row.created_at,
        updated_at: row.updated_at,
        is_admin: row.is_admin,
        participants: participantsByChannel.get(row.id) ?? [],
        participant_count: countByChannel.get(row.id) ?? 0,
        last_activity_at: row.last_activity_at,
        last_message:
          row.last_message_id === null
            ? null
            : (messageById.get(row.last_message_id) ?? null),
        last_read_msg_id: row.last_read_msg_id,
        unread_count: capped ? CHANNEL_UNREAD_CAP : row.unread_raw,
        unread_count_capped: capped,
      };
    });

    return { channels, next: page.next };
  }, call);

  const unreadSummaryForUser = Effect.fn(
    "ChannelRepository.unreadSummaryForUser",
  )(function* (
    applicationId: string,
    userId: string,
    scope: ChannelReadScope,
    filter: UserChannelFilter,
  ) {
    if (scope === "none")
      return { unread_channels: 0, unread_messages: 0, capped: false };
    return yield* queries.unreadSummary({
      applicationId,
      userId,
      roleScope: scope,
      status: filter.status ?? null,
      type: filter.type ?? null,
    });
  }, call);

  return { listForUser, unreadSummaryForUser };
});
