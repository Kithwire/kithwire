import { fileURLToPath } from "node:url";
// Subpath import: the package root also loads its Redis client.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { PgClient } from "@effect/sql-pg";
import dotenv from "dotenv";
import { Effect, Redacted, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { isApplicationId } from "../src/auth/identifiers";

dotenv.config({
  path: fileURLToPath(new URL("../../../.env", import.meta.url)),
  quiet: true,
});
const [id, name] = process.argv.slice(2);
const databaseUrl = process.env["DATABASE_URL"];
if (!id || !isApplicationId(id) || !name || !databaseUrl)
  throw new Error(
    "Usage: app:create <application-id> <name>; DATABASE_URL is required",
  );

// Creates the application, or confirms one with the same name exists.
const create = Effect.gen(function* () {
  const sql = yield* PgClient.PgClient;
  const storedName = SqlSchema.findOne({
    Request: Schema.String,
    Result: Schema.Struct({ name: Schema.String }),
    execute: (app) => sql`SELECT name FROM applications WHERE id = ${app}`,
  });
  yield* sql`INSERT INTO applications (id,name) VALUES (${id},${name}) ON CONFLICT (id) DO NOTHING`;
  const stored = yield* storedName(id);
  if (stored.name !== name)
    return yield* Effect.fail(
      new Error(`Application ${id} already exists, named ${stored.name}`),
    );
  yield* Effect.log(`Application ${id} (${name}) is ready`);
}).pipe(Effect.provide(PgClient.layer({ url: Redacted.make(databaseUrl) })));

NodeRuntime.runMain(create);
