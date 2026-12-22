import { ReadDatabase } from "./postgres-client";
import type { PgClient } from "@effect/sql-pg";
import { Context, Effect, Layer, type Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { BigintColumn, TimestamptzColumn } from "./columns";
import { int8Array } from "./pg-codecs";
import { repositoryCall } from "./repository-call";
import { Metrics } from "../observability/metrics";

export const AttachmentRow = Schema.Struct({
  id: BigintColumn,
  message_id: BigintColumn,
  storage_key: Schema.String,
  file_name: Schema.String,
  mime_type: Schema.String,
  file_size: BigintColumn,
  thumbnail_key: Schema.NullOr(Schema.String),
  created_at: TimestamptzColumn,
});
export type AttachmentRow = typeof AttachmentRow.Type;

// The same row as jsonb_agg emits it: timestamps arrive as ISO strings.
export const AttachmentJson = Schema.Struct({
  ...AttachmentRow.fields,
  created_at: Schema.DateFromString,
});

// Shared with MessageRepository, which reads attachments inside its own
// timings. Attachments are written only by consuming an upload reservation
// (upload-reservations.ts uploadAttachmentQueries).
export const attachmentQueries = (sql: PgClient.PgClient) => ({
  listByMessageId: SqlSchema.findAll({
    Request: BigintColumn,
    Result: AttachmentRow,
    execute: (messageId) =>
      sql`SELECT * FROM attachments WHERE message_id = ${messageId} ORDER BY id`,
  }),
  listByMessageIds: SqlSchema.findAll({
    Request: Schema.Array(BigintColumn),
    Result: AttachmentRow,
    execute: (messageIds) =>
      sql`SELECT * FROM attachments WHERE message_id = ANY(${int8Array(messageIds)}) ORDER BY id`,
  }),
});

export class AttachmentRepository extends Context.Service<
  AttachmentRepository,
  {
    listByMessageId(
      messageId: number,
    ): Effect.Effect<ReadonlyArray<AttachmentRow>>;
    // An attachment of a Message of the channel that is not deleted: what
    // the channel's history shows.
    findInChannel(
      attachmentId: number,
      channelId: string,
    ): Effect.Effect<Option.Option<AttachmentRow>>;
  }
>()("@kithwire/gateway/db/AttachmentRepository") {
  static readonly layer = Layer.effect(
    AttachmentRepository,
    Effect.gen(function* () {
      const sql = yield* ReadDatabase;
      const call = repositoryCall(yield* Metrics);
      const queries = attachmentQueries(sql);

      const listByMessageId = Effect.fn("AttachmentRepository.listByMessageId")(
        queries.listByMessageId,
        call,
      );

      const inChannel = SqlSchema.findOneOption({
        Request: Schema.Struct({ id: BigintColumn, channelId: Schema.String }),
        Result: AttachmentRow,
        execute: ({ id, channelId }) =>
          sql`SELECT a.* FROM attachments a JOIN messages m ON m.id = a.message_id
            WHERE a.id = ${id} AND m.channel_id = ${channelId} AND m.is_deleted = false`,
      });
      const findInChannel = Effect.fn("AttachmentRepository.findInChannel")(
        (attachmentId: number, channelId: string) =>
          inChannel({ id: attachmentId, channelId }),
        call,
      );

      return AttachmentRepository.of({ listByMessageId, findInChannel });
    }),
  );
}
