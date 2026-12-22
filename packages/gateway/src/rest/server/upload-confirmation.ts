import { Cause, Effect, Exit, Option } from "effect";
import { v4 as uuidv4 } from "uuid";
import type { AttachedUpload } from "../../db/messages";
import type { CurrentReservation } from "../../db/upload-reservation-queries";
import { UploadReservationRepository } from "../../db/upload-reservations";
import { logFailureCause } from "../../observability/failure-cause";
import {
  ObjectStorage,
  type ObjectStorageError,
} from "../../s3/object-storage";
import { attachmentKey } from "../../s3/storage-keys";
import { fileExtension } from "../../validation/upload-policy";
import { ServiceUnavailable } from "../api/rest-errors";
import {
  type AttachmentRequest,
  reservationRefusal,
  type UploadRefusal,
  UploadRefused,
  type UploadSender,
} from "./upload-refusals";

// A new key for the upload's bytes in its Channel's folder, with the
// upload's extension: the type an attachment is served as follows it.
const copyKeyFor = (reserved: CurrentReservation) =>
  attachmentKey(
    reserved.application_id,
    reserved.channel_id,
    uuidv4(),
    fileExtension(reserved.storage_key),
  );

const asked = <A>(self: Effect.Effect<A, ObjectStorageError>) =>
  self.pipe(
    Effect.tapError((error) =>
      logFailureCause(
        "Cannot confirm an upload with object storage",
        Cause.fail(error),
      ),
    ),
    Effect.mapError(
      () => new ServiceUnavailable({ error: "Object storage unavailable" }),
    ),
  );

// What a reservation says now.
const makeRefusals = Effect.gen(function* () {
  const reservations = yield* UploadReservationRepository;

  const refusalOf = (sender: UploadSender, file: AttachmentRequest) =>
    Effect.map(reservations.find(file.storage_key), (reservation) =>
      reservationRefusal(reservation, sender, file),
    );

  return {
    refusalOf,
    // Storage disagreed with a reservation that looked attachable. A message
    // that consumed it meanwhile also deleted its object: say that instead.
    refuse: Effect.fnUntraced(function* (
      sender: UploadSender,
      file: AttachmentRequest,
      seen: UploadRefusal,
    ) {
      return yield* new UploadRefused({
        reason: (yield* refusalOf(sender, file)) ?? seen,
      });
    }),
  };
});

// Deletes objects no message needs. Best effort: cleanup deletes what it
// leaves (s3/upload-cleanup.ts). Never an object an attachment names: a
// transaction whose outcome the gateway did not learn may have committed.
const makeDiscard = Effect.gen(function* () {
  const reservations = yield* UploadReservationRepository;
  const storage = yield* ObjectStorage;

  return Effect.fn("UploadConfirmation.discard")(
    function* (objectKeys: ReadonlyArray<string>) {
      if (objectKeys.length === 0) return;
      const refused = yield* storage.remove(
        yield* reservations.unattached(objectKeys),
      );
      if (refused.length > 0)
        yield* Effect.logWarning(
          "Object storage refused to delete upload objects; cleanup deletes them later",
        ).pipe(Effect.annotateLogs({ refusedObjects: refused.length }));
    },
    Effect.catchCause((cause) =>
      logFailureCause(
        "Cannot delete upload objects; cleanup deletes them later",
        cause,
      ),
    ),
  );
});

// One upload confirmed and copied for a message. `copied` collects every key
// a copy may exist at, from before the copy is made.
const makeConfirmOne = Effect.gen(function* () {
  const reservations = yield* UploadReservationRepository;
  const storage = yield* ObjectStorage;
  const { refuse } = yield* makeRefusals;

  return Effect.fn("UploadConfirmation.confirm")(function* (
    sender: UploadSender,
    file: AttachmentRequest,
    copied: Array<string>,
  ) {
    const reservation = yield* reservations.find(file.storage_key);
    const refusal = reservationRefusal(reservation, sender, file);
    if (refusal !== undefined)
      return yield* new UploadRefused({ reason: refusal });
    const reserved = Option.getOrThrow(reservation);
    const uploaded = yield* asked(storage.head(reserved.storage_key));
    if (Option.isNone(uploaded))
      return yield* refuse(sender, file, "not_stored");
    if (uploaded.value.size !== reserved.file_size)
      return yield* refuse(sender, file, "size_stored");

    const copyKey = copyKeyFor(reserved);
    // Recorded before the copy exists, so cleanup finds every copy.
    const recorded = yield* reservations.recordCopy({
      ...sender,
      storageKey: reserved.storage_key,
      copyKey,
    });
    if (!recorded) return yield* refuse(sender, file, "attached");
    copied.push(copyKey);
    const made = yield* asked(
      storage.copy({
        from: reserved.storage_key,
        etag: uploaded.value.etag,
        to: copyKey,
        contentType: reserved.mime_type,
      }),
    );
    if (!made) return yield* refuse(sender, file, "changed");
    const copy = yield* asked(storage.head(copyKey));
    if (Option.isNone(copy) || copy.value.size !== reserved.file_size)
      return yield* refuse(sender, file, "size_stored");
    return {
      storageKey: reserved.storage_key,
      copyKey,
      fileName: file.file_name,
    } satisfies AttachedUpload;
  });
});

// Makes the uploads a file message names its attachments, in three steps the
// message's transaction sits between.
//
// `confirm`, before it: each upload is an unconsumed, unexpired reservation
// its sender made for this Channel, storage holds its object at the reserved
// size, and the gateway copies that object to a key of its own. The URL the
// upload was PUT to stays valid for its hour, so the attachment names the
// copy, which no client can write. The copy is conditional on the ETag just
// read: bytes PUT after the size was checked are not what is copied. Every
// attempt copies to a new key, so a message racing a stored one never writes
// over the bytes that one serves. When it fails, nothing it copied stays.
//
// The transaction then consumes the reservations
// (MessageRepository.insertWithAttachments), which decides between two
// messages racing for one upload. `refusal` says why it would not.
//
// `settle`, after it: a stored message no longer needs its uploads' own
// objects, and a message that was not stored never needed its copies.
export const makeUploadConfirmation = Effect.gen(function* () {
  const { refusalOf } = yield* makeRefusals;
  const discard = yield* makeDiscard;
  const confirmOne = yield* makeConfirmOne;

  return {
    confirm: (sender: UploadSender, files: ReadonlyArray<AttachmentRequest>) =>
      Effect.suspend(() => {
        const copied: Array<string> = [];
        return Effect.forEach(files, (file) =>
          confirmOne(sender, file, copied),
        ).pipe(
          Effect.onExit((exit) =>
            Exit.isSuccess(exit) ? Effect.void : discard(copied),
          ),
        );
      }),
    settle: (uploads: ReadonlyArray<AttachedUpload>, stored: boolean) =>
      discard(
        uploads.map((upload) => (stored ? upload.storageKey : upload.copyKey)),
      ),
    // A message that committed first, in every case seen.
    refusal: Effect.fn("UploadConfirmation.refusal")(function* (
      sender: UploadSender,
      files: ReadonlyArray<AttachmentRequest>,
    ) {
      for (const file of files) {
        const reason = yield* refusalOf(sender, file);
        if (reason !== undefined) return new UploadRefused({ reason });
      }
      return new UploadRefused({ reason: "attached" });
    }),
  };
});
