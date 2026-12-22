import { beforeEach, expect, it } from "@effect/vitest";
import { PgClient } from "@effect/sql-pg";
import { Effect } from "effect";
import { MessageRepository } from "../src/db/messages";
import { MAX_UPLOAD_COPIES } from "../src/db/upload-reservation-queries";
import { servicesLayer } from "../src/gateway-layer";
import { makeUploadConfirmation } from "../src/rest/server/upload-confirmation";
import { ObjectStorage, ObjectStorageError } from "../src/s3/object-storage";
import { resetDatabase } from "./helpers/database";
import { testConfig } from "./helpers/gateway";
import {
  BODY,
  bodyOf,
  fileOf,
  messageOf,
  putUpload,
  reserve,
  rowsOf,
  seedOwner,
  senderOf,
} from "./helpers/upload-reservations";

// The steps a file message takes with its uploads, driven one at a time so
// that what happens between them can be chosen: real Postgres and RustFS, with
// storage wrapped only where a test needs a write or a failure at one exact
// moment. The gateway's clock here is TestClock's, which starts in 1970.

beforeEach(resetDatabase);

const services = servicesLayer(testConfig());
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

// The confirmation over a storage that differs from the real one in `change`.
const confirmationWith = (
  change: (
    storage: typeof ObjectStorage.Service,
  ) => Partial<typeof ObjectStorage.Service>,
) =>
  Effect.gen(function* () {
    const storage = yield* ObjectStorage;
    return yield* makeUploadConfirmation.pipe(
      Effect.provideService(
        ObjectStorage,
        ObjectStorage.of({ ...storage, ...change(storage) }),
      ),
    );
  });

const copyFails = () => ({
  copy: () =>
    Effect.fail(
      new ObjectStorageError({
        operation: "copy" as const,
        cause: new Error("storage is down"),
      }),
    ),
});

it.effect(
  "a reservation expires by the database's clock, whatever the gateway's clock says",
  () =>
    Effect.gen(function* () {
      const owner = yield* seedOwner;
      const sql = yield* PgClient.PgClient;
      const messages = yield* MessageRepository;
      const uploads = yield* makeUploadConfirmation;
      const upload = yield* reserve(owner, { stored: BODY });

      // An hour from now, not an hour from the gateway's 1970.
      expect(
        Math.abs(upload.expires_at.getTime() - (Date.now() + HOUR_MS)),
      ).toBeLessThan(MINUTE_MS);
      const confirmed = yield* uploads.confirm(senderOf(owner), [
        fileOf(upload),
      ]);

      yield* sql`UPDATE upload_reservations SET expires_at = now() - INTERVAL '1 minute' WHERE storage_key = ${upload.storage_key}`;

      // Neither a new attempt nor the statement that consumes the
      // reservation for an attempt already copied accepts it.
      expect(
        yield* Effect.flip(uploads.confirm(senderOf(owner), [fileOf(upload)])),
      ).toMatchObject({ _tag: "UploadRefused", reason: "expired" });
      expect(
        yield* Effect.flip(
          messages.insertWithAttachments(
            messageOf(owner),
            confirmed,
            senderOf(owner),
          ),
        ),
      ).toMatchObject({ _tag: "UploadNotAttachable" });
    }).pipe(Effect.provide(services)),
  30000,
);

it.effect(
  "bytes written between the size check and the copy are not copied, and the next attempt attaches what the upload then holds",
  () =>
    Effect.gen(function* () {
      const owner = yield* seedOwner;
      const upload = yield* reserve(owner, { stored: BODY });
      // The upload's URL is used again right after the gateway read the
      // object's size and ETag.
      const racing = yield* confirmationWith((storage) => ({
        head: (key) =>
          storage
            .head(key)
            .pipe(
              Effect.tap(() =>
                key === upload.storage_key
                  ? putUpload(upload, "AGAIN").pipe(
                      Effect.provideService(ObjectStorage, storage),
                    )
                  : Effect.void,
              ),
            ),
      }));

      expect(
        yield* Effect.flip(racing.confirm(senderOf(owner), [fileOf(upload)])),
      ).toMatchObject({ _tag: "UploadRefused", reason: "changed" });

      // The refused attempt's key holds nothing.
      const [refusedCopy] = (yield* rowsOf(upload))[0]?.copies ?? [];
      expect(yield* bodyOf(String(refusedCopy))).toBeUndefined();

      const [confirmed] = yield* (yield* makeUploadConfirmation).confirm(
        senderOf(owner),
        [fileOf(upload)],
      );
      expect(yield* bodyOf(String(confirmed?.copyKey))).toBe("AGAIN");
    }).pipe(Effect.provide(services)),
  30000,
);

it.effect(
  "a file message retried after storage failed its copy is stored",
  () =>
    Effect.gen(function* () {
      const owner = yield* seedOwner;
      const messages = yield* MessageRepository;
      const upload = yield* reserve(owner, { stored: BODY });
      const message = messageOf(owner);
      const failing = yield* confirmationWith(copyFails);

      expect(
        yield* Effect.flip(failing.confirm(senderOf(owner), [fileOf(upload)])),
      ).toMatchObject({ error: "Object storage unavailable" });

      const uploads = yield* makeUploadConfirmation;
      const confirmed = yield* uploads.confirm(senderOf(owner), [
        fileOf(upload),
      ]);
      const stored = yield* messages.insertWithAttachments(
        message,
        confirmed,
        senderOf(owner),
      );
      expect(stored.attachments).toMatchObject([
        { storage_key: confirmed[0]?.copyKey, file_size: BODY.length },
      ]);
      expect(yield* bodyOf(String(confirmed[0]?.copyKey))).toBe(BODY);
    }).pipe(Effect.provide(services)),
  30000,
);

it.effect(
  "an upload is copied for at most five attempts, then refused for good",
  () =>
    Effect.gen(function* () {
      const owner = yield* seedOwner;
      const upload = yield* reserve(owner, { stored: BODY });
      const failing = yield* confirmationWith(copyFails);

      for (let attempt = 0; attempt < MAX_UPLOAD_COPIES; attempt++)
        expect(
          yield* Effect.flip(
            failing.confirm(senderOf(owner), [fileOf(upload)]),
          ),
        ).toMatchObject({ error: "Object storage unavailable" });

      expect(
        yield* Effect.flip(
          (yield* makeUploadConfirmation).confirm(senderOf(owner), [
            fileOf(upload),
          ]),
        ),
      ).toMatchObject({ _tag: "UploadRefused", reason: "exhausted" });
      expect((yield* rowsOf(upload))[0]?.copies).toHaveLength(
        MAX_UPLOAD_COPIES,
      );
    }).pipe(Effect.provide(services)),
  30000,
);

it.effect(
  "of two messages that copied one upload, the stored one keeps its bytes and the other leaves none",
  () =>
    Effect.gen(function* () {
      const owner = yield* seedOwner;
      const messages = yield* MessageRepository;
      const uploads = yield* makeUploadConfirmation;
      const upload = yield* reserve(owner, { stored: BODY });
      const sender = senderOf(owner);
      const first = yield* uploads.confirm(sender, [fileOf(upload)]);
      const second = yield* uploads.confirm(sender, [fileOf(upload)]);

      yield* messages.insertWithAttachments(messageOf(owner), first, sender);
      yield* uploads.settle(first, true);
      expect(
        yield* Effect.flip(
          messages.insertWithAttachments(messageOf(owner), second, sender),
        ),
      ).toMatchObject({ _tag: "UploadNotAttachable" });
      yield* uploads.settle(second, false);

      expect(yield* bodyOf(String(first[0]?.copyKey))).toBe(BODY);
      expect(yield* bodyOf(String(second[0]?.copyKey))).toBeUndefined();
      // The upload's own object went with the stored message.
      expect(yield* bodyOf(upload.storage_key)).toBeUndefined();
      expect(yield* uploads.refusal(sender, [fileOf(upload)])).toMatchObject({
        reason: "attached",
      });
      // Told what the reservation says, not what storage no longer holds.
      expect(
        yield* Effect.flip(uploads.confirm(sender, [fileOf(upload)])),
      ).toMatchObject({ _tag: "UploadRefused", reason: "attached" });
    }).pipe(Effect.provide(services)),
  30000,
);

it.effect(
  "a message whose outcome the gateway did not learn keeps the bytes its attachment names",
  () =>
    Effect.gen(function* () {
      const owner = yield* seedOwner;
      const messages = yield* MessageRepository;
      const uploads = yield* makeUploadConfirmation;
      const upload = yield* reserve(owner, { stored: BODY });
      const confirmed = yield* uploads.confirm(senderOf(owner), [
        fileOf(upload),
      ]);
      yield* messages.insertWithAttachments(
        messageOf(owner),
        confirmed,
        senderOf(owner),
      );

      // The commit went through, but the handler saw a failure.
      yield* uploads.settle(confirmed, false);

      expect(yield* bodyOf(String(confirmed[0]?.copyKey))).toBe(BODY);
    }).pipe(Effect.provide(services)),
  30000,
);
