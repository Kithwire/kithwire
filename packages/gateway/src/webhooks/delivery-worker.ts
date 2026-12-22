import {
  Cause,
  Clock,
  Duration,
  Effect,
  FiberSet,
  Layer,
  Random,
} from "effect";
import { GatewayConfig } from "../config";
import {
  type ClaimedDelivery,
  WebhookDeliveryRepository,
} from "../db/webhook-deliveries";
import { makeBoundedWarning } from "../observability/bounded-warning";
import { logFailureCause } from "../observability/failure-cause";
import { Metrics } from "../observability/metrics";
import { EXPAND_BATCH, makeWebhookDelivery } from "./delivery";
import { makeWebhookSecretRotation } from "./secret-rotation";
import { WebhookWake } from "./wake";

// Events recorded by triggers (Card Actions, membership) and retries have no
// local wake; the poll finds them.
export const WEBHOOK_POLL_MIN_MS = 500;
export const WEBHOOK_POLL_MAX_MS = 1000;
export const MAINTENANCE_INTERVAL = Duration.seconds(30);
const MAINTENANCE_BATCH = 5000;
const RETRY_AFTER_FAILURE = Duration.seconds(1);
// At most this many expansion batches before each claim: however fast
// events are recorded, due deliveries are claimed at least once every
// EXPAND_BATCHES_PER_TURN × EXPAND_BATCH events. A turn that stops at the
// bound starts the next at once instead of waiting for the poll.
export const EXPAND_BATCHES_PER_TURN = 10;
const STRANDED_LOG_INTERVAL = Duration.minutes(10);
// Events are expanded within a poll of being recorded; one older than this
// means the workers are not keeping up, or not running.
export const EXPANSION_LAG_WARNING = Duration.minutes(1);
const LAGGING_LOG_INTERVAL = Duration.minutes(10);

const exceptInterrupt = (cause: Cause.Cause<unknown>) =>
  !Cause.hasInterrupts(cause);

// What a gateway does for webhooks beside delivering, every
// MAINTENANCE_INTERVAL:
//
// - Retention (WEBHOOK_RETENTION_DAYS). A delivery that has waited that long
//   (its endpoint disabled, deleted, or failing faster than it is retried) is
//   dead-lettered as `expired`: visible, counted and redeliverable, never
//   silently removed. A delivered or dead delivery is removed that long after
//   it was completed. So an endpoint's backlog holds at most a retention's
//   worth of events, and its history one more.
// - Signing secrets sealed under a key other than the active one are sealed
//   again (secret-rotation.ts): a gateway still on the previous configuration
//   may have sealed one since the last pass.
// - The backlog and rotation gauges, and a warning when the oldest event
//   waiting to be expanded is older than EXPANSION_LAG_WARNING. Such events
//   are kept, not pruned: each is owed to its endpoints, and expansion
//   catches up in order once the workers do.
export const makeWebhookMaintenance = Effect.gen(function* () {
  const config = yield* GatewayConfig;
  const deliveries = yield* WebhookDeliveryRepository;
  const metrics = yield* Metrics;
  const secrets = yield* makeWebhookSecretRotation;
  const warnStranded = yield* makeBoundedWarning(STRANDED_LOG_INTERVAL);
  const warnLagging = yield* makeBoundedWarning(LAGGING_LOG_INTERVAL);
  const seen = { pending: 0, unexpanded: 0, oldestSeconds: 0, unrotated: 0 };
  metrics.registerGauge({
    name: "kithwire_webhook_deliveries_pending",
    help: "Webhook deliveries waiting on enabled endpoints, deployment-wide, as last read by this gateway",
    read: () => seen.pending,
  });
  metrics.registerGauge({
    name: "kithwire_webhook_events_unexpanded",
    help: "Recorded webhook events not yet expanded into deliveries, deployment-wide, as last read by this gateway",
    read: () => seen.unexpanded,
  });
  metrics.registerGauge({
    name: "kithwire_webhook_events_oldest_age_seconds",
    help: "Seconds since the oldest webhook event not yet expanded was recorded (0 with none), deployment-wide, as last read by this gateway",
    read: () => seen.oldestSeconds,
  });
  metrics.registerGauge({
    name: "kithwire_webhook_secrets_unrotated",
    help: "Webhook endpoints whose signing secret is not sealed under the active session signing key, as last read by this gateway: above zero, a previous key is still needed",
    read: () => seen.unrotated,
  });
  const retentionMs = Duration.toMillis(
    Duration.days(config.webhookRetentionDays),
  );

  const retain = Effect.fnUntraced(function* () {
    const now = yield* Clock.currentTimeMillis;
    const before = new Date(now - retentionMs);
    let changed: number;
    do {
      changed = yield* deliveries.expire(
        before,
        new Date(now),
        MAINTENANCE_BATCH,
      );
      metrics.countWebhookDelivery("expired", changed);
    } while (changed === MAINTENANCE_BATCH);
    do {
      changed = yield* deliveries.prune(before, MAINTENANCE_BATCH);
    } while (changed === MAINTENANCE_BATCH);
  });

  const rotate = Effect.fnUntraced(function* () {
    yield* secrets.reseal();
    // Counted after the pass: a secret sealed again under a previous key
    // meanwhile still needs that key.
    const { unrotated, stranded } = yield* secrets.report();
    seen.unrotated = unrotated;
    if (stranded > 0)
      yield* warnStranded(() =>
        Effect.logWarning(
          "Webhook signing secrets cannot be opened: their signing key is not configured. Restore the key or roll those endpoints' secrets.",
        ).pipe(Effect.annotateLogs({ endpoints: stranded })),
      );
  });

  return Effect.fn("WebhookMaintenance.run")(function* () {
    yield* retain();
    yield* rotate();
    seen.pending = yield* deliveries.pending();
    const backlog = yield* deliveries.unexpanded();
    seen.unexpanded = backlog.count;
    seen.oldestSeconds = backlog.oldestSeconds;
    if (backlog.oldestSeconds > Duration.toSeconds(EXPANSION_LAG_WARNING))
      yield* warnLagging(() =>
        Effect.logWarning(
          "Webhook events are waiting to be expanded longer than expected: the delivery workers are behind or not running.",
        ).pipe(
          Effect.annotateLogs({
            events: backlog.count,
            oldestSeconds: Math.round(backlog.oldestSeconds),
          }),
        ),
      );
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

// Delivers webhooks for as long as the layer lives: recorded events become
// deliveries, and up to WEBHOOK_CONCURRENCY requests run at once, each in a
// fiber the layer owns. A stop interrupts them; their leases expire and
// another gateway, or this one restarted, sends them again.
export const webhookWorkerLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* GatewayConfig;
    const wake = yield* WebhookWake;
    const { expand, claim, deliver } = yield* makeWebhookDelivery;
    const maintain = yield* makeWebhookMaintenance;
    const inFlight = yield* FiberSet.make();
    // The endpoint of each request in flight, for the claim's per-endpoint
    // bound, by claim token: a delivery redelivered while its request is
    // open is claimed again under a new token, and both requests count.
    const sending = new Map<string, string>();

    // One claim in a fiber of its own, holding one of its endpoint's slots
    // until it is settled.
    const send = (delivery: ClaimedDelivery) => {
      sending.set(delivery.claim_token, delivery.endpoint_id);
      return FiberSet.run(
        inFlight,
        deliver(delivery).pipe(
          logged("Webhook delivery could not be recorded"),
          // A freed slot may have work waiting.
          Effect.ensuring(
            Effect.suspend(() => {
              sending.delete(delivery.claim_token);
              return wake.signal;
            }),
          ),
        ),
      );
    };

    yield* Effect.gen(function* () {
      let batches = 0;
      let full: boolean;
      do {
        full = (yield* expand()) === EXPAND_BATCH;
        batches++;
      } while (full && batches < EXPAND_BATCHES_PER_TURN);
      const free = config.webhookConcurrency - (yield* FiberSet.size(inFlight));
      const claimed = free > 0 ? yield* claim(free, [...sending.values()]) : [];
      for (const delivery of claimed) yield* send(delivery);
      if (full) return;
      const delay = yield* Random.nextIntBetween(
        WEBHOOK_POLL_MIN_MS,
        WEBHOOK_POLL_MAX_MS,
      );
      yield* wake.await.pipe(Effect.timeoutOption(delay));
    }).pipe(
      Effect.catchCauseIf(exceptInterrupt, (cause) =>
        logFailureCause("Webhook delivery claim failed", cause, "Error").pipe(
          Effect.andThen(Effect.sleep(RETRY_AFTER_FAILURE)),
        ),
      ),
      Effect.forever,
      Effect.forkScoped,
    );

    // The first pass runs at startup: after a key rotation, secrets are
    // resealed as soon as a gateway with the new key is up.
    yield* maintain().pipe(
      logged("Webhook delivery maintenance failed"),
      Effect.andThen(Effect.sleep(MAINTENANCE_INTERVAL)),
      Effect.forever,
      Effect.forkScoped,
    );
  }),
);
