import type { ServerFrame } from "@kithwire/chat-core";
import { Clock, Deferred, Duration, Effect, Option, Queue } from "effect";
import type { Connection } from "./connection";
import type { ConnectionRegistry } from "./connection-registry";
import {
  type DeliveryState,
  neverCurrent,
  type RecipientScopes,
  RecoveryBook,
  type RecoveryLimits,
  type StateWork,
} from "./recovery-book";
import { stateFamily, stateNeedsRecovery } from "./state-families";

// Writes a state frame to the recipients that still need it; returns those
// it could not deliver.
export type StateRetry = (
  recipients: ReadonlyArray<Connection>,
  frame: ServerFrame,
  channels: ReadonlyArray<string>,
  scopes: RecipientScopes | undefined,
  state: DeliveryState,
) => Effect.Effect<ReadonlyArray<Connection>>;

const DEFAULT_LIMITS: RecoveryLimits = { keys: 256, recipients: 65536 };
const RETRIES_PER_PASS = 32;
const RETRY_TIMEOUT = Duration.seconds(10);
// How often the worker looks again while recipients wait for a retry.
const POLL_INTERVAL = Duration.millis(100);

// Completes whenever retry capacity may have been freed.
const makeCapacitySignal = Effect.gen(function* () {
  let next = yield* Deferred.make<void>();
  return {
    changed: Effect.gen(function* () {
      const previous = next;
      next = yield* Deferred.make<void>();
      yield* Deferred.succeed(previous, undefined);
    }),
    awaitChange: Effect.suspend(() => Deferred.await(next)),
  };
});

// Applications of the recipients and the family: a frame's retained work.
const familyKey = (
  family: ReadonlyArray<string>,
  recipients: ReadonlyArray<Connection>,
) =>
  JSON.stringify([
    [...new Set(recipients.map((c) => c.principal.applicationId))].sort(),
    ...family,
  ]);

interface Recovery {
  readonly book: RecoveryBook;
  readonly capacity: Effect.Success<typeof makeCapacitySignal>;
  readonly wake: Queue.Queue<void>;
}

const discard = ({ book, capacity }: Recovery, item: StateWork) =>
  book.discard(item) ? capacity.changed : Effect.void;

const prune = ({ book, capacity }: Recovery) =>
  Effect.suspend(() => {
    book.prune();
    return capacity.changed;
  });

// Retains a new state frame; its writer reports through the returned token.
const makeBegin = (recovery: Recovery) => {
  const { book, capacity } = recovery;
  // Waits for a family slot; a transient frame without one is dropped.
  const reserve = Effect.fnUntraced(function* (
    key: string,
    frame: ServerFrame,
  ) {
    if (!stateNeedsRecovery(frame) && !book.hasRoomFor(key)) return false;
    while (!book.isClosed && !book.hasRoomFor(key))
      yield* capacity.awaitChange.pipe(Effect.interruptible);
    if (book.isClosed) return yield* Effect.interrupt;
    return true;
  });
  return Effect.fnUntraced(function* (
    frame: ServerFrame,
    channels: ReadonlyArray<string>,
    recipients: ReadonlyArray<Connection>,
    scopes?: RecipientScopes,
  ) {
    const family = stateFamily(frame);
    if (book.isClosed) return yield* Effect.interrupt;
    if (!family) return undefined;
    const key = familyKey(family, recipients);
    yield* prune(recovery);
    if (!(yield* reserve(key, frame))) return neverCurrent(frame);
    if (recipients.length === 0) return undefined;
    const { item, replaced } = book.supersede(
      key,
      frame,
      channels,
      recipients,
      scopes,
    );
    if (replaced) yield* capacity.changed;
    return book.token(item);
  });
};

// The first broadcast ended: queues the recipients it missed for retry, as
// retry capacity allows.
const makeFinishInitial = (recovery: Recovery) => {
  const { book, capacity, wake } = recovery;
  const admit = Effect.fnUntraced(function* (
    item: StateWork,
    state: DeliveryState,
    candidates: ReadonlyArray<Connection>,
  ) {
    for (let offset = 0; offset < candidates.length && state.current(); ) {
      const room = book.recipientRoom();
      if (room <= 0) {
        yield* capacity.awaitChange;
        continue;
      }
      book.admit(
        item,
        candidates.slice(offset, offset + room),
        yield* Clock.currentTimeMillis,
      );
      offset += room;
      yield* Queue.offer(wake, undefined);
    }
  });
  return Effect.fnUntraced(function* (
    state: DeliveryState | undefined,
    remaining: ReadonlyArray<Connection>,
  ) {
    const item = book.ownerOf(state);
    if (!state || !item) return;
    if (!stateNeedsRecovery(item.frame)) return yield* discard(recovery, item);
    const candidates = book.startAdmitting(item, remaining);
    if (candidates.length > 0)
      yield* Effect.logWarning(
        "Socket state delivery deferred after authorization changes",
      ).pipe(
        Effect.annotateLogs({
          recipients: candidates.length,
          frameType: item.frame.type,
        }),
      );
    yield* admit(item, state, candidates);
    if (state.current() && book.finishAdmitting(item)) yield* capacity.changed;
  });
};

// Retries due work until the scope closes.
const makeRetryWorker = (recovery: Recovery, retry: StateRetry) => {
  const { book, capacity, wake } = recovery;
  const retryOne = Effect.fnUntraced(function* (item: StateWork) {
    const started = book.startRetry(item);
    if (!started) return;
    const { state, batch } = started;
    const delivered = yield* retry(
      batch,
      item.frame,
      item.channels,
      item.scopes,
      state,
    ).pipe(Effect.timeoutOption(RETRY_TIMEOUT));
    if (Option.isNone(delivered))
      yield* Effect.logWarning("Socket state retry timed out");
    const remaining = Option.getOrElse(delivered, () =>
      batch.filter((c) => !state.wasAttempted(c)),
    );
    const now = yield* Clock.currentTimeMillis;
    if (book.settle(item, state, batch, remaining, now))
      yield* capacity.changed;
  });
  return Effect.gen(function* () {
    while (true) {
      yield* prune(recovery);
      const now = yield* Clock.currentTimeMillis;
      for (const item of book.due(now, RETRIES_PER_PASS)) yield* retryOne(item);
      yield* prune(recovery);
      if (book.hasPending()) yield* Effect.sleep(POLL_INTERVAL);
      else yield* Queue.take(wake);
    }
  });
};

// One scoped worker, rather than one fiber per failed broadcast. Capacity
// backpressures callers; no retained state is evicted to make room. Only
// unsent, still registered recipients are retained, with fresh authority for
// every retry; a newer frame of a family replaces the older one.
export const makeStateDeliveryRecovery = (
  registry: ConnectionRegistry,
  retry: StateRetry,
  limits: RecoveryLimits = DEFAULT_LIMITS,
) =>
  Effect.gen(function* () {
    const recovery: Recovery = {
      book: new RecoveryBook(
        limits,
        (connection, channels) =>
          registry.contains(connection) &&
          channels.some((id) => registry.isParticipant(connection, id)),
      ),
      capacity: yield* makeCapacitySignal,
      wake: yield* Queue.dropping<void>(1),
    };
    const { book, capacity, wake } = recovery;
    yield* Effect.addFinalizer(() =>
      Effect.suspend(() => {
        book.close();
        return capacity.changed.pipe(Effect.andThen(Queue.shutdown(wake)));
      }),
    );
    yield* Effect.forkScoped(makeRetryWorker(recovery, retry));

    return {
      begin: makeBegin(recovery),
      finishInitial: makeFinishInitial(recovery),
      cancel: (state: DeliveryState | undefined) =>
        Effect.suspend(() => {
          const item = book.ownerOf(state);
          return item ? discard(recovery, item) : Effect.void;
        }),
      prune: prune(recovery),
      stats: Effect.sync(() => book.stats()),
    };
  });

export type StateDeliveryRecovery = Effect.Success<
  ReturnType<typeof makeStateDeliveryRecovery>
>;
