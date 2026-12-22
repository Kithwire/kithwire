import { assert, describe, it } from "@effect/vitest";
import { PgClient } from "@effect/sql-pg";
import { Deferred, Effect, Fiber } from "effect";
import {
  WebhookEndpointRepository,
  type WebhookEndpointChanges,
} from "../src/db/webhook-endpoints";
import { makeWebhookDelivery } from "../src/webhooks/delivery";
import { receiver, webhookFixture } from "./helpers/webhook-fixture";

// The subscription boundary: an endpoint is owed the events whose
// recording saw it enabled and subscribed to their type, and their content
// when that recording saw it taking content. A Message's event is recorded by
// the outbox dispatch that follows its commit; the tests here record it, then
// change the endpoint, then expand.

const SLOTS = 16;

const sendAll = Effect.gen(function* () {
  const { claim, deliver } = yield* makeWebhookDelivery;
  for (const delivery of yield* claim(SLOTS, [])) yield* deliver(delivery);
});

describe("an endpoint is not sent", () => {
  it.effect("a Message recorded while it was disabled", () => {
    const fixture = webhookFixture(2);
    return Effect.gen(function* () {
      const hook = yield* receiver();
      const endpoint = yield* fixture.endpoint(hook.url, {
        enabled: false,
        includeContent: true,
      });
      const endpoints = yield* WebhookEndpointRepository;

      yield* fixture.commit("sent while disabled");
      yield* fixture.record;
      yield* endpoints.update(
        fixture.app.id,
        endpoint.id,
        { enabled: true },
        true,
      );
      yield* fixture.expand;
      assert.lengthOf(yield* fixture.deliveries(endpoint.id), 0);

      yield* fixture.message("sent while enabled");
      yield* sendAll;
      assert.lengthOf(hook.requests, 1);
      assert.include(hook.requests[0]!.body, "sent while enabled");
    }).pipe(Effect.provide(fixture.layer));
  });

  it.effect("a Message recorded before it existed", () => {
    const fixture = webhookFixture(2);
    return Effect.gen(function* () {
      const hook = yield* receiver();
      yield* fixture.endpoint("http://127.0.0.1:9/already");
      yield* fixture.commit("before the endpoint");
      yield* fixture.record;
      const endpoint = yield* fixture.endpoint(hook.url, {
        includeContent: true,
      });
      yield* fixture.expand;
      assert.lengthOf(yield* fixture.deliveries(endpoint.id), 0);
    }).pipe(Effect.provide(fixture.layer));
  });

  it.effect(
    "an event of a type it subscribed to afterwards, while types it already had keep coming",
    () => {
      const fixture = webhookFixture(2);
      return Effect.gen(function* () {
        const late = yield* receiver();
        const early = yield* receiver();
        const subscribesLate = yield* fixture.endpoint(late.url, {
          events: ["message.deleted"],
        });
        const alreadySubscribed = yield* fixture.endpoint(early.url, {
          events: ["message.new"],
        });
        const endpoints = yield* WebhookEndpointRepository;

        yield* fixture.commit("before the subscription");
        yield* fixture.record;
        for (const endpoint of [subscribesLate, alreadySubscribed])
          yield* endpoints.update(
            fixture.app.id,
            endpoint.id,
            { events: ["message.new", "message.deleted"] },
            true,
          );
        yield* fixture.expand;

        assert.lengthOf(yield* fixture.deliveries(subscribesLate.id), 0);
        // Adding a type does not restart the types it already had.
        assert.lengthOf(yield* fixture.deliveries(alreadySubscribed.id), 1);

        yield* fixture.message("after the subscription");
        assert.lengthOf(yield* fixture.deliveries(subscribesLate.id), 1);
        assert.lengthOf(yield* fixture.deliveries(alreadySubscribed.id), 2);
      }).pipe(Effect.provide(fixture.layer));
    },
  );
});

// A recorded event waits, briefly, for a worker to expand it into deliveries.
// What an endpoint is owed is settled by the boundary then too: these tests
// hold the expansion across the change.
describe("an event recorded and not yet expanded", () => {
  it.effect(
    "is not owed to an endpoint created meanwhile, nor its content to one that turned content on meanwhile",
    () => {
      const fixture = webhookFixture(2);
      return Effect.gen(function* () {
        const endpoints = yield* WebhookEndpointRepository;
        // One endpoint already takes content: the event carries it.
        const reader = yield* fixture.endpoint("http://127.0.0.1:9/reader", {
          includeContent: true,
        });
        const routing = yield* fixture.endpoint("http://127.0.0.1:9/routing");

        yield* fixture.commit("recorded with its body");
        yield* fixture.record;
        const created = yield* fixture.endpoint("http://127.0.0.1:9/new", {
          includeContent: true,
        });
        yield* endpoints.update(
          fixture.app.id,
          routing.id,
          { includeContent: true },
          true,
        );
        yield* fixture.expand;

        assert.lengthOf(yield* fixture.deliveries(created.id), 0);
        const [toReader] = yield* fixture.storedData(reader.id);
        assert.include(toReader, "recorded with its body");
        const stored = yield* fixture.storedData(routing.id);
        assert.lengthOf(stored, 1);
        assert.notInclude(stored[0], "recorded with its body");
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect(
    "is dropped for an endpoint disabled meanwhile, also once that is enabled again",
    () => {
      const fixture = webhookFixture(2);
      return Effect.gen(function* () {
        const hook = yield* receiver();
        const endpoints = yield* WebhookEndpointRepository;
        const endpoint = yield* fixture.endpoint(hook.url);
        const enabled = (value: boolean) =>
          endpoints.update(
            fixture.app.id,
            endpoint.id,
            { enabled: value },
            true,
          );

        yield* fixture.commit("in the instant before the disable");
        yield* fixture.record;
        yield* enabled(false);
        yield* fixture.expand;
        assert.lengthOf(yield* fixture.deliveries(endpoint.id), 0);

        yield* enabled(true);
        yield* fixture.expand;
        yield* sendAll;
        assert.lengthOf(hook.requests, 0);
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  // Review of PR #94 (third round), finding 4: disabled and enabled again
  // before the expansion, the endpoint was still in the event's list and
  // enabled when expanded, so it was sent an event this ADR drops.
  it.effect(
    "is dropped for an endpoint disabled and enabled again before it is expanded",
    () => {
      const fixture = webhookFixture(2);
      return Effect.gen(function* () {
        const hook = yield* receiver();
        const other = yield* receiver();
        const endpoints = yield* WebhookEndpointRepository;
        const endpoint = yield* fixture.endpoint(hook.url);
        const untouched = yield* fixture.endpoint(other.url);
        const enabled = (value: boolean) =>
          endpoints.update(
            fixture.app.id,
            endpoint.id,
            { enabled: value },
            true,
          );

        yield* fixture.commit("in the instant before the pause");
        yield* fixture.record;
        yield* enabled(false);
        yield* enabled(true);
        // Enabling what is enabled already is no new enable.
        yield* endpoints.update(
          fixture.app.id,
          untouched.id,
          { enabled: true },
          true,
        );
        yield* fixture.expand;
        yield* sendAll;

        assert.lengthOf(yield* fixture.deliveries(endpoint.id), 0);
        assert.lengthOf(hook.requests, 0);
        assert.lengthOf(other.requests, 1);

        // Recorded after the enable: owed as usual.
        yield* fixture.commit("after the enable");
        yield* fixture.record;
        yield* fixture.expand;
        yield* sendAll;
        assert.lengthOf(hook.requests, 1);
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect(
    "does not store its content for an endpoint that turned content off meanwhile",
    () => {
      const fixture = webhookFixture(2);
      return Effect.gen(function* () {
        const hook = yield* receiver();
        const endpoints = yield* WebhookEndpointRepository;
        const endpoint = yield* fixture.endpoint(hook.url, {
          includeContent: true,
        });

        yield* fixture.commit("revoked before it was expanded");
        yield* fixture.record;
        yield* endpoints.update(
          fixture.app.id,
          endpoint.id,
          { includeContent: false },
          true,
        );
        yield* fixture.expand;

        const stored = yield* fixture.storedData(endpoint.id);
        assert.lengthOf(stored, 1);
        assert.notInclude(stored[0], "revoked before it was expanded");
        yield* sendAll;
        assert.lengthOf(hook.requests, 1);
        assert.notInclude(
          hook.requests[0]!.body,
          "revoked before it was expanded",
        );
      }).pipe(Effect.provide(fixture.layer));
    },
  );
});

describe("content", () => {
  it.effect(
    "of a Message recorded before include_content was turned on is neither stored nor sent",
    () => {
      const fixture = webhookFixture(2);
      return Effect.gen(function* () {
        const hook = yield* receiver();
        const endpoint = yield* fixture.endpoint(hook.url);
        const endpoints = yield* WebhookEndpointRepository;

        yield* fixture.endpoint("http://127.0.0.1:9/reader", {
          includeContent: true,
        });
        yield* fixture.commit("written before content was on");
        yield* fixture.record;
        yield* endpoints.update(
          fixture.app.id,
          endpoint.id,
          { includeContent: true },
          true,
        );
        yield* fixture.expand;

        // Still its event: routing fields only.
        const stored = yield* fixture.storedData(endpoint.id);
        assert.lengthOf(stored, 1);
        assert.notInclude(stored[0], "written before content was on");
        yield* sendAll;
        assert.lengthOf(hook.requests, 1);
        assert.notInclude(
          hook.requests[0]!.body,
          "written before content was on",
        );
        assert.notInclude(hook.requests[0]!.body, '"content"');

        yield* fixture.message("written after content was on");
        yield* sendAll;
        assert.include(hook.requests[1]!.body, "written after content was on");
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect(
    "recorded before include_content was turned off and on again is not sent",
    () => {
      const fixture = webhookFixture(2);
      return Effect.gen(function* () {
        const hook = yield* receiver();
        const endpoint = yield* fixture.endpoint(hook.url, {
          includeContent: true,
        });
        const endpoints = yield* WebhookEndpointRepository;
        const content = (includeContent: boolean) =>
          endpoints.update(
            fixture.app.id,
            endpoint.id,
            { includeContent },
            true,
          );

        // Recorded with its body, and still waiting when content is revoked.
        yield* fixture.message("from the first grant");
        yield* content(false);
        yield* content(true);
        yield* sendAll;

        assert.lengthOf(hook.requests, 1);
        assert.notInclude(hook.requests[0]!.body, "from the first grant");
      }).pipe(Effect.provide(fixture.layer));
    },
  );
});

// An endpoint change made in a transaction that is still open when an event
// is recorded on another connection, and commits afterwards. Whether the
// endpoint is owed the event follows what the recording could see, not the
// clock reading taken inside the change (which precedes its commit).
const changeCommittedAfterRecording = <R>(
  fixture: ReturnType<typeof webhookFixture>,
  endpointId: string,
  changes: WebhookEndpointChanges,
  meanwhile: Effect.Effect<void, never, R>,
) =>
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const endpoints = yield* WebhookEndpointRepository;
    const changed = yield* Deferred.make<void>();
    const commit = yield* Deferred.make<void>();
    const change = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* endpoints.update(fixture.app.id, endpointId, changes, true);
          yield* Deferred.succeed(changed, undefined);
          yield* Deferred.await(commit);
        }),
      )
      .pipe(Effect.orDie, Effect.forkChild);
    yield* Deferred.await(changed);
    yield* meanwhile;
    yield* Deferred.succeed(commit, undefined);
    yield* Fiber.join(change);
  });

describe("a change still uncommitted when an event is recorded", () => {
  it.effect("does not make an endpoint enabled by it owed the event", () => {
    const fixture = webhookFixture(2);
    return Effect.gen(function* () {
      // Another endpoint wants the type, so the event is recorded.
      yield* fixture.endpoint("http://127.0.0.1:9/already");
      const enabling = yield* fixture.endpoint("http://127.0.0.1:9/enabling", {
        enabled: false,
      });

      yield* changeCommittedAfterRecording(
        fixture,
        enabling.id,
        { enabled: true },
        Effect.andThen(
          fixture.commit("recorded before the enable committed"),
          fixture.record,
        ),
      );
      yield* fixture.expand;

      assert.lengthOf(yield* fixture.deliveries(enabling.id), 0);
      yield* fixture.message("recorded after the enable committed");
      assert.lengthOf(yield* fixture.deliveries(enabling.id), 1);
    }).pipe(Effect.provide(fixture.layer));
  });

  it.effect(
    "does not give an endpoint that turned content on by it the content",
    () => {
      const fixture = webhookFixture(2);
      return Effect.gen(function* () {
        // Another endpoint takes content, so the event carries it.
        yield* fixture.endpoint("http://127.0.0.1:9/reader", {
          includeContent: true,
        });
        const opting = yield* fixture.endpoint("http://127.0.0.1:9/opting");

        yield* changeCommittedAfterRecording(
          fixture,
          opting.id,
          { includeContent: true },
          Effect.andThen(
            fixture.commit("recorded before the opt-in committed"),
            fixture.record,
          ),
        );
        yield* fixture.expand;

        const stored = yield* fixture.storedData(opting.id);
        assert.lengthOf(stored, 1);
        assert.notInclude(stored[0], "recorded before the opt-in committed");
        yield* fixture.message("recorded after the opt-in committed");
        assert.include(
          (yield* fixture.storedData(opting.id))[1],
          "recorded after the opt-in committed",
        );
      }).pipe(Effect.provide(fixture.layer));
    },
  );
});
