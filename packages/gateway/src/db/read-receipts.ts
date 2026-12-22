import { ReadDatabase } from "./postgres-client";
import { PgClient } from "@effect/sql-pg";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { BigintColumn, TimestamptzColumn } from "./columns";
import { repositoryCall } from "./repository-call";
import { Metrics } from "../observability/metrics";

export const ReadReceiptRow = Schema.Struct({
  channel_id: Schema.String,
  user_id: Schema.String,
  last_read_msg_id: BigintColumn,
  updated_at: TimestamptzColumn,
});
export type ReadReceiptRow = typeof ReadReceiptRow.Type;

const ReadPosition = Schema.Struct({
  channelId: Schema.String,
  userId: Schema.String,
  lastReadMsgId: BigintColumn,
});

const AdvancedPosition = Schema.Struct({ last_read_msg_id: BigintColumn });

// Safety net: a large support or group channel would otherwise dump thousands
// of rows on every channel open.
const MAX_RECEIPTS = 500;

export class ReadReceiptRepository extends Context.Service<
  ReadReceiptRepository,
  {
    /**
     * Moves the user's read position forward to `lastReadMsgId`. Answers the
     * committed position when it advanced, and nothing when the stored
     * position was already there or further: positions never move back.
     */
    advance(
      channelId: string,
      userId: string,
      lastReadMsgId: number,
    ): Effect.Effect<Option.Option<number>>;
    list(channelId: string): Effect.Effect<ReadonlyArray<ReadReceiptRow>>;
  }
>()("@kithwire/gateway/db/ReadReceiptRepository") {
  static readonly layer = Layer.effect(
    ReadReceiptRepository,
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const read = yield* ReadDatabase;
      const call = repositoryCall(yield* Metrics);

      const advancePosition = SqlSchema.findOneOption({
        Request: ReadPosition,
        Result: AdvancedPosition,
        execute: ({ channelId, userId, lastReadMsgId }) =>
          sql`INSERT INTO read_receipts (channel_id, user_id, last_read_msg_id)
              VALUES (${channelId}, ${userId}, ${lastReadMsgId})
              ON CONFLICT (channel_id, user_id)
              DO UPDATE SET last_read_msg_id = EXCLUDED.last_read_msg_id, updated_at = NOW()
              WHERE read_receipts.last_read_msg_id < EXCLUDED.last_read_msg_id
              RETURNING last_read_msg_id`,
      });
      const listReceipts = SqlSchema.findAll({
        Request: Schema.String,
        Result: ReadReceiptRow,
        execute: (channelId) =>
          read`SELECT * FROM read_receipts WHERE channel_id = ${channelId} ORDER BY updated_at DESC LIMIT ${MAX_RECEIPTS}`,
      });

      const advance = Effect.fn("ReadReceiptRepository.advance")(
        (channelId: string, userId: string, lastReadMsgId: number) =>
          advancePosition({ channelId, userId, lastReadMsgId }).pipe(
            Effect.map((row) => Option.map(row, (r) => r.last_read_msg_id)),
          ),
        call,
      );
      const list = Effect.fn("ReadReceiptRepository.list")(listReceipts, call);

      return ReadReceiptRepository.of({ advance, list });
    }),
  );
}
