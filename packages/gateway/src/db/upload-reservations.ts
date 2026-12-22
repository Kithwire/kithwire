import { PgClient } from "@effect/sql-pg";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { Metrics } from "../observability/metrics";
import type { ObjectStorageError } from "../s3/object-storage";
import { repositoryCall } from "./repository-call";
import {
  type CurrentReservation,
  type NewReservation,
  reservationQueries,
  type UploadCopy,
  type UploadReservationRow,
} from "./upload-reservation-queries";

// The most a user may hold in reservations that are neither consumed nor
// expired (config.ts UPLOAD_PENDING_*).
export interface UploadBudget {
  readonly maxUploads: number;
  readonly maxBytes: number;
}

// Which of the user's budgets a new reservation would exceed.
export class UploadBudgetExceeded extends Schema.TaggedError<UploadBudgetExceeded>()(
  "UploadBudgetExceeded",
  { limit: Schema.Literals(["uploads", "bytes"]) },
) {}

// What one cleanup batch did.
export interface CleanupBatch {
  // Reservations claimed: a full batch means more may be due.
  readonly claimed: number;
  // Reservations removed that no message had consumed.
  readonly abandoned: number;
  // Objects storage refused to delete; their reservations are kept and
  // tried again later.
  readonly refusedObjects: number;
  // The most often any reservation of the batch has now been refused.
  readonly attempts: number;
}

// The items `test` holds for, and the rest.
const partition = <A>(
  items: ReadonlyArray<A>,
  test: (item: A) => boolean,
): readonly [ReadonlyArray<A>, ReadonlyArray<A>] => [
  items.filter(test),
  items.filter((item) => !test(item)),
];

const NOTHING_DUE: CleanupBatch = {
  claimed: 0,
  abandoned: 0,
  refusedObjects: 0,
  attempts: 0,
};

type RemoveObjects = (
  objectKeys: ReadonlyArray<string>,
) => Effect.Effect<ReadonlyArray<string>, ObjectStorageError>;

// Counts the user's pending reservations and adds this one, inside the
// transaction that holds the user's row.
const reserveWithin = Effect.fnUntraced(function* (
  queries: ReturnType<typeof reservationQueries>,
  reservation: NewReservation,
  budget: UploadBudget,
) {
  const owner = {
    applicationId: reservation.applicationId,
    userId: reservation.userId,
  };
  yield* queries.lockOwner(owner);
  const pending = yield* queries.pending(owner);
  if (pending.uploads >= budget.maxUploads)
    return yield* new UploadBudgetExceeded({ limit: "uploads" });
  if (pending.bytes + reservation.fileSize > budget.maxBytes)
    return yield* new UploadBudgetExceeded({ limit: "bytes" });
  return yield* queries.insert(reservation);
});

// One cleanup batch, inside the transaction that keeps its rows locked.
const removeBatch = Effect.fnUntraced(function* (
  queries: ReturnType<typeof reservationQueries>,
  due: { readonly graceSeconds: number; readonly limit: number },
  removeObjects: RemoveObjects,
) {
  const claimed = yield* queries.claimDue(due);
  if (claimed.length === 0) return NOTHING_DUE;
  const refused = new Set(
    yield* removeObjects(claimed.flatMap((row) => row.object_keys)),
  );
  const [kept, removed] = partition(claimed, (row) =>
    row.object_keys.some((key) => refused.has(key)),
  );
  yield* queries.remove(removed.map((row) => row.storage_key));
  const postponed =
    kept.length === 0
      ? []
      : yield* queries.postpone(kept.map((row) => row.storage_key));
  return {
    claimed: claimed.length,
    abandoned: removed.filter((row) => row.abandoned).length,
    refusedObjects: refused.size,
    attempts: Math.max(0, ...postponed.map((row) => row.cleanup_attempts)),
  } satisfies CleanupBatch;
});

export class UploadReservationRepository extends Context.Service<
  UploadReservationRepository,
  {
    // Records the reservation while its user stays within `budget`.
    reserve(
      reservation: NewReservation,
      budget: UploadBudget,
    ): Effect.Effect<UploadReservationRow, UploadBudgetExceeded>;
    find(storageKey: string): Effect.Effect<Option.Option<CurrentReservation>>;
    // Records a key the upload is about to be copied to, before the copy is
    // made. False when the reservation may not be attached by this user to
    // this Channel now, or has been copied MAX_UPLOAD_COPIES times.
    recordCopy(copy: UploadCopy): Effect.Effect<boolean>;
    // The keys among `objectKeys` that no attachment names.
    unattached(
      objectKeys: ReadonlyArray<string>,
    ): Effect.Effect<ReadonlyArray<string>>;
    // Claims up to `limit` reservations that expired `graceSeconds` ago or
    // earlier, has `removeObjects` delete their upload and every copy no
    // attachment names, and deletes the rows whose objects are all gone. A
    // reservation with an object storage refused to delete is kept and not
    // claimed again until its retry time. The rows stay locked meanwhile, and
    // all are kept when storage cannot be asked.
    removeExpired(
      graceSeconds: number,
      limit: number,
      removeObjects: RemoveObjects,
    ): Effect.Effect<CleanupBatch, ObjectStorageError>;
  }
>()("@kithwire/gateway/db/UploadReservationRepository") {
  static readonly layer = Layer.effect(
    UploadReservationRepository,
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const call = repositoryCall(yield* Metrics);
      const queries = reservationQueries(sql);

      const reserve = Effect.fn("UploadReservationRepository.reserve")(
        (reservation: NewReservation, budget: UploadBudget) =>
          sql.withTransaction(reserveWithin(queries, reservation, budget)),
        call,
      );

      const find = Effect.fn("UploadReservationRepository.find")(
        queries.find,
        call,
      );

      const recordCopy = Effect.fn("UploadReservationRepository.recordCopy")(
        (copy: UploadCopy) =>
          Effect.map(queries.recordCopy(copy), Option.isSome),
        call,
      );

      const unattached = Effect.fn("UploadReservationRepository.unattached")(
        (objectKeys: ReadonlyArray<string>) =>
          Effect.map(queries.unattached(objectKeys), (rows) =>
            rows.map((row) => row.object_key),
          ),
        call,
      );

      const removeExpired = Effect.fn(
        "UploadReservationRepository.removeExpired",
      )(
        (graceSeconds: number, limit: number, removeObjects: RemoveObjects) =>
          sql.withTransaction(
            removeBatch(queries, { graceSeconds, limit }, removeObjects),
          ),
        call,
      );

      return UploadReservationRepository.of({
        reserve,
        find,
        recordCopy,
        unattached,
        removeExpired,
      });
    }),
  );
}
