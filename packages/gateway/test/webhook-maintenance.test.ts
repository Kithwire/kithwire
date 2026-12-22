import { randomBytes } from "node:crypto";
import { assert, describe, it } from "@effect/vitest";
import { PgClient } from "@effect/sql-pg";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Redacted,
} from "effect";
import { TestClock } from "effect/testing";
import { compileSigningKeys } from "../src/auth/keys";
import {
  EXPIRED_ERROR,
  WebhookDeliveryRepository,
} from "../src/db/webhook-deliveries";
import { WebhookEndpointRepository } from "../src/db/webhook-endpoints";
import { Metrics } from "../src/observability/metrics";
import { makeWebhookDelivery } from "../src/webhooks/delivery";
import {
  MAINTENANCE_INTERVAL,
  makeWebhookMaintenance,
  webhookWorkerLayer,
} from "../src/webhooks/delivery-worker";
import { makeWebhookSecretRotation } from "../src/webhooks/secret-rotation";
import {
  generateWebhookSecret,
  sealWebhookSecret,
} from "../src/webhooks/secrets";
import { TEST_SIGNING_KEYS } from "./helpers/jwt";
import { gaugeValue } from "./helpers/metrics";
import { unprobed } from "./helpers/statement-probe";
import { receiver, webhookFixture } from "./helpers/webhook-fixture";

// What a gateway does for webhooks beside delivering: retention,
// which never removes a delivery that is still waiting, and keeping signing
// secrets sealed under the active signing key. Time is TestClock's, which
// starts at the epoch: ages are counted back from there.

interface Aged {
  readonly status: "pending" | "delivered" | "dead";
  // Days since the event, since the delivery last became pending, and since
  // it was completed.
  readonly event: number;
  readonly queued: number;
  readonly completed?: number;
}

const retention = (days: number) =>
  webhookFixture(2, { config: { webhookRetentionDays: days } });

// A delivery of that age, written as the worker would have left it.
const aged = (
  fixture: ReturnType<typeof webhookFixture>,
  endpointId: string,
  { status, event, queued, completed }: Aged,
) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const ago = (days: number | undefined) =>
      days === undefined ? null : new Date(-days * 86_400_000);
    const rows = yield* unprobed(
      sql<{
        id: number;
      }>`INSERT INTO webhook_deliveries (endpoint_id, application_id, event_id, event_type, data, event_at, status, created_at, next_attempt_at, queued_at, completed_at)
        VALUES (${endpointId}::uuid, ${fixture.app.id}, gen_random_uuid(), 'message.new', '{}', ${ago(event)}, ${status}, ${ago(event)}, ${ago(queued)}, ${ago(queued)}, ${ago(completed)})
        RETURNING id::int AS id`,
    ).pipe(Effect.orDie);
    return rows[0]!.id;
  });

// Runs `work` with the fixture's recorded events locked: the expansion skips
// locked rows, so a worker still running from an earlier suite cannot take
// them, and the gauges' reads still count them.
const heldFromWorkers = <A, E, R>(
  fixture: ReturnType<typeof webhookFixture>,
  work: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const locked = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const holder = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`SELECT seq FROM webhook_events WHERE application_id = ${fixture.app.id} FOR UPDATE`;
          yield* Deferred.succeed(locked, undefined);
          yield* Deferred.await(release);
        }),
      )
      .pipe(unprobed, Effect.orDie, Effect.forkChild);
    yield* Deferred.await(locked);
    return yield* work.pipe(
      Effect.ensuring(
        Deferred.succeed(release, undefined).pipe(
          Effect.andThen(Fiber.join(holder)),
        ),
      ),
    );
  });

const statuses = (
  fixture: ReturnType<typeof webhookFixture>,
  endpointId: string,
) =>
  Effect.map(fixture.deliveries(endpointId), (stored) =>
    stored.map(({ status, last_error }) => ({ status, last_error })),
  );

describe("retention", () => {
  it.effect(
    "keeps a delivery that is still waiting on an enabled endpoint",
    () => {
      const fixture = retention(7);
      return Effect.gen(function* () {
        const endpoint = yield* fixture.endpoint("http://127.0.0.1:9/hook");
        // An old event whose delivery became pending again yesterday: retried
        // by an Operator, as redelivery leaves it.
        yield* aged(fixture, endpoint.id, {
          status: "pending",
          event: 8,
          queued: 1,
        });

        yield* (yield* makeWebhookMaintenance)();

        assert.deepStrictEqual(yield* statuses(fixture, endpoint.id), [
          { status: "pending", last_error: null },
        ]);
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect(
    "gives up on a delivery that has waited past retention: dead as expired, counted, still listed and redeliverable",
    () => {
      const fixture = retention(7);
      return Effect.gen(function* () {
        const hook = yield* receiver();
        const endpoint = yield* fixture.endpoint(hook.url);
        const disabled = yield* fixture.endpoint("http://127.0.0.1:9/off", {
          enabled: false,
        });
        const deliveries = yield* WebhookDeliveryRepository;
        const metrics = yield* Metrics;
        const waited = yield* aged(fixture, endpoint.id, {
          status: "pending",
          event: 8,
          queued: 8,
        });
        // A disabled endpoint's backlog is bounded the same way.
        yield* aged(fixture, disabled.id, {
          status: "pending",
          event: 30,
          queued: 30,
        });
        yield* aged(fixture, disabled.id, {
          status: "pending",
          event: 6,
          queued: 6,
        });
        const maintain = yield* makeWebhookMaintenance;

        yield* maintain();

        const expired = { status: "dead", last_error: EXPIRED_ERROR };
        assert.deepStrictEqual(yield* statuses(fixture, endpoint.id), [
          expired,
        ]);
        assert.deepStrictEqual(yield* statuses(fixture, disabled.id), [
          expired,
          { status: "pending", last_error: null },
        ]);
        assert.match(
          yield* Effect.promise(() => metrics.registry.metrics()),
          /^kithwire_webhook_deliveries_total\{outcome="expired"\} 2$/m,
        );
        // What the Admin API lists: given up on, never attempted.
        const { items } = yield* deliveries.list(
          fixture.app.id,
          endpoint.id,
          undefined,
          10,
        );
        assert.deepInclude(items[0], {
          id: waited,
          status: "dead",
          attempts: 0,
          last_error: EXPIRED_ERROR,
          next_attempt_at: null,
          delivered_at: null,
        });

        // An Operator sends it after all: it waits anew, through the next
        // passes, and is delivered.
        yield* deliveries.redeliver(
          fixture.app.id,
          endpoint.id,
          waited,
          new Date(yield* Clock.currentTimeMillis),
        );
        yield* maintain();
        assert.deepStrictEqual(yield* statuses(fixture, endpoint.id), [
          { status: "pending", last_error: null },
        ]);
        const { claim, deliver } = yield* makeWebhookDelivery;
        const claimed = yield* claim(4, []);
        assert.lengthOf(claimed, 1);
        yield* deliver(claimed[0]!);
        assert.deepStrictEqual(yield* statuses(fixture, endpoint.id), [
          { status: "delivered", last_error: null },
        ]);
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect(
    "removes a delivered or dead delivery that long after it was completed, whatever the event's age",
    () => {
      const fixture = retention(7);
      return Effect.gen(function* () {
        const endpoint = yield* fixture.endpoint("http://127.0.0.1:9/hook");
        const kept = [
          // Completed within retention, though its event is older.
          yield* aged(fixture, endpoint.id, {
            status: "delivered",
            event: 30,
            queued: 30,
            completed: 6,
          }),
          yield* aged(fixture, endpoint.id, {
            status: "dead",
            event: 9,
            queued: 9,
            completed: 1,
          }),
        ];
        yield* aged(fixture, endpoint.id, {
          status: "delivered",
          event: 8,
          queued: 8,
          completed: 8,
        });
        yield* aged(fixture, endpoint.id, {
          status: "dead",
          event: 9,
          queued: 9,
          completed: 8,
        });

        yield* (yield* makeWebhookMaintenance)();

        assert.deepStrictEqual(
          (yield* fixture.deliveries(endpoint.id)).map((stored) => stored.id),
          kept,
        );
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect(
    "reads the backlog of enabled endpoints and the events not yet expanded for their gauges",
    () => {
      const fixture = retention(7);
      return Effect.gen(function* () {
        const sql = yield* PgClient.PgClient;
        const metrics = yield* Metrics;
        const endpoint = yield* fixture.endpoint("http://127.0.0.1:9/hook");
        const disabled = yield* fixture.endpoint("http://127.0.0.1:9/off", {
          enabled: false,
        });
        // Deployment-wide gauges: other suites may have left rows behind.
        const others = (yield* unprobed(
          sql<{ pending: number; unexpanded: number }>`SELECT
            (SELECT count(*)::int FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id AND e.enabled WHERE d.status = 'pending') AS pending,
            (SELECT count(*)::int FROM webhook_events) AS unexpanded`,
        ).pipe(Effect.orDie))[0]!;
        yield* aged(fixture, endpoint.id, {
          status: "pending",
          event: 1,
          queued: 1,
        });
        yield* aged(fixture, endpoint.id, {
          status: "pending",
          event: 0,
          queued: 0,
        });
        yield* aged(fixture, endpoint.id, {
          status: "delivered",
          event: 0,
          queued: 0,
          completed: 0,
        });
        // Held for a disabled endpoint: not part of the backlog.
        yield* aged(fixture, disabled.id, {
          status: "pending",
          event: 0,
          queued: 0,
        });
        // Recorded, and no worker has expanded it yet.
        yield* fixture.commit("waiting to be expanded");
        yield* fixture.record;

        yield* heldFromWorkers(
          fixture,
          makeWebhookMaintenance.pipe(Effect.flatMap((maintain) => maintain())),
        );

        assert.strictEqual(
          yield* gaugeValue(metrics, "kithwire_webhook_deliveries_pending"),
          others.pending + 2,
        );
        assert.strictEqual(
          yield* gaugeValue(metrics, "kithwire_webhook_events_unexpanded"),
          others.unexpanded + 1,
        );
      }).pipe(Effect.provide(fixture.layer));
    },
  );
});

describe("the expansion backlog", () => {
  it.effect("is reported with the age of its oldest event", () => {
    const fixture = retention(7);
    return Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const metrics = yield* Metrics;
      // Deployment-wide: the oldest event of the backlog must be this one.
      yield* unprobed(sql`DELETE FROM webhook_events`).pipe(Effect.orDie);
      yield* unprobed(
        sql`INSERT INTO webhook_events (event_id, application_id, event_type, data, endpoints, event_at, recorded_at)
          VALUES (gen_random_uuid(), ${fixture.app.id}, 'message.new', '{}', '{}', clock_timestamp(), clock_timestamp() - interval '10 minutes')`,
      ).pipe(Effect.orDie);
      yield* fixture.endpoint("http://127.0.0.1:9/hook");
      yield* fixture.commit("waiting behind it");
      yield* fixture.record;

      yield* heldFromWorkers(
        fixture,
        makeWebhookMaintenance.pipe(Effect.flatMap((maintain) => maintain())),
      );

      assert.strictEqual(
        yield* gaugeValue(metrics, "kithwire_webhook_events_unexpanded"),
        2,
      );
      const age = yield* gaugeValue(
        metrics,
        "kithwire_webhook_events_oldest_age_seconds",
      );
      assert.isAtLeast(age, 600);
      assert.isBelow(age, 700);
    }).pipe(Effect.provide(fixture.layer));
  });

  // Review of PR #94 (third round), finding 3: the age was read from the
  // event's own time, which a Message event takes from its outbox entry, so
  // an event recorded a moment ago from an entry that waited ten minutes
  // read 600 s.
  it.effect(
    "is aged from the event's recording, not from the time the event carries",
    () => {
      const fixture = retention(7);
      return Effect.gen(function* () {
        const sql = yield* PgClient.PgClient;
        const metrics = yield* Metrics;
        yield* unprobed(sql`DELETE FROM webhook_events`).pipe(Effect.orDie);
        yield* fixture.endpoint("http://127.0.0.1:9/hook");
        yield* fixture.commit("waited in the outbox");
        yield* unprobed(
          sql`UPDATE message_outbox SET enqueued_at = enqueued_at - interval '10 minutes'`,
        ).pipe(Effect.orDie);
        yield* fixture.record;
        // Receivers still see when the Message was written.
        const [event] = yield* unprobed(
          sql<{
            readonly age: number;
          }>`SELECT extract(epoch FROM clock_timestamp() - event_at)::float8 AS age FROM webhook_events`,
        ).pipe(Effect.orDie);
        assert.isAtLeast(event!.age, 600);

        yield* heldFromWorkers(
          fixture,
          makeWebhookMaintenance.pipe(Effect.flatMap((maintain) => maintain())),
        );

        assert.isBelow(
          yield* gaugeValue(
            metrics,
            "kithwire_webhook_events_oldest_age_seconds",
          ),
          60,
        );
      }).pipe(Effect.provide(fixture.layer));
    },
  );
});

describe("signing secrets", () => {
  const NEXT_KEY = randomBytes(32).toString("hex");
  const OLD = TEST_SIGNING_KEYS.active;
  const sealedUnderOldKey = compileSigningKeys(TEST_SIGNING_KEYS);
  const rotated = (keys: Record<string, string>) =>
    webhookFixture(2, {
      config: {
        signingKeys: Redacted.make(
          compileSigningKeys({ active: "next", keys }),
        ),
      },
    });
  const bothKeys = { ...TEST_SIGNING_KEYS.keys, next: NEXT_KEY };

  it.effect(
    "sealed under the previous key after this gateway started are sealed again while it runs",
    () => {
      const fixture = rotated(bothKeys);
      return Effect.gen(function* () {
        const hook = yield* receiver();
        const endpoints = yield* WebhookEndpointRepository;
        const metrics = yield* Metrics;
        yield* Layer.build(webhookWorkerLayer);
        yield* fixture.idle;

        // A gateway still running the previous configuration creates an
        // endpoint after this one's first pass.
        const endpoint = yield* fixture.endpoint(hook.url, {
          sealedWith: sealedUnderOldKey,
        });
        // Real statements between the ticks: a second at a time.
        yield* Effect.repeat(
          Effect.andThen(fixture.idle, TestClock.adjust(1000)),
          { times: Duration.toSeconds(MAINTENANCE_INTERVAL) * 3 },
        );
        yield* fixture.idle;

        const stored = Option.getOrThrow(
          yield* endpoints.find(fixture.app.id, endpoint.id),
        );
        assert.strictEqual(stored.secret_kid, "next");
        assert.strictEqual(
          yield* gaugeValue(metrics, "kithwire_webhook_secrets_unrotated"),
          0,
        );
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect(
    "rolled under the previous key during a pass keep the gauge above zero",
    () => {
      const fixture = rotated(bothKeys);
      // A gateway still on the previous configuration rolls the secret just
      // before this pass reseals it: the reseal finds the row changed.
      const rolledMeanwhile = Layer.effect(
        WebhookEndpointRepository,
        Effect.gen(function* () {
          const real = yield* WebhookEndpointRepository;
          return WebhookEndpointRepository.of({
            ...real,
            reseal: (id, from, secret) =>
              Effect.gen(function* () {
                const stored = Option.getOrThrow(
                  yield* real.find(fixture.app.id, id),
                );
                yield* real.roll(
                  fixture.app.id,
                  id,
                  sealWebhookSecret(
                    sealedUnderOldKey,
                    id,
                    generateWebhookSecret(),
                  ),
                );
                assert.strictEqual(stored.secret_sealed, from);
                return yield* real.reseal(id, from, secret);
              }),
          });
        }),
      );
      return Effect.gen(function* () {
        const metrics = yield* Metrics;
        // Deployment-wide: start from what other suites left.
        const secrets = yield* makeWebhookSecretRotation;
        yield* secrets.reseal();
        const before = yield* secrets.report();
        yield* fixture.endpoint("http://127.0.0.1:9/a", {
          sealedWith: sealedUnderOldKey,
        });

        yield* (yield* makeWebhookMaintenance.pipe(
          Effect.provide(rolledMeanwhile),
        ))();

        assert.strictEqual(
          yield* gaugeValue(metrics, "kithwire_webhook_secrets_unrotated"),
          before.unrotated + 1,
        );
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect(
    "are reported by the key they need, until resealing leaves the previous key unused",
    () => {
      const fixture = rotated(bothKeys);
      return Effect.gen(function* () {
        const secrets = yield* makeWebhookSecretRotation;
        // Deployment-wide: start from none sealed under either key.
        yield* secrets.reseal();
        const before = yield* secrets.report();
        yield* fixture.endpoint("http://127.0.0.1:9/a", {
          sealedWith: sealedUnderOldKey,
        });
        yield* fixture.endpoint("http://127.0.0.1:9/b", {
          sealedWith: sealedUnderOldKey,
        });
        yield* fixture.endpoint("http://127.0.0.1:9/c");

        const needed = yield* secrets.report();
        assert.strictEqual(needed.active, "next");
        assert.deepInclude(
          needed.keys.find((key) => key.kid === OLD),
          { endpoints: 2, configured: true, active: false },
        );
        assert.strictEqual(needed.unrotated, before.unrotated + 2);
        assert.strictEqual(needed.stranded, before.stranded);

        assert.deepStrictEqual(yield* secrets.reseal(), { resealed: 2 });
        const after = yield* secrets.report();
        assert.isUndefined(after.keys.find((key) => key.kid === OLD));
        assert.strictEqual(after.unrotated, before.unrotated);
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect(
    "sealed under a key that is no longer configured are reported as stranded, and stay as they are",
    () => {
      const fixture = rotated({ next: NEXT_KEY });
      return Effect.gen(function* () {
        const endpoints = yield* WebhookEndpointRepository;
        const secrets = yield* makeWebhookSecretRotation;
        const before = yield* secrets.report();
        const endpoint = yield* fixture.endpoint("http://127.0.0.1:9/a", {
          sealedWith: sealedUnderOldKey,
        });

        const { resealed } = yield* secrets.reseal();
        const report = yield* secrets.report();

        assert.strictEqual(resealed, 0);
        assert.strictEqual(report.stranded, before.stranded + 1);
        assert.deepInclude(
          report.keys.find((key) => key.kid === OLD),
          { configured: false, active: false },
        );
        assert.strictEqual(
          Option.getOrThrow(yield* endpoints.find(fixture.app.id, endpoint.id))
            .secret_kid,
          OLD,
        );
      }).pipe(Effect.provide(fixture.layer));
    },
  );
});
