import { assert, beforeAll, layer } from "@effect/vitest";
import { Effect, Option } from "effect";
import { TestClock } from "effect/testing";
import { SqlClient } from "effect/sql";
import { ApiKeyUsage } from "../src/auth/api-key-usage";
import { generateApiKeySecret } from "../src/auth/api-key-secret";
import { ApiKeyRepository } from "../src/db/api-keys";
import { servicesLayer } from "../src/gateway-layer";
import { resetDatabase } from "./helpers/database";
import { captureLogs } from "./helpers/effect-logs";
import { testConfig } from "./helpers/gateway";

beforeAll(resetDatabase);

const createKey = (name: string) =>
  Effect.gen(function* () {
    const secret = generateApiKeySecret();
    return yield* (yield* ApiKeyRepository).create({
      applicationId: "default",
      name,
      grants: ["application.read"],
      hash: secret.hash,
      prefix: secret.prefix,
      createdBy: null,
      expiresAt: null,
    });
  });

const lastUsed = (id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      last_used_at: Date | null;
    }>`SELECT last_used_at FROM api_keys WHERE id = ${id}`;
    return Option.fromNullishOr(rows[0]?.last_used_at);
  });

const forget = (id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE api_keys SET last_used_at = NULL WHERE id = ${id}`;
  });

layer(servicesLayer(testConfig()), { timeout: "30 seconds" })(
  "API key last use",
  (it) => {
    it.effect("is written at most once a minute per key, off the request", () =>
      Effect.gen(function* () {
        const usage = yield* ApiKeyUsage;
        const key = yield* createKey("usage-throttled");
        const other = yield* createKey("usage-other");

        yield* usage.record(key.id);
        yield* usage.settled;
        assert.isTrue(Option.isSome(yield* lastUsed(key.id)));

        // Within the minute: no further write for this key, but another
        // key is still written.
        yield* forget(key.id);
        yield* TestClock.adjust("59 seconds");
        yield* usage.record(key.id);
        yield* usage.record(other.id);
        yield* usage.settled;
        assert.isTrue(Option.isNone(yield* lastUsed(key.id)));
        assert.isTrue(Option.isSome(yield* lastUsed(other.id)));

        yield* TestClock.adjust("1 second");
        yield* usage.record(key.id);
        yield* usage.settled;
        assert.isTrue(Option.isSome(yield* lastUsed(key.id)));
      }),
    );

    it.effect(
      "logs a failed write without failing the caller, and retries it with the key's next request",
      () => {
        const logs = captureLogs();
        const failures = () =>
          logs.entries.filter(
            (entry) =>
              entry.message === "API key last use write failed" && entry.cause,
          ).length;
        return Effect.gen(function* () {
          const usage = yield* ApiKeyUsage;
          // Postgres refuses a malformed id; record itself still succeeds.
          yield* usage.record("not-a-uuid");
          yield* usage.settled;
          assert.strictEqual(failures(), 1);
          // Within the minute, but the failed write marked nothing.
          yield* usage.record("not-a-uuid");
          yield* usage.settled;
          assert.strictEqual(failures(), 2);
        }).pipe(Effect.provide(logs.layer));
      },
    );

    it.effect(
      "stays bounded when more keys than it remembers are used within a minute, forgetting the oldest",
      () =>
        Effect.gen(function* () {
          const usage = yield* ApiKeyUsage;
          const [first, second, third] = [
            yield* createKey("bounded-1"),
            yield* createKey("bounded-2"),
            yield* createKey("bounded-3"),
          ];
          for (const key of [first, second, third]) {
            yield* usage.record(key.id);
            yield* usage.settled;
            yield* forget(key.id);
          }
          // Remembering two, the third key's write forgot the first.
          yield* usage.record(first.id);
          yield* usage.record(third.id);
          yield* usage.settled;
          assert.isTrue(Option.isSome(yield* lastUsed(first.id)));
          assert.isTrue(Option.isNone(yield* lastUsed(third.id)));
        }).pipe(Effect.provide(ApiKeyUsage.layerWith(2))),
    );
  },
);
