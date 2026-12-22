import { assert, describe, it } from "@effect/vitest";
import { Clock, Effect, Fiber, Option, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { afterAll, vi } from "vitest";
import { GatewayConfig } from "../src/config";
import { WebhookDeliveryRepository } from "../src/db/webhook-deliveries";
import { WebhookEndpointRepository } from "../src/db/webhook-endpoints";
import { Metrics } from "../src/observability/metrics";
import { makeWebhookDelivery } from "../src/webhooks/delivery";
import {
  generateWebhookSecret,
  sealWebhookSecret,
} from "../src/webhooks/secrets";
import { createFixturePool } from "./helpers/database";
import {
  LOOPBACK,
  receiver,
  scriptedResolver,
  webhookFixture,
} from "./helpers/webhook-fixture";
import {
  verifiesSignature,
  type WebhookReceiver,
} from "./helpers/webhook-receiver";

// Who may settle a delivery, which due delivery goes first, and where a
// delivery stops answering to the endpoint's configuration (// "Claims" and "Handoff"). Real Postgres, a real receiver, TestClock.

const SLOTS = 16;
const pool = createFixturePool();
afterAll(() => pool.end());

const eventually = (check: () => void | Promise<void>) =>
  Effect.promise(() => vi.waitFor(check, { timeout: 10_000, interval: 10 }));
const requestsReach = (hook: WebhookReceiver, count: number) =>
  eventually(() => assert.isAtLeast(hook.requests.length, count));
const stored = async (endpointId: string) =>
  (
    await pool.query(
      "SELECT status, attempts, last_error FROM webhook_deliveries WHERE endpoint_id = $1 ORDER BY id",
      [endpointId],
    )
  ).rows;

describe("a redelivery", () => {
  it.effect(
    "is not settled by the request that was in flight when it was asked for",
    () => {
      const fixture = webhookFixture(2);
      return Effect.gen(function* () {
        let answerLate = (_status: number) => {};
        const previous = yield* receiver(
          () =>
            new Promise<number>((resolve) => {
              answerLate = resolve;
            }),
        );
        const current = yield* receiver();
        const endpoint = yield* fixture.endpoint(previous.url);
        yield* fixture.message("for the new receiver");
        const { claim, deliver } = yield* makeWebhookDelivery;
        const endpoints = yield* WebhookEndpointRepository;
        const deliveries = yield* WebhookDeliveryRepository;

        const [first] = yield* claim(SLOTS, []);
        const inFlight = yield* Effect.forkChild(deliver(first!));
        yield* requestsReach(previous, 1);

        // The Operator points the endpoint at its new receiver and asks for
        // the delivery again while the first request is still open.
        yield* endpoints.update(
          fixture.app.id,
          endpoint.id,
          { url: current.url },
          true,
        );
        const again = yield* deliveries.redeliver(
          fixture.app.id,
          endpoint.id,
          first!.id,
          new Date(yield* Clock.currentTimeMillis),
        );
        assert.isTrue(Option.isSome(again));
        const [replacement] = yield* claim(SLOTS, []);
        // The same attempt number as the request in flight.
        assert.deepInclude(replacement, { id: first!.id, attempts: 1 });

        // The previous receiver answers late: its 2xx is not the new one's.
        answerLate(200);
        yield* Fiber.join(inFlight);
        assert.deepInclude((yield* fixture.deliveries(endpoint.id))[0], {
          status: "pending",
          attempts: 1,
        });

        yield* deliver(replacement!);
        assert.lengthOf(current.requests, 1);
        assert.deepInclude((yield* fixture.deliveries(endpoint.id))[0], {
          status: "delivered",
          attempts: 1,
        });
      }).pipe(Effect.provide(fixture.layer));
    },
  );
});

describe("a request that outlived its claim", () => {
  it.effect("is not counted as the delivery's outcome when it fails", () => {
    // One attempt: a failure would dead-letter the delivery.
    const fixture = webhookFixture(2, { config: { webhookMaxAttempts: 1 } });
    return Effect.gen(function* () {
      let answerLate = (_status: number) => {};
      const hook = yield* receiver(
        () =>
          new Promise<number>((resolve) => {
            answerLate = resolve;
          }),
      );
      const endpoint = yield* fixture.endpoint(hook.url);
      yield* fixture.message("redelivered while in flight");
      const { claim, deliver } = yield* makeWebhookDelivery;
      const deliveries = yield* WebhookDeliveryRepository;
      const metrics = yield* Metrics;

      const [first] = yield* claim(SLOTS, []);
      const inFlight = yield* Effect.forkChild(deliver(first!));
      yield* requestsReach(hook, 1);
      yield* deliveries.redeliver(
        fixture.app.id,
        endpoint.id,
        first!.id,
        new Date(yield* Clock.currentTimeMillis),
      );

      answerLate(500);
      yield* Fiber.join(inFlight);

      assert.deepInclude((yield* fixture.deliveries(endpoint.id))[0], {
        status: "pending",
        attempts: 0,
      });
      const counted = yield* Effect.promise(() =>
        metrics.registry
          .getSingleMetric("kithwire_webhook_deliveries_total")!
          .get(),
      );
      assert.deepStrictEqual(
        counted.values.filter(({ value }) => value > 0),
        [],
      );
    }).pipe(Effect.provide(fixture.layer));
  });
});

describe("a due retry", () => {
  it.effect(
    "takes an endpoint's only slot before deliveries recorded after it fell due",
    () => {
      // One slot for the gateway, so one for the endpoint.
      const fixture = webhookFixture(2, { config: { webhookConcurrency: 1 } });
      return Effect.gen(function* () {
        const hook = yield* receiver(() => 500);
        yield* fixture.endpoint(hook.url);
        yield* fixture.message("fails once");
        const { claim, deliver } = yield* makeWebhookDelivery;
        const [failing] = yield* claim(1, []);
        yield* deliver(failing!);

        // Its retry has been due for most of an hour when new traffic comes.
        yield* TestClock.adjust("59 minutes");
        hook.respond(() => 200);
        for (const n of [1, 2, 3]) yield* fixture.message(`fresh ${n}`);

        const order: Array<{ id: number; attempts: number }> = [];
        for (let turn = 0; turn < 4; turn++) {
          const claimed = yield* claim(1, []);
          assert.lengthOf(claimed, 1, `turn ${turn}`);
          order.push({ id: claimed[0]!.id, attempts: claimed[0]!.attempts });
          yield* deliver(claimed[0]!);
        }
        // Oldest due first: the retry, then the new deliveries as recorded.
        assert.deepStrictEqual(order[0], { id: failing!.id, attempts: 2 });
        assert.deepStrictEqual(
          order.slice(1).map((claimed) => claimed.attempts),
          [1, 1, 1],
        );
        const fresh = order.slice(1).map((claimed) => claimed.id);
        assert.deepStrictEqual(
          fresh,
          [...fresh].sort((a, b) => a - b),
        );
      }).pipe(Effect.provide(fixture.layer));
    },
  );
});

// The endpoint's name resolves inside every attempt, after the claim and
// before the request: `dns.during` is where a test makes a change land there.
const handoffFixture = (config: Record<string, unknown> = {}) => {
  const dns = scriptedResolver();
  const fixture = webhookFixture(2, { resolver: dns.layer, config });
  const setup = Effect.gen(function* () {
    const hook = yield* receiver();
    dns.answers.set("hooks.example.test", [LOOPBACK]);
    const endpoint = yield* fixture.endpoint(
      `http://hooks.example.test:${hook.port}/hook`,
      { includeContent: true },
    );
    yield* fixture.message("the body");
    return { hook, endpoint, ...(yield* makeWebhookDelivery) };
  });
  return { dns, fixture, setup };
};

describe("a change committed after the claim and before the request", () => {
  it.effect("disabling: the request is not sent, its attempt not spent", () => {
    const { dns, fixture, setup } = handoffFixture();
    return Effect.gen(function* () {
      const { hook, endpoint, claim, deliver } = yield* setup;
      const endpoints = yield* WebhookEndpointRepository;
      const set = (enabled: boolean) =>
        endpoints
          .update(fixture.app.id, endpoint.id, { enabled }, true)
          .pipe(Effect.asVoid);

      const [claimed] = yield* claim(SLOTS, []);
      dns.during(set(false));
      yield* deliver(claimed!);

      assert.lengthOf(hook.requests, 0);
      assert.deepStrictEqual(yield* Effect.promise(() => stored(endpoint.id)), [
        { status: "pending", attempts: 0, last_error: null },
      ]);
      // Held, not lost: enabled again, it is sent.
      dns.during(Effect.void);
      assert.lengthOf(yield* claim(SLOTS, []), 0);
      yield* set(true);
      const [again] = yield* claim(SLOTS, []);
      yield* deliver(again!);
      assert.lengthOf(hook.requests, 1);
      assert.strictEqual(
        hook.requests[0]!.headers["x-kithwire-delivery-attempt"],
        "1",
      );
    }).pipe(Effect.provide(fixture.layer));
  });

  it.effect("turning content off: no request carries the body", () => {
    const { dns, fixture, setup } = handoffFixture();
    return Effect.gen(function* () {
      const { hook, endpoint, claim, deliver } = yield* setup;
      const endpoints = yield* WebhookEndpointRepository;

      const [claimed] = yield* claim(SLOTS, []);
      dns.during(
        endpoints
          .update(fixture.app.id, endpoint.id, { includeContent: false }, true)
          .pipe(Effect.asVoid),
      );
      yield* deliver(claimed!);
      dns.during(Effect.void);
      // Whatever was sent so far, and what is sent next, has no content.
      for (const delivery of yield* claim(SLOTS, [])) yield* deliver(delivery);

      assert.lengthOf(hook.requests, 1);
      assert.notInclude(hook.requests[0]!.body, "the body");
      assert.notInclude(hook.requests[0]!.body, '"content"');
      assert.deepStrictEqual(yield* Effect.promise(() => stored(endpoint.id)), [
        { status: "delivered", attempts: 1, last_error: null },
      ]);
    }).pipe(Effect.provide(fixture.layer));
  });

  it.effect("rolling the secret: no request is signed with the old one", () => {
    const { dns, fixture, setup } = handoffFixture();
    return Effect.gen(function* () {
      const { hook, endpoint, claim, deliver } = yield* setup;
      const endpoints = yield* WebhookEndpointRepository;
      const { signingKeys } = yield* GatewayConfig;
      const rolled = generateWebhookSecret();

      const [claimed] = yield* claim(SLOTS, []);
      dns.during(
        endpoints
          .roll(
            fixture.app.id,
            endpoint.id,
            sealWebhookSecret(Redacted.value(signingKeys), endpoint.id, rolled),
          )
          .pipe(Effect.asVoid),
      );
      yield* deliver(claimed!);
      dns.during(Effect.void);
      for (const delivery of yield* claim(SLOTS, [])) yield* deliver(delivery);

      const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
      assert.lengthOf(hook.requests, 1);
      for (const request of hook.requests) {
        const signature = request.headers["x-kithwire-signature"] as string;
        assert.isFalse(
          verifiesSignature(endpoint.secret, signature, request.body, now),
        );
        assert.isTrue(verifiesSignature(rolled, signature, request.body, now));
      }
    }).pipe(Effect.provide(fixture.layer));
  });

  it.effect("deleting the endpoint: nothing is sent", () => {
    const { dns, fixture, setup } = handoffFixture();
    return Effect.gen(function* () {
      const { hook, endpoint, claim, deliver } = yield* setup;
      const endpoints = yield* WebhookEndpointRepository;

      const [claimed] = yield* claim(SLOTS, []);
      dns.during(
        endpoints.remove(fixture.app.id, endpoint.id).pipe(Effect.asVoid),
      );
      yield* deliver(claimed!);

      assert.lengthOf(hook.requests, 0);
    }).pipe(Effect.provide(fixture.layer));
  });
});

describe("an attempt", () => {
  it.effect(
    "is bounded as a whole: a name that never resolves is a timeout within the lease",
    () => {
      const { dns, fixture, setup } = handoffFixture({
        webhookTimeoutMs: 3000,
      });
      return Effect.gen(function* () {
        const { hook, endpoint, claim, deliver } = yield* setup;
        dns.during(Effect.never);

        const [claimed] = yield* claim(SLOTS, []);
        const leaseMs =
          (yield* fixture.deliveries(
            endpoint.id,
          ))[0]!.next_attempt_at.getTime() - (yield* Clock.currentTimeMillis);
        const sending = yield* Effect.forkChild(deliver(claimed!));
        yield* eventually(() => assert.strictEqual(dns.lookups, 1));
        yield* TestClock.adjust(3000);

        yield* eventually(async () =>
          assert.deepStrictEqual(await stored(endpoint.id), [
            { status: "pending", attempts: 1, last_error: "timeout" },
          ]),
        );
        yield* Fiber.join(sending);
        assert.lengthOf(hook.requests, 0);
        // The attempt ended before another gateway could take the delivery.
        assert.isAbove(leaseMs, 3000);
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect("is signed when it is sent, not when it was claimed", () => {
    const { dns, fixture, setup } = handoffFixture();
    return Effect.gen(function* () {
      const { hook, endpoint, claim, deliver } = yield* setup;
      // Resolution takes two seconds of the attempt.
      dns.during(Effect.sleep(2000));

      const [claimed] = yield* claim(SLOTS, []);
      const sending = yield* Effect.forkChild(deliver(claimed!));
      yield* eventually(() => assert.strictEqual(dns.lookups, 1));
      yield* TestClock.adjust(2000);
      yield* Fiber.join(sending);

      const sentAt = Math.floor((yield* Clock.currentTimeMillis) / 1000);
      assert.lengthOf(hook.requests, 1);
      const signature = hook.requests[0]!.headers["x-kithwire-signature"];
      assert.match(signature as string, new RegExp(`^t=${sentAt},v1=`));
      // A receiver with no tolerance for age still accepts it.
      assert.isTrue(
        verifiesSignature(
          endpoint.secret,
          signature as string,
          hook.requests[0]!.body,
          sentAt,
          0,
        ),
      );
    }).pipe(Effect.provide(fixture.layer));
  });
});
