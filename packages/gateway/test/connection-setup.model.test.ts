import { beforeAll, layer } from "@effect/vitest";
import { fuzzParameters, fuzzTimeout } from "@kithwire/chat-core/testing";
import { Effect, Layer } from "effect";
import fc from "fast-check";
import { ConnectionSlots } from "../src/ws/connection-slots";
import { exerciseRefusal } from "./helpers/record-refusal";
import { createFixturePool, resetDatabase } from "./helpers/database";
import { recordServices } from "./helpers/record-services";
import { generateTestJWT } from "./helpers/jwt";
import { exerciseSetup, SETUP_STEPS } from "./helpers/record-setup-model";

let token: string;
beforeAll(async () => {
  await resetDatabase();
  token = await generateTestJWT("record-model");
  const pool = createFixturePool();
  try {
    const { rows } = await pool.query(
      "INSERT INTO channels (type, application_id) VALUES ('pair', 'default') RETURNING id",
    );
    await pool.query(
      "INSERT INTO channel_participants (channel_id, application_id, user_id, role) VALUES ($1,'default','record-model','member')",
      [rows[0].id],
    );
  } finally {
    await pool.end();
  }
});

layer(recordServices, { timeout: "30 seconds", excludeTestServices: true })(
  "record setup interruption model",
  (it) => {
    for (const reason of ["auth", "slots", "shutdown"] as const)
      it.effect(`releases setup ownership after ${reason} refusal`, () =>
        exerciseRefusal(token, reason).pipe(
          Effect.provide(Layer.fresh(ConnectionSlots.layer)),
        ),
      );
    it.effect(
      "peer close during authentication needs no duplicate close to release ownership",
      () => exerciseSetup(token, "authentication", "peer", 0),
    );
    for (const step of SETUP_STEPS)
      it.effect(`releases partial ownership when interrupted at ${step}`, () =>
        exerciseSetup(token, step, "interrupt", 2),
      );

    it.effect(
      "returns every acquired resource to baseline for setup interleavings",
      () =>
        Effect.gen(function* () {
          const context =
            yield* Effect.context<
              Effect.Services<ReturnType<typeof exerciseSetup>>
            >();
          const run = Effect.runPromiseWith(context);
          yield* Effect.promise(() =>
            fc.assert(
              fc.asyncProperty(
                fc.constantFrom(...SETUP_STEPS),
                fc.constantFrom(
                  "peer" as const,
                  "interrupt" as const,
                  "failure" as const,
                  "complete" as const,
                ),
                fc.integer({ min: 0, max: 4 }),
                (step, end, repeats) =>
                  run(exerciseSetup(token, step, end, repeats)),
              ),
              fuzzParameters(100),
            ),
          );
        }),
      fuzzTimeout(),
    );
  },
);
