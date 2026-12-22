import { assert, beforeAll, layer } from "@effect/vitest";
import { Effect } from "effect";
import { IdentityRepository } from "../src/db/identities";
import { servicesLayer } from "../src/gateway-layer";
import { UserProfiles } from "../src/user-profile/user-profiles";
import { resetDatabase } from "./helpers/database";
import { testConfig } from "./helpers/gateway";
beforeAll(resetDatabase);
layer(servicesLayer(testConfig()), { excludeTestServices: true })(
  "Kithwire user profiles",
  (it) => {
    it.effect(
      "reads stored profiles and observes updates without a stale external cache",
      () =>
        Effect.gen(function* () {
          const users = yield* IdentityRepository;
          const profiles = yield* UserProfiles;
          yield* users.upsertUser("default", "profile-alice", {
            nickname: "Alice",
            profile_url: "https://example.com/a",
          });
          assert.deepStrictEqual(
            yield* profiles.getProfile("profile-alice", "default"),
            {
              userId: "profile-alice",
              nickname: "Alice",
              profileUrl: "https://example.com/a",
            },
          );
          yield* users.upsertUser("default", "profile-alice", {
            nickname: "Updated",
          });
          assert.strictEqual(
            (yield* profiles.getProfile("profile-alice", "default")).nickname,
            "Updated",
          );
          yield* users.upsertUser("default", "profile-bob", {});
          assert.strictEqual(
            (yield* profiles.getProfile("profile-bob", "default")).nickname,
            "profile-bob",
          );
        }),
    );
  },
);
