import type { PgClient } from "@effect/sql-pg";
import { Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { AttachmentRow } from "./attachments";
import { BigintColumn, TimestamptzColumn } from "./columns";
import { textArray } from "./pg-codecs";

// How many times the gateway copies one upload for a message: one attempt
// each. An attempt that stores no message (a lost race, a storage failure)
// leaves the upload for the next, up to this many; it bounds what one upload
// can make storage copy, and the keys cleanup deletes for it.
export const MAX_UPLOAD_COPIES = 5;

// One presigned upload (sql/018): who may attach the object PUT to
// `storage_key`, to which Channel, and the size and type it was granted for.
export const UploadReservationRow = Schema.Struct({
  storage_key: Schema.String,
  application_id: Schema.String,
  channel_id: Schema.String,
  user_id: Schema.String,
  file_size: BigintColumn,
  mime_type: Schema.String,
  created_at: TimestamptzColumn,
  expires_at: TimestamptzColumn,
  consumed_at: Schema.NullOr(TimestamptzColumn),
  copies: Schema.Array(Schema.String),
  cleanup_attempts: Schema.Int,
  cleanup_retry_at: Schema.NullOr(TimestamptzColumn),
});
export type UploadReservationRow = typeof UploadReservationRow.Type;

// A reservation as it is now. `expired` is the database's answer: its clock
// set `expires_at`, and its clock decides whether a message may still
// consume the reservation.
export const CurrentReservation = Schema.Struct({
  ...UploadReservationRow.fields,
  expired: Schema.Boolean,
});
export type CurrentReservation = typeof CurrentReservation.Type;

const NewReservation = Schema.Struct({
  storageKey: Schema.String,
  applicationId: Schema.String,
  channelId: Schema.String,
  userId: Schema.String,
  fileSize: BigintColumn,
  mimeType: Schema.String,
  // From now, by the database's clock.
  lifetimeSeconds: Schema.Int,
});
export type NewReservation = typeof NewReservation.Type;

const Owner = Schema.Struct({
  applicationId: Schema.String,
  userId: Schema.String,
});

// The reservation of `storageKey`, when it is this user's for this Channel.
const Claim = Schema.Struct({
  ...Owner.fields,
  channelId: Schema.String,
  storageKey: Schema.String,
});

// A key the gateway is about to copy the upload to.
const Copy = Schema.Struct({ ...Claim.fields, copyKey: Schema.String });
export type UploadCopy = typeof Copy.Type;

// The upload consumed for a Message: its attachment names `copyKey`.
const Attach = Schema.Struct({
  ...Copy.fields,
  messageId: BigintColumn,
  fileName: Schema.String,
});

const mine = (sql: PgClient.PgClient, claim: typeof Claim.Type) =>
  sql`storage_key = ${claim.storageKey}
      AND application_id = ${claim.applicationId}
      AND channel_id = ${claim.channelId}
      AND user_id = ${claim.userId}`;

// Shared with MessageRepository, which attaches uploads inside the
// transaction that stores their Message.
export const uploadAttachmentQueries = (sql: PgClient.PgClient) => ({
  // Consumes the reservation and stores its attachment in one statement. The
  // attachment names the copy the gateway made for this message, never the
  // key the upload URL writes; its size and type are the reservation's, and
  // only the display name is the sender's. No row when the reservation is not
  // this user's to attach to this Channel now: unknown, another user's or
  // Channel's, already consumed (a concurrent attach waits on the row and
  // then finds it consumed), expired by the database's clock, or without
  // that copy.
  attach: SqlSchema.findOneOption({
    Request: Attach,
    Result: AttachmentRow,
    execute: (upload) =>
      sql`WITH consumed AS (
            UPDATE upload_reservations SET consumed_at = now()
            WHERE ${mine(sql, upload)}
              AND consumed_at IS NULL
              AND expires_at > now()
              AND ${upload.copyKey} = ANY(copies)
            RETURNING mime_type, file_size
          )
          INSERT INTO attachments (message_id, storage_key, file_name, mime_type, file_size)
          SELECT ${upload.messageId}, ${upload.copyKey}, ${upload.fileName}, mime_type, file_size FROM consumed
          RETURNING *`,
  }),
});

// A reservation cleanup has claimed, and the objects to delete for it: the
// upload and its copies, without any key an attachment names.
const DueReservation = Schema.Struct({
  storage_key: Schema.String,
  // Never consumed by a message.
  abandoned: Schema.Boolean,
  object_keys: Schema.Array(Schema.String),
});

export const reservationQueries = (sql: PgClient.PgClient) => ({
  // Held until the transaction ends, so one user's reservations are counted
  // one after another. NO KEY UPDATE leaves the KEY SHARE locks of the
  // foreign keys to the user free.
  lockOwner: SqlSchema.findOne({
    Request: Owner,
    Result: Schema.Struct({ id: Schema.String }),
    execute: ({ applicationId, userId }) =>
      sql`SELECT id FROM users WHERE application_id = ${applicationId} AND id = ${userId} FOR NO KEY UPDATE`,
  }),
  pending: SqlSchema.findOne({
    Request: Owner,
    Result: Schema.Struct({ uploads: Schema.Int, bytes: BigintColumn }),
    execute: ({ applicationId, userId }) =>
      sql`SELECT count(*)::int AS uploads, COALESCE(sum(file_size), 0)::int8 AS bytes
          FROM upload_reservations
          WHERE application_id = ${applicationId} AND user_id = ${userId}
            AND consumed_at IS NULL AND expires_at > now()`,
  }),
  // Read from the primary: a replica's lag must not answer "unknown" for an
  // upload reserved a moment ago.
  find: SqlSchema.findOneOption({
    Request: Schema.String,
    Result: CurrentReservation,
    execute: (storageKey) =>
      sql`SELECT *, expires_at <= now() AS expired
          FROM upload_reservations WHERE storage_key = ${storageKey}`,
  }),
  insert: SqlSchema.findOne({
    Request: NewReservation,
    Result: UploadReservationRow,
    execute: (reservation) =>
      sql`INSERT INTO upload_reservations (storage_key, application_id, channel_id, user_id, file_size, mime_type, expires_at)
          VALUES (${reservation.storageKey}, ${reservation.applicationId}, ${reservation.channelId}, ${reservation.userId}, ${reservation.fileSize}, ${reservation.mimeType},
            now() + ${reservation.lifetimeSeconds}::int8 * INTERVAL '1 second')
          RETURNING *`,
  }),
  recordCopy: SqlSchema.findOneOption({
    Request: Copy,
    Result: Schema.Struct({ storage_key: Schema.String }),
    execute: (copy) =>
      sql`UPDATE upload_reservations SET copies = array_append(copies, ${copy.copyKey})
          WHERE ${mine(sql, copy)}
            AND consumed_at IS NULL
            AND expires_at > now()
            AND cardinality(copies) < ${MAX_UPLOAD_COPIES}
          RETURNING storage_key`,
  }),
  unattached: SqlSchema.findAll({
    Request: Schema.Array(Schema.String),
    Result: Schema.Struct({ object_key: Schema.String }),
    execute: (objectKeys) =>
      sql`SELECT object_key FROM unnest(${textArray(objectKeys)}) AS object_key
          WHERE NOT EXISTS (SELECT 1 FROM attachments WHERE attachments.storage_key = object_key)`,
  }),
  // The oldest reservations past their expiry by `graceSeconds`, consumed or
  // not. Locked until the claiming transaction ends, and skipped by every
  // other gateway's cleanup meanwhile; a message consuming a claimed
  // reservation waits, then finds the row gone. The same statement leaves
  // out every key an attachment names, however that row came to be: no
  // sweep deletes the bytes of a stored message.
  claimDue: SqlSchema.findAll({
    Request: Schema.Struct({ graceSeconds: Schema.Int, limit: Schema.Int }),
    Result: DueReservation,
    execute: ({ graceSeconds, limit }) =>
      sql`WITH due AS (
            SELECT storage_key, copies, consumed_at FROM upload_reservations
            WHERE expires_at <= now() - ${graceSeconds}::int8 * INTERVAL '1 second'
              AND (cleanup_retry_at IS NULL OR cleanup_retry_at <= now())
            ORDER BY expires_at LIMIT ${limit}
            FOR UPDATE SKIP LOCKED
          )
          SELECT due.storage_key, due.consumed_at IS NULL AS abandoned,
            ARRAY(
              SELECT object_key FROM unnest(array_prepend(due.storage_key, due.copies)) AS object_key
              WHERE NOT EXISTS (SELECT 1 FROM attachments WHERE attachments.storage_key = object_key)
            ) AS object_keys
          FROM due`,
  }),
  remove: SqlSchema.void({
    Request: Schema.Array(Schema.String),
    execute: (storageKeys) =>
      sql`DELETE FROM upload_reservations WHERE storage_key = ANY(${textArray(storageKeys)})`,
  }),
  // Five minutes after the first refusal, doubling to a day.
  postpone: SqlSchema.findAll({
    Request: Schema.Array(Schema.String),
    Result: Schema.Struct({ cleanup_attempts: Schema.Int }),
    execute: (storageKeys) =>
      sql`UPDATE upload_reservations
          SET cleanup_attempts = cleanup_attempts + 1,
            cleanup_retry_at = now() + LEAST(
              INTERVAL '5 minutes' * power(2, LEAST(cleanup_attempts, 10)),
              INTERVAL '1 day')
          WHERE storage_key = ANY(${textArray(storageKeys)})
          RETURNING cleanup_attempts`,
  }),
});
