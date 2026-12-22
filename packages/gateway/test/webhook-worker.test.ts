import { randomBytes, randomUUID } from "node:crypto";
import { assert, describe, it } from "@effect/vitest";
import { PgClient } from "@effect/sql-pg";
import { Clock, Effect, Fiber, Layer, Option, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { afterAll, vi } from "vitest";
import { compileSigningKeys } from "../src/auth/keys";
import { MessageRepository } from "../src/db/messages";
import { WebhookDeliveryRepository } from "../src/db/webhook-deliveries";
import { WebhookEndpointRepository } from "../src/db/webhook-endpoints";
import { Metrics } from "../src/observability/metrics";
import {
  makeWebhookDelivery,
  RETRY_CAP_MS,
  retryDelayMs,
} from "../src/webhooks/delivery";
import { webhookWorkerLayer } from "../src/webhooks/delivery-worker";
import {
  type NetworkAddress,
  WebhookDestinations,
} from "../src/webhooks/destination";
import { makeWebhookSecretRotation } from "../src/webhooks/secret-rotation";
import { openWebhookSecret } from "../src/webhooks/secrets";
import { createFixturePool } from "./helpers/database";
import { TEST_SIGNING_KEYS } from "./helpers/jwt";
import {
  receiver,
  scriptedResolver,
  webhookFixture,
} from "./helpers/webhook-fixture";
import {
  verifiesSignature,
  type WebhookReceiver,
} from "./helpers/webhook-receiver";

// The delivery worker over real Postgres and a real HTTP receiver, with time
// driven by TestClock: retries, dead-lettering, leases and their bounds
//.

const SLOTS = 16;
const pool = createFixturePool();
afterAll(() => pool.end());

// Real I/O finishing: requests reaching the receiver, a row being settled.
const eventually = (check: () => void | Promise<void>) =>
  Effect.promise(() => vi.waitFor(check, { timeout: 10_000, interval: 10 }));
const requestsReach = (hook: WebhookReceiver, count: number) =>
  eventually(() => assert.isAtLeast(hook.requests.length, count));
const settles = (endpointId: string, expected: Record<string, unknown>) =>
  eventually(async () => {
    const { rows } = await pool.query(
      "SELECT status, attempts, last_error FROM webhook_deliveries WHERE endpoint_id = $1 ORDER BY id",
      [endpointId],
    );
    for (const row of rows) assert.deepInclude(row, expected);
    assert.isNotEmpty(rows);
  });

describe("a failing receiver", () => {
  it.effect(
    "is retried with growing, jittered waits and gets the event when it recovers",
    () => {
      const fixture = webhookFixture(2);
      return Effect.gen(function* () {
        const hook = yield* receiver((_, index) => (index < 3 ? 503 : 200));
        const endpoint = yield* fixture.endpoint(hook.url);
        yield* fixture.message("retry me");
        const { claim, deliver } = yield* makeWebhookDelivery;

        for (const attempt of [1, 2, 3]) {
          const claimed = yield* claim(SLOTS, []);
          assert.deepStrictEqual(
            claimed.map((delivery) => delivery.attempts),
            [attempt],
          );
          yield* deliver(claimed[0]!);
          const [stored] = yield* fixture.deliveries(endpoint.id);
          assert.deepInclude(stored, {
            status: "pending",
            attempts: attempt,
            last_error: "http_status",
            response_status: 503,
          });
          // Between half and all of base × 2^(attempt - 1).
          const wait =
            stored!.next_attempt_at.getTime() -
            (yield* Clock.currentTimeMillis);
          assert.isAtLeast(wait, retryDelayMs(attempt) / 2);
          assert.isAtMost(wait, retryDelayMs(attempt));
          // Not a millisecond early.
          yield* TestClock.adjust(wait - 1);
          assert.lengthOf(yield* claim(SLOTS, []), 0);
          yield* TestClock.adjust(1);
        }
        const last = yield* claim(SLOTS, []);
        yield* deliver(last[0]!);

        assert.deepInclude((yield* fixture.deliveries(endpoint.id))[0], {
          status: "delivered",
          attempts: 4,
          last_error: null,
          response_status: 200,
        });
        assert.deepStrictEqual(
          hook.requests.map(
            (request) => request.headers["x-kithwire-delivery-attempt"],
          ),
          ["1", "2", "3", "4"],
        );
        // One event, the same id and body every time; each attempt is signed
        // at its own time.
        assert.lengthOf([...new Set(hook.requests.map((r) => r.event.id))], 1);
        assert.lengthOf([...new Set(hook.requests.map((r) => r.body))], 1);
        const signatures = hook.requests.map(
          (request) => request.headers["x-kithwire-signature"] as string,
        );
        assert.lengthOf([...new Set(signatures)], 4);
        assert.isTrue(
          verifiesSignature(
            endpoint.secret,
            signatures[3],
            hook.requests[3]!.body,
            Math.floor((yield* Clock.currentTimeMillis) / 1000),
          ),
        );
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect(
    "is given up on after the last attempt, and sent the event again on redelivery",
    () => {
      const fixture = webhookFixture(2, { config: { webhookMaxAttempts: 3 } });
      return Effect.gen(function* () {
        const hook = yield* receiver(() => 500);
        const endpoint = yield* fixture.endpoint(hook.url);
        yield* fixture.message("never accepted");
        const { claim, deliver } = yield* makeWebhookDelivery;
        const metrics = yield* Metrics;

        for (const attempt of [1, 2, 3]) {
          const claimed = yield* claim(SLOTS, []);
          assert.lengthOf(claimed, 1, `attempt ${attempt}`);
          yield* deliver(claimed[0]!);
          yield* TestClock.adjust(retryDelayMs(attempt));
        }
        const [dead] = yield* fixture.deliveries(endpoint.id);
        assert.deepInclude(dead, {
          status: "dead",
          attempts: 3,
          last_error: "http_status",
          response_status: 500,
        });
        // However long it waits, a dead delivery is not sent again.
        yield* TestClock.adjust(RETRY_CAP_MS);
        assert.lengthOf(yield* claim(SLOTS, []), 0);
        assert.lengthOf(hook.requests, 3);
        const counted = yield* Effect.promise(() => metrics.registry.metrics());
        assert.match(
          counted,
          /^kithwire_webhook_deliveries_total\{outcome="failed"\} 2$/m,
        );
        assert.match(
          counted,
          /^kithwire_webhook_deliveries_total\{outcome="dead"\} 1$/m,
        );

        // An Operator fixes the receiver and redelivers.
        hook.respond(() => 204);
        const deliveries = yield* WebhookDeliveryRepository;
        yield* deliveries.redeliver(
          fixture.app.id,
          endpoint.id,
          dead!.id,
          new Date(yield* Clock.currentTimeMillis),
        );
        const again = yield* claim(SLOTS, []);
        assert.deepStrictEqual(
          again.map((delivery) => delivery.attempts),
          [1],
        );
        yield* deliver(again[0]!);
        assert.deepInclude((yield* fixture.deliveries(endpoint.id))[0], {
          status: "delivered",
          attempts: 1,
          response_status: 204,
        });
        assert.strictEqual(
          hook.requests[3]!.event.id,
          hook.requests[0]!.event.id,
        );
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect("is cut off at the timeout and retried", () => {
    const fixture = webhookFixture(2, { config: { webhookTimeoutMs: 3000 } });
    return Effect.gen(function* () {
      const hook = yield* receiver(() => "hang");
      const endpoint = yield* fixture.endpoint(hook.url);
      yield* fixture.message("no answer");
      const { claim, deliver } = yield* makeWebhookDelivery;

      const [claimed] = yield* claim(SLOTS, []);
      const sending = yield* Effect.forkChild(deliver(claimed!));
      yield* requestsReach(hook, 1);
      yield* TestClock.adjust(3000);
      yield* Fiber.join(sending);

      assert.deepInclude((yield* fixture.deliveries(endpoint.id))[0], {
        status: "pending",
        attempts: 1,
        last_error: "timeout",
        response_status: null,
      });
    }).pipe(Effect.provide(fixture.layer));
  });

  it.effect("is not followed through a redirect: a 3xx is a failure", () => {
    const fixture = webhookFixture(2);
    return Effect.gen(function* () {
      const hook = yield* receiver(() => 302);
      const endpoint = yield* fixture.endpoint(hook.url);
      yield* fixture.message("stay here");
      const { claim, deliver } = yield* makeWebhookDelivery;

      const [claimed] = yield* claim(SLOTS, []);
      yield* deliver(claimed!);

      assert.deepInclude((yield* fixture.deliveries(endpoint.id))[0], {
        status: "pending",
        last_error: "http_status",
        response_status: 302,
      });
      assert.lengthOf(hook.requests, 1);
    }).pipe(Effect.provide(fixture.layer));
  });
});

describe("the worker", () => {
  it.effect(
    "sends again, once its lease has passed, a delivery whose gateway died mid-request",
    () => {
      const fixture = webhookFixture(2, { config: { webhookTimeoutMs: 5000 } });
      return Effect.gen(function* () {
        const hook = yield* receiver(() => "hang");
        const endpoint = yield* fixture.endpoint(hook.url);
        yield* fixture.message("in flight when the gateway died");

        // A gateway claims, sends, and dies before any answer.
        const { claim, deliver } = yield* makeWebhookDelivery;
        const [claimed] = yield* claim(SLOTS, []);
        const dying = yield* Effect.forkChild(deliver(claimed!));
        yield* requestsReach(hook, 1);
        yield* Fiber.interrupt(dying);
        const [held] = yield* fixture.deliveries(endpoint.id);
        assert.deepInclude(held, { status: "pending", attempts: 1 });
        const lease =
          held!.next_attempt_at.getTime() - (yield* Clock.currentTimeMillis);
        // The lease outlives the request's own timeout.
        assert.isAbove(lease, 5000);

        // Another gateway's worker leaves it alone while the lease holds...
        hook.respond(() => 200);
        yield* Layer.build(webhookWorkerLayer);
        // The worker polls about once a second; each poll's statement is real
        // I/O, so time moves a second at a time and waits for it.
        const seconds = (count: number) =>
          Effect.repeat(Effect.andThen(fixture.idle, TestClock.adjust(1000)), {
            times: count - 1,
          }).pipe(Effect.andThen(fixture.idle));
        yield* seconds(Math.floor(lease / 1000) - 1);
        assert.lengthOf(hook.requests, 1);
        assert.deepInclude((yield* fixture.deliveries(endpoint.id))[0], {
          attempts: 1,
        });
        // ...and sends it once the lease is over: the same event again.
        yield* seconds(4);
        yield* requestsReach(hook, 2);
        assert.strictEqual(
          hook.requests[1]!.headers["x-kithwire-delivery-attempt"],
          "2",
        );
        assert.strictEqual(
          hook.requests[1]!.event.id,
          hook.requests[0]!.event.id,
        );
        yield* settles(endpoint.id, { status: "delivered", attempts: 2 });
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect(
    "sends due deliveries while recorded events keep filling every expansion batch",
    () => {
      const fixture = webhookFixture(2);
      // Every expansion takes a full batch, as under a sustained intake:
      // the worker must still claim.
      let expansions = 0;
      const sustainedIntake = Layer.effect(
        WebhookDeliveryRepository,
        Effect.gen(function* () {
          const real = yield* WebhookDeliveryRepository;
          return WebhookDeliveryRepository.of({
            ...real,
            expand: (now, limit) =>
              Effect.map(real.expand(now, limit), ({ deliveries }) => {
                expansions++;
                return { events: limit, deliveries };
              }),
          });
        }),
      );
      return Effect.gen(function* () {
        const hook = yield* receiver();
        const endpoint = yield* fixture.endpoint(hook.url);
        yield* fixture.message("due while the intake is full");

        yield* Layer.build(
          webhookWorkerLayer.pipe(Layer.provide(sustainedIntake)),
        );

        yield* requestsReach(hook, 1);
        yield* settles(endpoint.id, { status: "delivered", attempts: 1 });
        // The expansion was not given up either.
        const before = expansions;
        yield* eventually(() => assert.isAbove(expansions, before));
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect(
    "keeps delivering to other endpoints while one never answers",
    () => {
      // Four slots: one endpoint may hold one of them.
      const fixture = webhookFixture(2, { config: { webhookConcurrency: 4 } });
      return Effect.gen(function* () {
        const slow = yield* receiver(() => "hang");
        const fast = yield* receiver();
        const stuck = yield* fixture.endpoint(slow.url);
        const healthy = yield* fixture.endpoint(fast.url);
        for (const n of [1, 2, 3, 4, 5, 6])
          yield* fixture.message(`message ${n}`);

        yield* Layer.build(webhookWorkerLayer);

        // Every event reaches the endpoint that answers...
        yield* requestsReach(fast, 6);
        yield* settles(healthy.id, { status: "delivered", attempts: 1 });
        // ...while the one that does not holds a single request.
        assert.lengthOf(slow.requests, 1);
        assert.deepStrictEqual(
          (yield* fixture.deliveries(stuck.id)).map((row) => row.attempts),
          [1, 0, 0, 0, 0, 0],
        );
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  // Review of PR #94 (third round), finding 2: requests in flight were
  // counted by delivery id, so a delivery redelivered while its first
  // request was still open took a second slot under the same key, and the
  // endpoint's bound let a third request through.
  it.effect(
    "counts a redelivered delivery's second request against its endpoint's bound while the first is open",
    () => {
      // Eight slots: an endpoint may hold two of them.
      const fixture = webhookFixture(2, { config: { webhookConcurrency: 8 } });
      return Effect.gen(function* () {
        const slow = yield* receiver(() => "hang");
        const fast = yield* receiver();
        const stuck = yield* fixture.endpoint(slow.url);
        yield* fixture.endpoint(fast.url);
        const deliveries = yield* WebhookDeliveryRepository;
        yield* fixture.message("first");
        yield* Layer.build(webhookWorkerLayer);
        yield* requestsReach(slow, 1);
        yield* requestsReach(fast, 1);

        // Redelivered while its request hangs: sent again under a new claim.
        const [first] = yield* fixture.deliveries(stuck.id);
        yield* deliveries.redeliver(
          fixture.app.id,
          stuck.id,
          Number(first!.id),
          new Date(yield* Clock.currentTimeMillis),
        );
        // Nothing wakes the worker for a redelivery: its next poll finds it.
        yield* fixture.idle;
        yield* TestClock.adjust(1000);
        yield* requestsReach(slow, 2);

        // The endpoint now holds both of its slots: the next event reaches
        // the endpoint that answers, and not the one that does not.
        yield* fixture.message("second");
        yield* fixture.idle;
        yield* TestClock.adjust(1000);
        yield* requestsReach(fast, 2);
        yield* fixture.idle;
        assert.lengthOf(slow.requests, 2);
        assert.deepStrictEqual(
          (yield* fixture.deliveries(stuck.id)).map((row) => row.attempts),
          [1, 0],
        );
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect(
    "holds a disabled endpoint's deliveries, and sends no content once include_content is off",
    () => {
      const fixture = webhookFixture(2);
      return Effect.gen(function* () {
        const hook = yield* receiver();
        const endpoint = yield* fixture.endpoint(hook.url, {
          includeContent: true,
        });
        const endpoints = yield* WebhookEndpointRepository;
        const { claim, deliver } = yield* makeWebhookDelivery;
        yield* fixture.message("recorded with its body");

        yield* endpoints.update(
          fixture.app.id,
          endpoint.id,
          { enabled: false, includeContent: false },
          true,
        );
        assert.lengthOf(yield* claim(SLOTS, []), 0);
        yield* endpoints.update(
          fixture.app.id,
          endpoint.id,
          { enabled: true },
          true,
        );
        const claimed = yield* claim(SLOTS, []);
        assert.lengthOf(claimed, 1);
        yield* deliver(claimed[0]!);

        assert.lengthOf(hook.requests, 1);
        assert.notInclude(hook.requests[0]!.body, "recorded with its body");
        assert.notInclude(hook.requests[0]!.body, '"content"');
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect(
    "names a file Message's attachments only to an endpoint with include_content",
    () => {
      const fixture = webhookFixture(2);
      return Effect.gen(function* () {
        const plain = yield* receiver();
        const full = yield* receiver();
        yield* fixture.endpoint(plain.url);
        yield* fixture.endpoint(full.url, { includeContent: true });
        const channelId = fixture.channels[0]!.id;
        // An upload reserved and copied, as POST .../uploads and the file
        // message's confirmation leave it (upload-reservations.ts).
        const storageKey = `uploads/${fixture.app.id}/${channelId}/${randomUUID()}.pdf`;
        const copyKey = `apps/${fixture.app.id}/${channelId}/${randomUUID()}.pdf`;
        const sql = yield* PgClient.PgClient;
        yield* sql`INSERT INTO upload_reservations
          (storage_key, application_id, channel_id, user_id, file_size, mime_type, expires_at, copies)
          VALUES (${storageKey}, ${fixture.app.id}, ${channelId}, 'user-0', 1234,
            'application/pdf', now() + INTERVAL '1 hour', ARRAY[${copyKey}])`;
        yield* (yield* MessageRepository)
          .insertWithAttachments(
            {
              channelId,
              senderId: "user-0",
              type: "file",
              content: "see attached",
              metadata: {},
              clientMsgId: randomUUID(),
            },
            [{ storageKey, copyKey, fileName: "scan-2026.pdf" }],
            { applicationId: fixture.app.id, userId: "user-0" },
          )
          .pipe(Effect.orDie);
        yield* fixture.dispatch;
        const { claim, deliver } = yield* makeWebhookDelivery;
        for (const delivery of yield* claim(SLOTS, []))
          yield* deliver(delivery);

        assert.deepStrictEqual(
          full.requests[0]!.event.data["message"].attachments.map(
            (file: Record<string, unknown>) => ({ ...file, id: 0 }),
          ),
          [
            {
              id: 0,
              file_name: "scan-2026.pdf",
              mime_type: "application/pdf",
              file_size: 1234,
            },
          ],
        );
        // Where the file is stored is nobody's business but the gateway's.
        assert.notInclude(full.requests[0]!.body, storageKey);
        assert.notInclude(full.requests[0]!.body, copyKey);
        assert.lengthOf(plain.requests, 1);
        assert.notInclude(plain.requests[0]!.body, "scan-2026.pdf");
        assert.notInclude(plain.requests[0]!.body, "see attached");
      }).pipe(Effect.provide(fixture.layer));
    },
  );
});

const PUBLIC: NetworkAddress = { address: "93.184.216.34", family: 4 };

describe("destinations", () => {
  it.effect(
    "refuses at delivery a name that has come to resolve to a loopback, private or metadata address",
    () => {
      const dns = scriptedResolver();
      const fixture = webhookFixture(2, {
        resolver: dns.layer,
        config: {
          webhookAllowPrivateNetworks: false,
          webhookRequireHttps: false,
        },
      });
      return Effect.gen(function* () {
        const hook = yield* receiver();
        const url = `http://hooks.example.test:${hook.port}/hook`;
        const destinations = yield* WebhookDestinations;
        const { claim, deliver } = yield* makeWebhookDelivery;

        // Public when the endpoint is configured.
        dns.answers.set("hooks.example.test", [PUBLIC]);
        yield* destinations.validate(url);
        const endpoint = yield* fixture.endpoint(url);
        yield* fixture.message("rebound");

        const rebound: ReadonlyArray<ReadonlyArray<NetworkAddress>> = [
          [{ address: "127.0.0.1", family: 4 }],
          [{ address: "169.254.169.254", family: 4 }],
          [{ address: "10.1.2.3", family: 4 }],
          [{ address: "::1", family: 6 }],
          [{ address: "::ffff:127.0.0.1", family: 6 }],
          [{ address: "fd00:ec2::254", family: 6 }],
          // One private address among public ones is enough.
          [PUBLIC, { address: "192.168.1.10", family: 4 }],
        ];
        for (const [index, addresses] of rebound.entries()) {
          dns.answers.set("hooks.example.test", addresses);
          const claimed = yield* claim(SLOTS, []);
          assert.lengthOf(claimed, 1, JSON.stringify(addresses));
          yield* deliver(claimed[0]!);
          assert.deepInclude((yield* fixture.deliveries(endpoint.id))[0], {
            status: "pending",
            attempts: index + 1,
            last_error: "destination_refused",
            response_status: null,
          });
          yield* TestClock.adjust(retryDelayMs(index + 1));
        }
        // Nothing was ever sent to the address the name came to point at.
        assert.lengthOf(hook.requests, 0);

        // The same answers are refused when an endpoint is configured.
        const refusal = yield* Effect.flip(destinations.validate(url));
        assert.strictEqual(refusal.problem, "non_public_address");
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect(
    "connects to the address that was checked, without resolving the name again",
    () => {
      const dns = scriptedResolver();
      const fixture = webhookFixture(2, { resolver: dns.layer });
      return Effect.gen(function* () {
        const hook = yield* receiver();
        // A name only the test's resolver knows: a second, real lookup by the
        // HTTP client would find nothing.
        dns.answers.set("hooks.example.test", [
          { address: "127.0.0.1", family: 4 },
        ]);
        const endpoint = yield* fixture.endpoint(
          `http://hooks.example.test:${hook.port}/hook`,
        );
        yield* fixture.message("pinned");
        const { claim, deliver } = yield* makeWebhookDelivery;

        const [claimed] = yield* claim(SLOTS, []);
        yield* deliver(claimed!);

        assert.deepInclude((yield* fixture.deliveries(endpoint.id))[0], {
          status: "delivered",
        });
        assert.strictEqual(
          hook.requests[0]!.headers.host,
          `hooks.example.test:${hook.port}`,
        );
        assert.strictEqual(dns.lookups, 1);
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect("records a name that does not resolve as a failed attempt", () => {
    const dns = scriptedResolver();
    const fixture = webhookFixture(2, { resolver: dns.layer });
    return Effect.gen(function* () {
      const endpoint = yield* fixture.endpoint("http://gone.example.test/hook");
      yield* fixture.message("nowhere");
      const { claim, deliver } = yield* makeWebhookDelivery;
      const [claimed] = yield* claim(SLOTS, []);
      yield* deliver(claimed!);
      assert.deepInclude((yield* fixture.deliveries(endpoint.id))[0], {
        status: "pending",
        last_error: "name_unresolved",
      });
    }).pipe(Effect.provide(fixture.layer));
  });
});

describe("signing secrets", () => {
  const NEXT_KEY = randomBytes(32).toString("hex");
  const rotated = (keys: Record<string, string>) =>
    Redacted.make(compileSigningKeys({ active: "next", keys }));
  const sealedUnderOldKey = compileSigningKeys(TEST_SIGNING_KEYS);

  it.effect(
    "are sealed again under the active signing key while the old key is still configured",
    () => {
      const fixture = webhookFixture(2, {
        config: {
          signingKeys: rotated({ ...TEST_SIGNING_KEYS.keys, next: NEXT_KEY }),
        },
      });
      return Effect.gen(function* () {
        const hook = yield* receiver();
        const endpoint = yield* fixture.endpoint(hook.url, {
          sealedWith: sealedUnderOldKey,
        });
        const endpoints = yield* WebhookEndpointRepository;

        // Deployment-wide: other suites may have left endpoints behind.
        const secrets = yield* makeWebhookSecretRotation;
        assert.isAtLeast((yield* secrets.reseal()).resealed, 1);

        const stored = Option.getOrThrow(
          yield* endpoints.find(fixture.app.id, endpoint.id),
        );
        assert.strictEqual(stored.secret_kid, "next");
        // The old key can go now: the secret opens with the new one alone.
        assert.strictEqual(
          openWebhookSecret(
            compileSigningKeys({ active: "next", keys: { next: NEXT_KEY } }),
            endpoint.id,
            { kid: stored.secret_kid, sealed: stored.secret_sealed },
          ),
          endpoint.secret,
        );
        yield* fixture.message("signed with the same secret");
        const { claim, deliver } = yield* makeWebhookDelivery;
        const [claimed] = yield* claim(SLOTS, []);
        yield* deliver(claimed!);
        assert.isTrue(
          verifiesSignature(
            endpoint.secret,
            hook.requests[0]!.headers["x-kithwire-signature"] as string,
            hook.requests[0]!.body,
            Math.floor((yield* Clock.currentTimeMillis) / 1000),
          ),
        );
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect(
    "that no configured key opens fail the delivery without sending it",
    () => {
      const fixture = webhookFixture(2, {
        config: { signingKeys: rotated({ next: NEXT_KEY }) },
      });
      return Effect.gen(function* () {
        const hook = yield* receiver();
        const endpoint = yield* fixture.endpoint(hook.url, {
          sealedWith: sealedUnderOldKey,
        });
        // Nothing to reseal with: the endpoint keeps its row.
        yield* (yield* makeWebhookSecretRotation).reseal();
        yield* fixture.message("unsigned is unsent");
        const { claim, deliver } = yield* makeWebhookDelivery;
        const [claimed] = yield* claim(SLOTS, []);
        yield* deliver(claimed!);

        assert.deepInclude((yield* fixture.deliveries(endpoint.id))[0], {
          status: "pending",
          last_error: "secret_unavailable",
        });
        assert.lengthOf(hook.requests, 0);
      }).pipe(Effect.provide(fixture.layer));
    },
  );
});
