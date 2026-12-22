import { assert, beforeAll, layer } from "@effect/vitest";
import { Effect, Option } from "effect";
import { SqlClient } from "effect/sql";
import { generateApiKeySecret } from "../src/auth/api-key-secret";
import { ApiKeyRepository } from "../src/db/api-keys";
import { servicesLayer } from "../src/gateway-layer";
import { resetDatabase } from "./helpers/database";
import { testConfig } from "./helpers/gateway";

beforeAll(resetDatabase);

const createKey = (name: string, grants: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const secret = generateApiKeySecret();
    const key = yield* (yield* ApiKeyRepository).create({
      applicationId: "default",
      name,
      grants,
      hash: secret.hash,
      prefix: secret.prefix,
      createdBy: null,
      expiresAt: null,
    });
    return { key, hash: secret.hash };
  });

layer(servicesLayer(testConfig()), { timeout: "30 seconds" })(
  "API key repository",
  (it) => {
    it.effect(
      "changes, rolls and revokes a key only while it holds none of the withheld actions",
      () =>
        Effect.gen(function* () {
          const keys = yield* ApiKeyRepository;
          const { key } = yield* createKey("guarded", [
            "sessions.issue",
            "users.write",
          ]);
          const withheld = ["sessions.issue"];
          const rolled = generateApiKeySecret();
          assert.isTrue(
            Option.isNone(
              yield* keys.update(
                "default",
                key.id,
                { grants: ["users.write"] },
                withheld,
              ),
            ),
          );
          assert.isTrue(
            Option.isNone(
              yield* keys.roll("default", key.id, rolled, withheld),
            ),
          );
          assert.isTrue(
            Option.isNone(yield* keys.revoke("default", key.id, withheld)),
          );
          const unchanged = yield* keys.find("default", key.id);
          assert.deepStrictEqual(
            Option.map(unchanged, (row) => row.grants),
            Option.some(["sessions.issue", "users.write"]),
          );
          // Withholding only actions it does not hold, the key changes.
          assert.isTrue(
            Option.isSome(
              yield* keys.update("default", key.id, { name: "renamed" }, [
                "messages.read",
              ]),
            ),
          );
          assert.isTrue(
            Option.isSome(yield* keys.revoke("default", key.id, [])),
          );
        }),
    );

    it.effect(
      "finds a key by its hash only while unrevoked and unexpired by the database's clock",
      () =>
        Effect.gen(function* () {
          const keys = yield* ApiKeyRepository;
          const sql = yield* SqlClient.SqlClient;
          const { key, hash } = yield* createKey("expiring", ["users.read"]);
          assert.isTrue(Option.isSome(yield* keys.findUsableByHash(hash)));
          yield* sql`UPDATE api_keys SET expires_at = NOW() + INTERVAL '1 minute' WHERE id = ${key.id}`;
          assert.isTrue(Option.isSome(yield* keys.findUsableByHash(hash)));
          yield* sql`UPDATE api_keys SET expires_at = NOW() - INTERVAL '1 millisecond' WHERE id = ${key.id}`;
          assert.isTrue(Option.isNone(yield* keys.findUsableByHash(hash)));
          yield* sql`UPDATE api_keys SET expires_at = NULL, revoked_at = NOW() WHERE id = ${key.id}`;
          assert.isTrue(Option.isNone(yield* keys.findUsableByHash(hash)));
        }),
    );
  },
);
