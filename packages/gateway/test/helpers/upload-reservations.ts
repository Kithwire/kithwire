import { randomUUID } from "node:crypto";
import { PgClient } from "@effect/sql-pg";
import { Duration, Effect, Option } from "effect";
import type { NewMessage } from "../../src/db/message-queries";
import { MessageRepository } from "../../src/db/messages";
import type { UploadReservationRow } from "../../src/db/upload-reservation-queries";
import {
  type UploadBudget,
  UploadReservationRepository,
} from "../../src/db/upload-reservations";
import { Metrics } from "../../src/observability/metrics";
import { makeUploadConfirmation } from "../../src/rest/server/upload-confirmation";
import {
  ObjectStorage,
  PRESIGNED_URL_TTL_SECONDS,
} from "../../src/s3/object-storage";
import { uploadKey } from "../../src/s3/storage-keys";

// Upload reservations driven through the gateway's own services over real
// Postgres and RustFS, for suites that run under @effect/vitest. The database
// clock decides every expiry, so time passes by moving the rows (`age`), not
// TestClock.

export const UPLOAD_TTL = Duration.seconds(PRESIGNED_URL_TTL_SECONDS);
export const ROOMY: UploadBudget = { maxUploads: 1000, maxBytes: 1_000_000 };
export const BODY = "12345";

export interface Owner {
  readonly channelId: string;
  readonly userId: string;
}

// A user of the default Application and a Channel of it.
export const seedOwner = Effect.gen(function* () {
  const sql = yield* PgClient.PgClient;
  const owner: Owner = { channelId: randomUUID(), userId: "upload-user" };
  yield* sql`INSERT INTO users (application_id, id) VALUES ('default', ${owner.userId})`;
  yield* sql`INSERT INTO channels (id, application_id, type) VALUES (${owner.channelId}, 'default', 'test')`;
  return owner;
});

// The real PUT of `body` to the URL presigned for the upload.
export const putUpload = (reservation: UploadReservationRow, body: string) =>
  Effect.gen(function* () {
    const storage = yield* ObjectStorage;
    const url = yield* storage.presignPut(
      reservation.storage_key,
      "application/pdf",
      reservation.file_size,
    );
    return yield* Effect.promise(() =>
      fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/pdf" },
        body,
      }),
    );
  });

// What POST /channels/:id/uploads records, and with `stored` the PUT of that
// body.
export const reserve = (
  owner: Owner,
  { stored, budget = ROOMY }: { stored?: string; budget?: UploadBudget } = {},
) =>
  Effect.gen(function* () {
    const reservations = yield* UploadReservationRepository;
    const reservation = yield* reservations.reserve(
      {
        storageKey: uploadKey("default", owner.channelId, randomUUID(), "pdf"),
        applicationId: "default",
        channelId: owner.channelId,
        userId: owner.userId,
        fileSize: BODY.length,
        mimeType: "application/pdf",
        lifetimeSeconds: PRESIGNED_URL_TTL_SECONDS,
      },
      budget,
    );
    if (stored !== undefined) {
      const put = yield* putUpload(reservation, stored);
      if (!put.ok) throw new Error(`Storage refused the upload: ${put.status}`);
    }
    return reservation;
  });

// What `duration` passing does to every reservation: its expiry and its
// cleanup retry time are that much nearer, or further in the past.
export const age = (duration: Duration.Duration) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const passed = Duration.toMillis(duration);
    yield* sql`UPDATE upload_reservations
      SET expires_at = expires_at - ${passed}::int8 * INTERVAL '1 millisecond',
        cleanup_retry_at = cleanup_retry_at - ${passed}::int8 * INTERVAL '1 millisecond'`;
  });

export const senderOf = (owner: Owner) => ({
  applicationId: "default",
  ...owner,
});

export const fileOf = (reservation: UploadReservationRow) => ({
  storage_key: reservation.storage_key,
  file_name: "file.pdf",
});

export const messageOf = (owner: Owner): NewMessage => ({
  channelId: owner.channelId,
  senderId: owner.userId,
  type: "file",
  content: "",
  metadata: {},
  clientMsgId: randomUUID(),
});

// What a file message does with one upload: confirm and copy, store, settle.
// Answers the stored attachment.
export const attach = (owner: Owner, reservation: UploadReservationRow) =>
  Effect.gen(function* () {
    const messages = yield* MessageRepository;
    const uploads = yield* makeUploadConfirmation;
    const confirmed = yield* uploads.confirm(senderOf(owner), [
      fileOf(reservation),
    ]);
    const stored = yield* messages.insertWithAttachments(
      messageOf(owner),
      confirmed,
      senderOf(owner),
    );
    yield* uploads.settle(confirmed, true);
    const [attachment] = stored.attachments;
    if (attachment === undefined) throw new Error("No attachment was stored");
    return attachment;
  });

// The current rows of `reservations` that still exist, in the order given.
export const rowsOf = (...reservations: ReadonlyArray<UploadReservationRow>) =>
  Effect.gen(function* () {
    const repository = yield* UploadReservationRepository;
    const rows = yield* Effect.forEach(reservations, ({ storage_key }) =>
      repository.find(storage_key),
    );
    return rows.flatMap(Option.toArray);
  });

// The storage keys still reserved, in the order given.
export const reserved = (
  ...reservations: ReadonlyArray<UploadReservationRow>
) =>
  Effect.map(rowsOf(...reservations), (rows) =>
    rows.map((row) => row.storage_key),
  );

// The bytes storage serves for `key`, or undefined when it holds no object.
export const bodyOf = (key: string) =>
  Effect.gen(function* () {
    const storage = yield* ObjectStorage;
    const url = yield* storage.presignGet(key);
    return yield* Effect.promise(async () => {
      const response = await fetch(url);
      return response.status === 404 ? undefined : response.text();
    });
  });

export const counted = (
  pick: (metrics: typeof Metrics.Service) => {
    get(): Promise<{ values: ReadonlyArray<{ value: number }> }>;
  },
) =>
  Effect.gen(function* () {
    const metric = pick(yield* Metrics);
    return (yield* Effect.promise(() => metric.get())).values[0]?.value;
  });
