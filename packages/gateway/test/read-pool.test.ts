import { PgClient } from "@effect/sql-pg";
import { it, expect } from "@effect/vitest";
import { Deferred, Effect, Fiber, Option } from "effect";
import { ChannelRepository } from "../src/db/channels";
import { MessageRepository } from "../src/db/messages";
import { IdentityRepository } from "../src/db/identities";
import { SessionRepository } from "../src/db/sessions";
import { servicesLayer } from "../src/gateway-layer";
import { testConfig } from "./helpers/gateway";

it.live(
  "authorization, profiles, history and search progress while every write connection is reserved",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sql = yield* PgClient.PgClient;
        const held = yield* Deferred.make<void>();
        const writer = yield* Effect.scoped(
          Effect.gen(function* () {
            yield* sql.reserve;
            yield* Deferred.succeed(held, undefined);
            yield* Effect.never;
          }),
        ).pipe(Effect.forkScoped);
        yield* Deferred.await(held);
        const channels = yield* ChannelRepository;
        const messages = yield* MessageRepository;
        const identities = yield* IdentityRepository;
        const sessions = yield* SessionRepository;
        const channelId = "00000000-0000-4000-8000-000000000000";
        const checks = Effect.gen(function* () {
          expect(Option.isNone(yield* channels.get(channelId))).toBe(true);
          expect(Option.isNone(yield* channels.authorization(channelId))).toBe(
            true,
          );
          expect(
            Option.isNone(yield* identities.user("missing", "missing")),
          ).toBe(true);
          expect(
            (yield* sessions.activePrincipals(
              [
                {
                  applicationId: "missing",
                  userId: "missing",
                  sessionId: channelId,
                  expiresAt: Date.now() + 1000,
                },
              ],
              Date.now(),
            )).size,
          ).toBe(0);
          expect((yield* messages.list(channelId, {})).messages).toEqual([]);
          expect(yield* messages.search(channelId, "missing", 10)).toEqual([]);
        });
        yield* checks.pipe(Effect.timeout("1 second"));
        yield* Fiber.interrupt(writer);
      }),
    ).pipe(
      Effect.provide(
        servicesLayer(testConfig({ dbPoolMax: 1, dbReadPoolMax: 1 })),
      ),
    ),
);
