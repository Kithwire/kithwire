import { NOTIFICATION_OVERLAP } from "./notification-overlap";
import type { PgClient } from "@effect/sql-pg";
import { Effect, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { AttachmentJson } from "./attachments";
import { BigintColumn, JsonbObjectColumn } from "./columns";
import { MESSAGE_COLUMNS, MessageRow } from "./message-row";
import { int8Array } from "./pg-codecs";

const SyncMessageRow = Schema.Struct({
  ...MessageRow.fields,
  attachments: Schema.Array(AttachmentJson),
});

export const NewMessage = Schema.Struct({
  channelId: Schema.String,
  senderId: Schema.String,
  type: MessageRow.fields.type,
  content: Schema.String,
  metadata: JsonbObjectColumn,
  clientMsgId: Schema.String,
  customType: Schema.optional(Schema.String),
  parentId: Schema.optional(BigintColumn),
});
export type NewMessage = typeof NewMessage.Type;

export const MessagePage = Schema.Struct({
  before: Schema.optional(BigintColumn),
  after: Schema.optional(BigintColumn),
  limit: Schema.optional(Schema.Int),
});
export type MessagePage = typeof MessagePage.Type;

const PageRequest = Schema.Struct({
  channelId: Schema.String,
  cursor: BigintColumn,
  fetchLimit: Schema.Int,
});

const LatestRequest = Schema.Struct({
  channelId: Schema.String,
  fetchLimit: Schema.Int,
});

export const MessageUpdates = Schema.Struct({
  content: Schema.optional(Schema.String),
  metadata: Schema.optional(JsonbObjectColumn),
});
export type MessageUpdates = typeof MessageUpdates.Type;

const BoundMessage = Schema.Struct({
  messageId: BigintColumn,
  channelId: Schema.String,
});

const UpdateRequest = Schema.Struct({
  channelId: Schema.String,
  messageId: BigintColumn,
  ...MessageUpdates.fields,
});

export const CardActionRecord = Schema.Struct({
  user_id: Schema.String,
  action: Schema.String,
  data: JsonbObjectColumn,
  at: Schema.String,
});
export type CardActionRecord = typeof CardActionRecord.Type;

const CardActionRequest = Schema.Struct({
  messageId: BigintColumn,
  channelId: Schema.String,
  record: CardActionRecord,
});

const SearchRequest = Schema.Struct({
  channelId: Schema.String,
  query: Schema.String,
  limit: Schema.Int,
});

const ClientMsgIdRequest = Schema.Struct({
  channelId: Schema.String,
  senderId: Schema.String,
  clientMsgId: Schema.String,
});

export const SyncCursor = Schema.Struct({
  channelId: Schema.String,
  lastMsgId: BigintColumn,
});
export type SyncCursor = typeof SyncCursor.Type;

const SyncRequest = Schema.Struct({
  cursors: Schema.Array(SyncCursor),
  fetchLimit: Schema.Int,
});

// MESSAGE_COLUMNS as a select list, qualified by `table` when given.
const messageColumns = (sql: PgClient.PgClient, table?: string) =>
  sql.literal(
    MESSAGE_COLUMNS.map((column) =>
      table === undefined ? column : `${table}.${column}`,
    ).join(", "),
  );

export const messageReadQueries = (sql: PgClient.PgClient) => ({
  pageBefore: SqlSchema.findAll({
    Request: PageRequest,
    Result: MessageRow,
    execute: ({ channelId, cursor, fetchLimit }) =>
      sql`SELECT ${messageColumns(sql)} FROM messages WHERE channel_id = ${channelId} AND id < ${cursor} AND is_deleted = false ORDER BY id DESC LIMIT ${fetchLimit}`,
  }),
  pageAfter: SqlSchema.findAll({
    Request: PageRequest,
    Result: MessageRow,
    execute: ({ channelId, cursor, fetchLimit }) =>
      sql`SELECT ${messageColumns(sql)} FROM messages WHERE channel_id = ${channelId} AND id > ${cursor} AND is_deleted = false ORDER BY id ASC LIMIT ${fetchLimit}`,
  }),
  pageLatest: SqlSchema.findAll({
    Request: LatestRequest,
    Result: MessageRow,
    execute: ({ channelId, fetchLimit }) =>
      sql`SELECT ${messageColumns(sql)} FROM messages WHERE channel_id = ${channelId} AND is_deleted = false ORDER BY id DESC LIMIT ${fetchLimit}`,
  }),
  findById: SqlSchema.findOneOption({
    Request: BigintColumn,
    Result: MessageRow,
    execute: (messageId) =>
      sql`SELECT ${messageColumns(sql)} FROM messages WHERE id = ${messageId}`,
  }),
  findByClientMsgId: SqlSchema.findOneOption({
    Request: ClientMsgIdRequest,
    Result: MessageRow,
    execute: ({ channelId, senderId, clientMsgId }) =>
      sql`SELECT ${messageColumns(sql)} FROM messages WHERE client_msg_id = ${clientMsgId} AND channel_id = ${channelId} AND sender_id = ${senderId}`,
  }),
  // Bounds the later statements of the current transaction, and only those.
  limitStatementTime: SqlSchema.void({
    Request: Schema.Int,
    execute: (milliseconds) =>
      sql`SELECT set_config('statement_timeout', ${String(milliseconds)}, true)`,
  }),
  search: SqlSchema.findAll({
    Request: SearchRequest,
    Result: MessageRow,
    execute: ({ channelId, query, limit }) =>
      sql`SELECT ${messageColumns(sql)} FROM messages WHERE channel_id = ${channelId} AND is_deleted = false
          AND search_vector @@ plainto_tsquery('english', ${query})
          ORDER BY id DESC LIMIT ${limit}`,
  }),
  // Select at most cap + 1 through the time index before sorting by ID.
  // MATERIALIZED prevents an ID-ordered plan from scanning old history.
  sinceJoin: SqlSchema.findAll({
    Request: Schema.Struct({
      channelId: Schema.String,
      joinedAt: Schema.String,
      fetchLimit: Schema.Int,
    }),
    Result: SyncMessageRow,
    execute: ({ channelId, joinedAt, fetchLimit }) =>
      sql`WITH recent AS MATERIALIZED (
            SELECT ${messageColumns(sql)} FROM messages
            WHERE channel_id = ${channelId} AND is_deleted = false
              AND created_at >= ${joinedAt}::timestamptz - ${NOTIFICATION_OVERLAP}::interval
            ORDER BY created_at, id LIMIT ${fetchLimit}
          )
          SELECT ${messageColumns(sql, "recent")}, COALESCE((SELECT jsonb_agg(a ORDER BY a.id) FROM attachments a WHERE a.message_id = recent.id), '[]'::jsonb) AS attachments
          FROM recent ORDER BY id`,
  }),
  sync: SqlSchema.findAll({
    Request: SyncRequest,
    Result: SyncMessageRow,
    execute: ({ cursors, fetchLimit }) =>
      sql`WITH requested AS (
            SELECT channel_id::uuid AS channel_id, min(last_msg_id) AS last_msg_id
            FROM UNNEST(${cursors.map((c) => c.channelId)}::text[], ${int8Array(cursors.map((c) => c.lastMsgId))}::bigint[]) AS cursors(channel_id, last_msg_id)
            GROUP BY channel_id
          ), ranked AS (
            SELECT ${messageColumns(sql, "m")}, ROW_NUMBER() OVER (PARTITION BY m.channel_id ORDER BY m.id) AS row_number
            FROM messages m JOIN requested r ON m.channel_id = r.channel_id
            WHERE m.id > r.last_msg_id AND m.is_deleted = false
          )
          SELECT ${messageColumns(sql, "ranked")}, COALESCE((SELECT jsonb_agg(a ORDER BY a.id) FROM attachments a WHERE a.message_id = ranked.id), '[]'::jsonb) AS attachments
          FROM ranked WHERE row_number <= ${fetchLimit} ORDER BY channel_id, id`,
  }),
});

const markDeletedRows = (sql: PgClient.PgClient) =>
  SqlSchema.findAll({
    Request: BoundMessage,
    Result: Schema.Struct({ id: BigintColumn }),
    execute: ({ messageId, channelId }) =>
      sql`UPDATE messages SET is_deleted = true, updated_at = NOW() WHERE id = ${messageId} AND channel_id = ${channelId} RETURNING id`,
  });

export const messageWriteQueries = (sql: PgClient.PgClient) => {
  const deleted = markDeletedRows(sql);
  return {
    insert: SqlSchema.findOne({
      Request: NewMessage,
      Result: MessageRow,
      execute: (m) =>
        sql`INSERT INTO messages (channel_id, sender_id, type, content, metadata, client_msg_id, custom_type, parent_id)
          VALUES (${m.channelId}, ${m.senderId}, ${m.type}, ${m.content}, ${sql.json(m.metadata)}, ${m.clientMsgId}, ${m.customType ?? null}, ${m.parentId ?? null})
          RETURNING ${messageColumns(sql)}`,
    }),
    update: SqlSchema.findOneOption({
      Request: UpdateRequest,
      Result: MessageRow,
      execute: ({ messageId, channelId, content, metadata }) => {
        const assignments = [
          ...(content === undefined ? [] : [sql`content = ${content}`]),
          // Clients cannot send _actions (reserved), so an edit that replaces
          // metadata must carry the recorded Card Actions forward.
          ...(metadata === undefined
            ? []
            : [
                sql`metadata = CASE WHEN metadata ? '_actions'
                    THEN ${sql.json(metadata)} || jsonb_build_object('_actions', metadata->'_actions')
                    ELSE ${sql.json(metadata)} END`,
              ]),
          sql`updated_at = NOW()`,
        ];
        return sql`UPDATE messages SET ${sql.csv(assignments)} WHERE id = ${messageId} AND channel_id = ${channelId} AND is_deleted = false RETURNING ${messageColumns(sql)}`;
      },
    }),
    // One UPDATE appends atomically, so concurrent responders never overwrite
    // each other. No row when the target is not a live custom card in the given
    // channel.
    appendCardAction: SqlSchema.findOneOption({
      Request: CardActionRequest,
      Result: MessageRow,
      execute: ({ messageId, channelId, record }) =>
        sql`UPDATE messages
          SET metadata = jsonb_set(
                COALESCE(metadata, '{}'::jsonb),
                '{_actions}',
                COALESCE(metadata->'_actions', '[]'::jsonb) || ${sql.json(record)}
              ),
              updated_at = NOW()
          WHERE id = ${messageId} AND channel_id = ${channelId} AND type = 'custom' AND is_deleted = false
          RETURNING ${messageColumns(sql)}`,
    }),
    // True when the channel has the message.
    markDeleted: (message: typeof BoundMessage.Type) =>
      Effect.map(deleted(message), (rows) => rows.length > 0),
  };
};
