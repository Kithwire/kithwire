import { Cause, Duration, Effect, Layer } from "effect";
import {
  type CleanupBatch,
  UploadReservationRepository,
} from "../db/upload-reservations";
import { logFailureCause } from "../observability/failure-cause";
import { Metrics } from "../observability/metrics";
import { ObjectStorage } from "./object-storage";

export const UPLOAD_CLEANUP_INTERVAL = Duration.minutes(1);
// Reservations one transaction deletes. With at most MAX_UPLOAD_COPIES
// copies and one upload each, their objects fit one storage request.
export const UPLOAD_CLEANUP_BATCH = 100;
// How long after its reservation expired an upload's objects are deleted.
// Storage checks a presigned URL when the PUT starts, so an upload admitted
// in the URL's last second is still arriving after it: deleting at expiry
// would run before that object exists and leave it without a reservation.
export const UPLOAD_CLEANUP_GRACE = Duration.hours(1);

// Deletes what expired reservations leave in storage, then their rows, a
// batch at a time until none is due: the upload object (written again after
// its message was stored, or never attached) and every copy no attachment
// names. Consumed reservations are swept too; the objects their messages
// serve are the copies their attachments name, which are never deleted.
//
// Every gateway runs it: a batch is locked by the gateway deleting it and
// skipped by the others (UploadReservationRepository.removeExpired). An
// object storage refuses to delete postpones its own reservation, with a
// growing delay, and no other. A sweep that cannot reach storage or the
// database keeps everything for the next one.
export const makeUploadCleanup = Effect.gen(function* () {
  const reservations = yield* UploadReservationRepository;
  const storage = yield* ObjectStorage;
  const metrics = yield* Metrics;

  const reportRefusals = (batch: CleanupBatch) =>
    batch.refusedObjects === 0
      ? Effect.void
      : Effect.logWarning(
          "Object storage refused to delete expired uploads; their reservations are retried later",
        ).pipe(
          Effect.annotateLogs({
            refusedObjects: batch.refusedObjects,
            attempts: batch.attempts,
          }),
        );

  const removeBatch = Effect.gen(function* () {
    const batch = yield* reservations.removeExpired(
      Duration.toSeconds(UPLOAD_CLEANUP_GRACE),
      UPLOAD_CLEANUP_BATCH,
      storage.remove,
    );
    metrics.uploadReservationsExpired.inc(batch.abandoned);
    metrics.uploadCleanupRefusedObjects.inc(batch.refusedObjects);
    yield* reportRefusals(batch);
    return batch.claimed;
  });

  return Effect.fn("UploadCleanup.sweep")(
    function* () {
      let claimed = UPLOAD_CLEANUP_BATCH;
      while (claimed === UPLOAD_CLEANUP_BATCH) claimed = yield* removeBatch;
    },
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterrupts(cause),
      (cause) => {
        metrics.uploadCleanupFailures.inc();
        return logFailureCause(
          "Upload cleanup failed; expired reservations are kept and retried",
          cause,
        );
      },
    ),
  );
});

export const uploadCleanupLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeUploadCleanup;
    yield* sweep().pipe(
      Effect.andThen(Effect.sleep(UPLOAD_CLEANUP_INTERVAL)),
      Effect.forever,
      Effect.forkScoped,
    );
  }),
);
