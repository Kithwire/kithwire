import { randomUUID } from "node:crypto";
import { PgClient } from "@effect/sql-pg";
import { Clock, Effect, Layer, Option, Redacted } from "effect";
import type { SigningKeyObjects } from "../../src/auth/keys";
import { GatewayConfig } from "../../src/config";
import { MessageRepository } from "../../src/db/messages";
import { notifyClientLayer } from "../../src/db/postgres-client";
import { WebhookDeliveryRepository } from "../../src/db/webhook-deliveries";
import { WebhookEndpointRepository } from "../../src/db/webhook-endpoints";
import { makeOutboxDispatch } from "../../src/fanout/message-outbox";
import {
  NameUnresolved,
  type NetworkAddress,
  WebhookDestinations,
  WebhookResolver,
} from "../../src/webhooks/destination";
import type { WebhookEventType } from "../../src/webhooks/events";
import {
  generateWebhookSecret,
  sealWebhookSecret,
} from "../../src/webhooks/secrets";
import { EXPAND_BATCH } from "../../src/webhooks/delivery";
import { WebhookTransport } from "../../src/webhooks/transport";
import { PushWake } from "../../src/push/wake";
import { WebhookWake } from "../../src/webhooks/wake";
import { deliveryFixture } from "./delivery-fixture";
import type { TestConfigOverrides } from "./gateway";
import { unprobed } from "./statement-probe";
import {
  type Respond,
  startWebhookReceiver,
  type WebhookReceiver,
} from "./webhook-receiver";

export interface WebhookFixtureOptions {
  readonly config?: TestConfigOverrides;
  // Answers for host names; real DNS when absent.
  readonly resolver?: Layer.Layer<WebhookResolver>;
}

export interface StoredDelivery {
  readonly id: number;
  readonly event_id: string;
  readonly status: string;
  readonly attempts: number;
  readonly next_attempt_at: Date;
  readonly last_error: string | null;
  readonly response_status: number | null;
}

// Host names answered by the test: what DNS says can change between the
// moment an endpoint is configured and each delivery. `during` runs inside
// every lookup, before its answer: the place between a delivery's claim and
// its request where a test changes the world.
export const scriptedResolver = () => {
  const answers = new Map<string, ReadonlyArray<NetworkAddress>>();
  let lookups = 0;
  let during: Effect.Effect<void> = Effect.void;
  const layer = Layer.succeed(
    WebhookResolver,
    WebhookResolver.of({
      resolve: (host) =>
        Effect.suspend(() => {
          lookups++;
          return during;
        }).pipe(
          Effect.andThen(
            Effect.suspend(() => {
              const found = answers.get(host);
              return found === undefined
                ? Effect.fail(new NameUnresolved())
                : Effect.succeed(found);
            }),
          ),
        ),
    }),
  );
  return {
    layer,
    answers,
    get lookups() {
      return lookups;
    },
    during(work: Effect.Effect<void>) {
      during = work;
    },
  };
};

export const LOOPBACK: NetworkAddress = { address: "127.0.0.1", family: 4 };

// A receiver for the test's scope.
export const receiver = (respond?: Respond) =>
  Effect.acquireRelease(
    Effect.promise(() => startWebhookReceiver(respond)),
    (started: WebhookReceiver) => Effect.promise(() => started.close()),
  );

// The delivery fixture's Application (users user-0..n, all members of one
// Channel) in real Postgres, with the webhook services over it: what the
// delivery worker runs on, for tests that drive it under TestClock.
export const webhookFixture = (
  userCount: number,
  { config, resolver = WebhookResolver.layer }: WebhookFixtureOptions = {},
) => {
  const fixture = deliveryFixture(userCount, 1, {
    snapshots: "on",
    ...(config === undefined ? {} : { config }),
  });
  const layer = Layer.mergeAll(
    WebhookEndpointRepository.layer,
    WebhookDeliveryRepository.layer,
    WebhookDestinations.layerNoDeps.pipe(Layer.provide(resolver)),
    WebhookTransport.layer,
    PushWake.layer,
    WebhookWake.layer,
    notifyClientLayer,
  ).pipe(Layer.provideMerge(fixture.layer));

  // An endpoint of the fixture's Application, as the Admin API creates one.
  const endpoint = Effect.fnUntraced(function* (
    url: string,
    {
      events = ["message.new"],
      includeContent = false,
      enabled = true,
      sealedWith,
    }: {
      events?: ReadonlyArray<WebhookEventType>;
      includeContent?: boolean;
      enabled?: boolean;
      // The signing keys its secret is sealed under; the gateway's by default.
      sealedWith?: SigningKeyObjects;
    } = {},
  ) {
    const endpoints = yield* WebhookEndpointRepository;
    const { signingKeys } = yield* GatewayConfig;
    const id = randomUUID();
    const secret = generateWebhookSecret();
    const sealed = sealWebhookSecret(
      sealedWith ?? Redacted.value(signingKeys),
      id,
      secret,
    );
    const created = yield* unprobed(
      endpoints.create({
        id,
        applicationId: fixture.app.id,
        url,
        description: "",
        events,
        enabled,
        includeContent,
        secretKid: sealed.kid,
        secretSealed: sealed.sealed,
        createdBy: null,
      }),
    );
    if (Option.isNone(created))
      return yield* Effect.die(new Error("The endpoint was not created"));
    return { id, secret };
  });

  // Runs the outbox dispatcher once, as a gateway does after a commit.
  const dispatchOutbox = Effect.gen(function* () {
    const dispatch = yield* makeOutboxDispatch;
    return yield* dispatch().pipe(Effect.orDie);
  });

  // A Message user-`sender` sends to the Channel, committed and no more: its
  // outbox row waits for a dispatch.
  const commit = Effect.fnUntraced(function* (content: string, sender = 0) {
    const messages = yield* MessageRepository;
    return yield* unprobed(
      messages.insert({
        channelId: fixture.channels[0]!.id,
        senderId: fixture.principals[sender]!.userId,
        type: "text",
        content,
        metadata: {},
        clientMsgId: randomUUID(),
      }),
    ).pipe(Effect.orDie);
  });

  // One batch of recorded events into deliveries, as the delivery worker
  // does before it claims.
  const expandEvents = Effect.gen(function* () {
    const deliveries = yield* WebhookDeliveryRepository;
    const now = yield* Clock.currentTimeMillis;
    return yield* deliveries.expand(new Date(now), EXPAND_BATCH);
  });

  // The first half of what follows a commit: the outbox dispatch, which
  // records the Message's webhook event and no delivery yet.
  const record = unprobed(dispatchOutbox).pipe(Effect.asVoid);

  // The second half: recorded events become deliveries.
  const expand = unprobed(expandEvents).pipe(Effect.asVoid);

  // Both: what a gateway has done shortly after a commit.
  const dispatch = Effect.andThen(record, expand);

  // A Message committed and dispatched.
  const message = Effect.fnUntraced(function* (content: string, sender = 0) {
    const row = yield* commit(content, sender);
    yield* dispatch;
    return row;
  });

  // What is stored for the endpoint, as text: the bytes a database copy holds.
  const storedData = Effect.fnUntraced(function* (endpointId: string) {
    const sql = yield* PgClient.PgClient;
    const rows = yield* unprobed(
      sql<{
        data: string;
      }>`SELECT data::text AS data FROM webhook_deliveries WHERE endpoint_id = ${endpointId}::uuid ORDER BY id`,
    ).pipe(Effect.orDie);
    return rows.map((row) => row.data);
  });

  // The endpoint's deliveries as stored, oldest first.
  const deliveries = Effect.fnUntraced(function* (endpointId: string) {
    const sql = yield* PgClient.PgClient;
    return yield* unprobed(
      sql<StoredDelivery>`SELECT id::int, event_id, status, attempts, next_attempt_at, last_error, response_status
        FROM webhook_deliveries WHERE endpoint_id = ${endpointId}::uuid ORDER BY id`,
    ).pipe(Effect.orDie);
  });

  return {
    ...fixture,
    // The spread copied the getter's value as it was.
    get statements() {
      return fixture.statements;
    },
    layer,
    endpoint,
    dispatchOutbox,
    expandEvents,
    record,
    expand,
    dispatch,
    commit,
    message,
    storedData,
    deliveries,
  };
};
