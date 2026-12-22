import { assert, it } from "@effect/vitest";
import { PgClient } from "@effect/sql-pg";
import { Effect, Exit, Layer } from "effect";
import { UserProfiles } from "../src/user-profile/user-profiles";
import { deliveryFixture } from "./helpers/delivery-fixture";
import { unprobed } from "./helpers/statement-probe";

it.effect(
  "profile edits without notifications stay fresh and a failed read cannot reuse an earlier profile",
  () => {
    const fixture = deliveryFixture(1, 1, { snapshots: "on" });
    return Effect.gen(function* () {
      const profiles = yield* UserProfiles;
      const sql = yield* PgClient.PgClient;
      const read = profiles.getProfile("user-0", fixture.app.id);
      assert.strictEqual((yield* read).nickname, "user-0");
      yield* unprobed(
        sql`UPDATE users SET nickname = 'Updated', profile_url = 'https://example.com/avatar.png' WHERE application_id = ${fixture.app.id} AND id = 'user-0'`,
      ).pipe(Effect.orDie);
      fixture.clearStatements();
      assert.deepStrictEqual(yield* read, {
        userId: "user-0",
        nickname: "Updated",
        profileUrl: "https://example.com/avatar.png",
      });
      assert.deepStrictEqual(fixture.statements, ["IdentityRepository.user"]);
      assert.isTrue(
        Exit.isFailure(yield* fixture.withoutTable("users", Effect.exit(read))),
      );
    }).pipe(
      Effect.provide(
        UserProfiles.layer.pipe(Layer.provideMerge(fixture.authorization)),
      ),
    );
  },
);
