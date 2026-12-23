import {
  Cause,
  Clock,
  Duration,
  Effect,
  FiberSet,
  Layer,
  Random,
} from "effect";
import { PushDeliveryRepository } from "../db/push-deliveries";
import { makeBoundedWarning } from "../observability/bounded-warning";
import { logFailureCause } from "../observability/failure-cause";
import { Metrics } from "../observability/metrics";
import { makePushCredentialRotation } from "./credentials";
import { makePushDelivery, PUSH_EXPAND_BATCH, PUSH_MAX_AGE } from "./delivery";
import { PushWake } from "./wake";

// Requests to Firebase in flight at once on this gateway.
export const PUSH_CONCURRENCY = 32;
// Retries have no local wake; the poll finds them.
const POLL_MIN_MS = 500;
const POLL_MAX_MS = 1000;
const MAINTENANCE_INTERVAL = Duration.seconds(30);
const MAINTENANCE_BATCH = 5000;
const RETRY_AFTER_FAILURE = Duration.seconds(1);
// At most this many expansion batches before each claim, so that a burst of
// Messages does not hold back pushes that are due.
const EXPAND_BATCHES_PER_TURN = 10;
const STRANDED_LOG_INTERVAL = Duration.minutes(10);

const exceptInterrupt = (cause: Cause.Cause<unknown>) =>
  !Cause.hasInterrupts(cause);

// Beside sending, every MAINTENANCE_INTERVAL: pushes past PUSH_MAX_AGE leave,
// credentials sealed under a previous signing key are sealed again under the
// active one, and the gauges are read.
export const makePushMaintenance = Effect.gen(function* () {
  const deliveries = yield* PushDeliveryRepository;
  const credentials = yield* makePushCredentialRotation;
  const metrics = yield* Metrics;
  const warnStranded = yield* makeBoundedWarning(STRANDED_LOG_INTERVAL);
  const seen = { pending: 0, unrotated: 0 };
  metrics.registerGauge({
    name: "kithwire_push_deliveries_pending",
    help: "Pushes waiting to be sent, deployment-wide, as last read by this gateway",
    read: () => seen.pending,
  });
  metrics.registerGauge({
    name: "kithwire_push_credentials_unrotated",
    help: "Applications whose Firebase credentials are not sealed under the active session signing key, as last read by this gateway: above zero, a previous key is still needed",
    read: () => seen.unrotated,
  });
  return Effect.fn("PushMaintenance.run")(function* () {
    const now = yield* Clock.currentTimeMillis;
    const before = new Date(now - Duration.toMillis(PUSH_MAX_AGE));
    let expired: number;
    do {
      expired = yield* deliveries.expire(before, MAINTENANCE_BATCH);
      metrics.countPush("expired", expired);
    } while (expired === MAINTENANCE_BATCH);
    yield* credentials.reseal();
    const { unrotated, stranded } = yield* credentials.report();
    seen.unrotated = unrotated;
    if (stranded > 0)
      yield* warnStranded(() =>
        Effect.logWarning(
          "Firebase credentials cannot be opened: their signing key is not configured. Restore the key or save those Applications' credentials again.",
        ).pipe(Effect.annotateLogs({ applications: stranded })),
      );
    seen.pending = yield* deliveries.pending();
  });
});

// A failure is logged and the loop goes on; a stop is not a failure.
const logged =
  (message: string) =>
  <A, E>(work: Effect.Effect<A, E>) =>
    work.pipe(
      Effect.asVoid,
      Effect.catchCauseIf(exceptInterrupt, (cause) =>
        logFailureCause(message, cause, "Error"),
      ),
    );

// Sends pushes for as long as the layer lives, up to PUSH_CONCURRENCY at
// once, each in a fiber the layer owns. A stop interrupts them; their leases
// expire and the pushes are sent again.
export const pushWorkerLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const wake = yield* PushWake;
    const { expand, claim, deliver } = yield* makePushDelivery;
    const maintain = yield* makePushMaintenance;
    const inFlight = yield* FiberSet.make();

    yield* Effect.gen(function* () {
      let batches = 0;
      let full: boolean;
      do {
        full = (yield* expand()) === PUSH_EXPAND_BATCH;
        batches++;
      } while (full && batches < EXPAND_BATCHES_PER_TURN);
      const free = PUSH_CONCURRENCY - (yield* FiberSet.size(inFlight));
      const claimed = free > 0 ? yield* claim(free) : [];
      for (const push of claimed)
        yield* FiberSet.run(
          inFlight,
          deliver(push).pipe(
            logged("Push could not be recorded"),
            // A freed slot may have work waiting.
            Effect.ensuring(wake.signal),
          ),
        );
      if (full) return;
      const delay = yield* Random.nextIntBetween(POLL_MIN_MS, POLL_MAX_MS);
      yield* wake.await.pipe(Effect.timeoutOption(delay));
    }).pipe(
      Effect.catchCauseIf(exceptInterrupt, (cause) =>
        logFailureCause("Push claim failed", cause, "Error").pipe(
          Effect.andThen(Effect.sleep(RETRY_AFTER_FAILURE)),
        ),
      ),
      Effect.forever,
      Effect.forkScoped,
    );

    yield* maintain().pipe(
      logged("Push maintenance failed"),
      Effect.andThen(Effect.sleep(MAINTENANCE_INTERVAL)),
      Effect.forever,
      Effect.forkScoped,
    );
  }),
);
