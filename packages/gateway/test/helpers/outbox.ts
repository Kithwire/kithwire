import { Effect, Layer } from "effect";
import { GatewayConfig } from "../../src/config";
import {
  notifyClientLayer,
  postgresClientLayer,
} from "../../src/db/postgres-client";
import { WebhookDeliveryRepository } from "../../src/db/webhook-deliveries";
import { makeOutboxDispatch } from "../../src/fanout/message-outbox";
import { Metrics } from "../../src/observability/metrics";
import { EXPAND_BATCH } from "../../src/webhooks/delivery";
import { PushWake } from "../../src/push/wake";
import { WebhookWake } from "../../src/webhooks/wake";
import { testConfig } from "./gateway";

export async function dispatchOutbox(): Promise<void> {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const dispatch = yield* makeOutboxDispatch;
        yield* dispatch();
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          notifyClientLayer,
          Metrics.layer,
          PushWake.layer,
          WebhookWake.layer,
        ).pipe(Layer.provide(GatewayConfig.layer(testConfig()))),
      ),
    ),
  );
}

// One batch of recorded webhook events into deliveries, as a gateway's
// delivery worker does before it claims: with no gateway running, nothing is
// sent.
export async function expandWebhookEvents(): Promise<void> {
  await Effect.runPromise(
    Effect.gen(function* () {
      const deliveries = yield* WebhookDeliveryRepository;
      yield* deliveries.expand(new Date(), EXPAND_BATCH);
    }).pipe(
      Effect.provide(
        WebhookDeliveryRepository.layer.pipe(
          Layer.provide(Layer.mergeAll(postgresClientLayer, Metrics.layer)),
          Layer.provide(GatewayConfig.layer(testConfig())),
        ),
      ),
    ),
  );
}
