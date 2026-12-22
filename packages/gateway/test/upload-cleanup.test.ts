import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, expect, it } from "@effect/vitest";
import { PgClient } from "@effect/sql-pg";
import { Deferred, Duration, Effect, Fiber, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import type { UploadReservationRow } from "../src/db/upload-reservation-queries";
import {
  type UploadBudget,
  UploadReservationRepository,
} from "../src/db/upload-reservations";
import { servicesLayer } from "../src/gateway-layer";
import { ObjectStorage, ObjectStorageError } from "../src/s3/object-storage";
import {
  makeUploadCleanup,
  UPLOAD_CLEANUP_BATCH,
  UPLOAD_CLEANUP_GRACE,
  UPLOAD_CLEANUP_INTERVAL,
  uploadCleanupLayer,
} from "../src/s3/upload-cleanup";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { testConfig } from "./helpers/gateway";
import {
  age,
  attach,
  BODY,
  bodyOf,
  counted,
  type Owner,
  putUpload,
  reserve,
  reserved,
  rowsOf,
  seedOwner,
  UPLOAD_TTL,
} from "./helpers/upload-reservations";

// What expired reservations leave behind is deleted by the gateway: real
// Postgres and RustFS. Expiry is the database clock's, so time passes by
// moving the rows; TestClock only drives the gateway fiber's interval.

beforeEach(resetDatabase);

const pool = createFixturePool();
afterAll(() => pool.end());

const services = servicesLayer(testConfig());
const GRACE_SECONDS = Duration.toSeconds(UPLOAD_CLEANUP_GRACE);
const MINUTE = Duration.minutes(1);
// Expired long enough ago for cleanup to delete it now.
const DUE = Duration.sum(UPLOAD_TTL, UPLOAD_CLEANUP_GRACE);

const reservationCount = Effect.gen(function* () {
  const sql = yield* PgClient.PgClient;
  const [row] =
    yield* sql`SELECT count(*)::int AS total FROM upload_reservations`;
  return row?.["total"];
});

// Reservations nothing was uploaded for, expired long enough ago for cleanup
// to delete them now. Answers their storage keys.
const reserveDue = (owner: Owner, count = 1) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const rows =
      yield* sql`INSERT INTO upload_reservations (storage_key, application_id, channel_id, user_id, file_size, mime_type, expires_at)
      SELECT 'uploads/apps/default/channels/' || ${owner.channelId} || '/files/' || gen_random_uuid() || '.pdf',
        'default', ${owner.channelId}::uuid, ${owner.userId}, 5, 'application/pdf',
        now() - ${GRACE_SECONDS}::int8 * INTERVAL '1 second'
      FROM generate_series(1, ${count})
      RETURNING storage_key`;
    return rows.map((row) => String(row["storage_key"]));
  });

// A message with one attachment named `storageKey`, written without
// consuming any reservation: direct SQL, or a gateway that predates
// reservations.
const attachDirectly = (owner: Owner, storageKey: string) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    yield* sql`WITH message AS (
        INSERT INTO messages (channel_id, sender_id, type, content, client_msg_id)
        VALUES (${owner.channelId}, ${owner.userId}, 'file', '', ${randomUUID()})
        RETURNING id
      )
      INSERT INTO attachments (message_id, storage_key, file_name, mime_type, file_size)
      SELECT id, ${storageKey}, 'file.pdf', 'application/pdf', ${BODY.length} FROM message`;
  });

// A cleanup whose storage refuses to delete `refusedKey`, as S3 reports one
// key of a bulk deletion it denied, and deletes every other key for real.
// `asked` collects what it was asked to delete.
const cleanupRefusing = (refusedKey: string, asked: Array<string>) =>
  Effect.gen(function* () {
    const storage = yield* ObjectStorage;
    return yield* makeUploadCleanup.pipe(
      Effect.provideService(
        ObjectStorage,
        ObjectStorage.of({
          ...storage,
          remove: (keys) => {
            asked.push(...keys);
            return storage
              .remove(keys.filter((key) => key !== refusedKey))
              .pipe(
                Effect.map((refused) =>
                  keys.includes(refusedKey)
                    ? [...refused, refusedKey]
                    : refused,
                ),
              );
          },
        }),
      ),
    );
  });

it.effect(
  "deletes an abandoned upload and its object an hour after it expired, and of an attached one only what its message does not serve",
  () =>
    Effect.gen(function* () {
      const owner = yield* seedOwner;
      const abandoned = yield* reserve(owner, { stored: BODY });
      const neverUploaded = yield* reserve(owner);
      const attached = yield* reserve(owner, { stored: BODY });
      const attachment = yield* attach(owner, attached);
      const sweep = yield* makeUploadCleanup;
      const all = [abandoned, neverUploaded, attached];
      const keys = all.map((reservation) => reservation.storage_key);

      yield* sweep();
      expect(yield* reserved(...all)).toEqual(keys);

      // Expired, but its object is kept for an upload still arriving.
      yield* age(Duration.sum(UPLOAD_TTL, MINUTE));
      yield* sweep();
      expect(yield* reserved(...all)).toEqual(keys);
      expect(yield* bodyOf(abandoned.storage_key)).toBe(BODY);

      yield* age(UPLOAD_CLEANUP_GRACE);
      yield* sweep();

      expect(yield* reserved(...all)).toEqual([]);
      expect(yield* bodyOf(abandoned.storage_key)).toBeUndefined();
      expect(yield* bodyOf(attachment.storage_key)).toBe(BODY);
      expect(
        yield* counted((metrics) => metrics.uploadReservationsExpired),
      ).toBe(2);
    }).pipe(Effect.provide(services)),
  30000,
);

it.effect(
  "deletes the object an upload URL wrote again after its message was stored, and never the attachment's",
  () =>
    Effect.gen(function* () {
      const owner = yield* seedOwner;
      const attached = yield* reserve(owner, { stored: BODY });
      const attachment = yield* attach(owner, attached);
      expect(yield* bodyOf(attached.storage_key)).toBeUndefined();
      // The presigned PUT is good for its whole hour.
      expect((yield* putUpload(attached, "AGAIN")).ok).toBe(true);
      expect(yield* bodyOf(attached.storage_key)).toBe("AGAIN");
      yield* age(DUE);

      yield* (yield* makeUploadCleanup)();

      expect(yield* bodyOf(attached.storage_key)).toBeUndefined();
      expect(yield* bodyOf(attachment.storage_key)).toBe(BODY);
      expect(yield* reserved(attached)).toEqual([]);
      // Consumed by a message: not an abandoned upload.
      expect(
        yield* counted((metrics) => metrics.uploadReservationsExpired),
      ).toBe(0);
    }).pipe(Effect.provide(services)),
  30000,
);

it.effect(
  "never deletes an object an attachment names, however that attachment came to be",
  () =>
    Effect.gen(function* () {
      const owner = yield* seedOwner;
      const sql = yield* PgClient.PgClient;
      const storage = yield* ObjectStorage;
      // Neither reservation was consumed, yet a message serves the upload
      // object of the first and a recorded copy of the second.
      const named = yield* reserve(owner, { stored: BODY });
      yield* attachDirectly(owner, named.storage_key);
      const copied = yield* reserve(owner, { stored: BODY });
      const copyKey = `apps/default/channels/${owner.channelId}/files/${randomUUID()}.pdf`;
      const { etag } = Option.getOrThrow(
        yield* storage.head(copied.storage_key),
      );
      expect(
        yield* storage.copy({
          from: copied.storage_key,
          etag,
          to: copyKey,
          contentType: "application/pdf",
        }),
      ).toBe(true);
      yield* sql`UPDATE upload_reservations SET copies = ARRAY[${copyKey}] WHERE storage_key = ${copied.storage_key}`;
      yield* attachDirectly(owner, copyKey);
      yield* age(DUE);

      yield* (yield* makeUploadCleanup)();

      expect(yield* bodyOf(named.storage_key)).toBe(BODY);
      expect(yield* bodyOf(copyKey)).toBe(BODY);
      // What no attachment names is deleted, and the reservations with it.
      expect(yield* bodyOf(copied.storage_key)).toBeUndefined();
      expect(yield* reserved(named, copied)).toEqual([]);
    }).pipe(Effect.provide(services)),
  30000,
);

it.effect(
  "an object storage refuses to delete postpones only its own reservation, each time for longer",
  () =>
    Effect.gen(function* () {
      const owner = yield* seedOwner;
      const refused = yield* reserve(owner, { stored: BODY });
      const newer = yield* reserve(owner, { stored: BODY });
      yield* age(DUE);
      const asked: Array<string> = [];
      const sweep = yield* cleanupRefusing(refused.storage_key, asked);
      const attempts = Effect.map(rowsOf(refused), (rows) =>
        rows.map((row) => row.cleanup_attempts),
      );

      yield* sweep();

      // The newer upload is reclaimed although the oldest cannot be.
      expect(yield* reserved(refused, newer)).toEqual([refused.storage_key]);
      expect(yield* bodyOf(newer.storage_key)).toBeUndefined();
      expect(yield* attempts).toEqual([1]);

      // Not asked again before its retry time, while later uploads are.
      const later = yield* reserveDue(owner);
      asked.length = 0;
      yield* sweep();
      expect(asked).toEqual(later);
      expect(yield* reservationCount).toBe(1);

      // Five minutes after the first refusal, ten after the second.
      yield* age(Duration.minutes(5));
      asked.length = 0;
      yield* sweep();
      expect(asked).toEqual([refused.storage_key]);
      expect(yield* attempts).toEqual([2]);
      yield* age(Duration.minutes(6));
      asked.length = 0;
      yield* sweep();
      expect(asked).toEqual([]);

      expect(
        yield* counted((metrics) => metrics.uploadCleanupRefusedObjects),
      ).toBe(2);
      expect(yield* counted((metrics) => metrics.uploadCleanupFailures)).toBe(
        0,
      );

      // Storage relents: the object and its reservation go.
      yield* age(Duration.minutes(4));
      yield* (yield* makeUploadCleanup)();
      expect(yield* reserved(refused)).toEqual([]);
      expect(yield* bodyOf(refused.storage_key)).toBeUndefined();
    }).pipe(Effect.provide(services)),
  30000,
);

it.effect(
  "keeps every reservation when storage cannot be asked, and deletes them on a later sweep",
  () =>
    Effect.gen(function* () {
      const owner = yield* seedOwner;
      const storage = yield* ObjectStorage;
      const abandoned = yield* reserve(owner, { stored: BODY });
      yield* age(DUE);
      const failing = yield* makeUploadCleanup.pipe(
        Effect.provideService(
          ObjectStorage,
          ObjectStorage.of({
            ...storage,
            remove: () =>
              Effect.fail(
                new ObjectStorageError({
                  operation: "remove",
                  cause: new Error("storage is down"),
                }),
              ),
          }),
        ),
      );

      yield* failing();

      expect(yield* rowsOf(abandoned)).toMatchObject([
        { storage_key: abandoned.storage_key, cleanup_attempts: 0 },
      ]);
      expect(yield* bodyOf(abandoned.storage_key)).toBe(BODY);
      expect(yield* counted((metrics) => metrics.uploadCleanupFailures)).toBe(
        1,
      );

      yield* (yield* makeUploadCleanup)();
      expect(yield* reserved(abandoned)).toEqual([]);
      expect(yield* bodyOf(abandoned.storage_key)).toBeUndefined();
    }).pipe(Effect.provide(services)),
  30000,
);

it.effect(
  "a batch one gateway is deleting is skipped by another, which neither waits for it nor deletes it",
  () =>
    Effect.gen(function* () {
      const owner = yield* seedOwner;
      const reservations = yield* UploadReservationRepository;
      const storage = yield* ObjectStorage;
      const first = yield* reserve(owner, { stored: BODY });
      const second = yield* reserve(owner);
      yield* age(DUE);
      const claimed = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();

      const holding = yield* reservations
        .removeExpired(GRACE_SECONDS, UPLOAD_CLEANUP_BATCH, (keys) =>
          Deferred.succeed(claimed, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(storage.remove(keys)),
          ),
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(claimed);

      expect(
        yield* reservations.removeExpired(
          GRACE_SECONDS,
          UPLOAD_CLEANUP_BATCH,
          storage.remove,
        ),
      ).toMatchObject({ claimed: 0 });
      expect(yield* bodyOf(first.storage_key)).toBe(BODY);

      yield* Deferred.succeed(release, undefined);
      expect(yield* Fiber.join(holding)).toEqual({
        claimed: 2,
        abandoned: 2,
        refusedObjects: 0,
        attempts: 0,
      });
      expect(yield* reserved(first, second)).toEqual([]);
    }).pipe(Effect.provide(services)),
  30000,
);

it.effect(
  "deletes everything due a batch at a time, objects that were never uploaded included",
  () =>
    Effect.gen(function* () {
      const owner = yield* seedOwner;
      const due = 2 * UPLOAD_CLEANUP_BATCH + 5;
      yield* reserveDue(owner, due);
      const current = yield* reserve(owner);

      yield* (yield* makeUploadCleanup)();

      expect(yield* reservationCount).toBe(1);
      expect(yield* reserved(current)).toEqual([current.storage_key]);
      expect(
        yield* counted((metrics) => metrics.uploadReservationsExpired),
      ).toBe(due);
    }).pipe(Effect.provide(services)),
  30000,
);

it.effect(
  "gives a user its budget back when a reservation expires, and again once it is cleaned up",
  () =>
    Effect.gen(function* () {
      const owner = yield* seedOwner;
      const one: UploadBudget = { maxUploads: 1, maxBytes: 1_000_000 };
      const bytes: UploadBudget = { maxUploads: 1000, maxBytes: BODY.length };
      const held = yield* reserve(owner, { stored: BODY, budget: one });
      expect(yield* Effect.flip(reserve(owner, { budget: one }))).toMatchObject(
        { _tag: "UploadBudgetExceeded", limit: "uploads" },
      );
      expect(
        yield* Effect.flip(reserve(owner, { budget: bytes })),
      ).toMatchObject({ _tag: "UploadBudgetExceeded", limit: "bytes" });

      yield* age(Duration.subtract(UPLOAD_TTL, MINUTE));
      expect(yield* Effect.flip(reserve(owner, { budget: one }))).toMatchObject(
        { _tag: "UploadBudgetExceeded" },
      );
      yield* age(MINUTE);
      const next = yield* reserve(owner, { budget: bytes });
      expect(yield* Effect.flip(reserve(owner, { budget: one }))).toMatchObject(
        { _tag: "UploadBudgetExceeded", limit: "uploads" },
      );

      yield* age(DUE);
      yield* (yield* makeUploadCleanup)();
      expect(yield* reserved(held, next)).toEqual([]);
      yield* reserve(owner, { budget: one });
    }).pipe(Effect.provide(services)),
  30000,
);

it.effect(
  "the gateway's own fiber sweeps when it starts and again every interval",
  () =>
    Effect.gen(function* () {
      const owner = yield* seedOwner;
      // The fiber's sweep runs against real Postgres and RustFS, so its commit
      // is awaited; the gateway's clock moves only while the fiber sleeps.
      const sweptByTheGateway = (reservation: UploadReservationRow) =>
        Effect.promise(() =>
          expect
            .poll(
              async () =>
                (
                  await pool.query(
                    "SELECT 1 FROM upload_reservations WHERE storage_key = $1",
                    [reservation.storage_key],
                  )
                ).rowCount,
              { timeout: 10000 },
            )
            .toBe(0),
        );

      const atStart = yield* reserve(owner, { stored: BODY });
      yield* age(DUE);
      yield* Layer.build(uploadCleanupLayer);
      yield* sweptByTheGateway(atStart);

      const later = yield* reserve(owner, { stored: BODY });
      yield* age(DUE);
      expect(yield* reserved(later)).toEqual([later.storage_key]);
      yield* TestClock.adjust(UPLOAD_CLEANUP_INTERVAL);
      yield* sweptByTheGateway(later);

      expect(yield* bodyOf(atStart.storage_key)).toBeUndefined();
      expect(yield* bodyOf(later.storage_key)).toBeUndefined();
    }).pipe(Effect.provide(services)),
  30000,
);
