import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
// Subpath import: the package root also loads its Redis client.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { PgClient } from "@effect/sql-pg";
import dotenv from "dotenv";
import { Console, Effect, Layer, Option, Redacted } from "effect";
import { OPERATOR_EMAIL } from "../src/auth/identifiers";
import {
  generateSetPasswordToken,
  setPasswordOrigin,
  setPasswordUrl,
} from "../src/auth/operators/set-password-token";
import { OperatorRepository } from "../src/db/operators";
import { makeGatewayTypes } from "../src/db/pg-codecs";
import { ReadDatabase } from "../src/db/postgres-client";
import { Metrics } from "../src/observability/metrics";

dotenv.config({
  path: fileURLToPath(new URL("../../../.env", import.meta.url)),
  quiet: true,
});
const USAGE =
  "Usage: operator:reset-password <email>; DATABASE_URL is required, CONSOLE_PUBLIC_URL or PORT set the link's origin";

const { positionals } = parseArgs({ allowPositionals: true });
const [email] = positionals;
const databaseUrl = process.env["DATABASE_URL"];
const publicUrl = process.env["CONSOLE_PUBLIC_URL"]?.trim() || undefined;
const port = Number(process.env["PORT"] ?? 3100);
if (
  !email ||
  !OPERATOR_EMAIL.test(email) ||
  positionals.length !== 1 ||
  !databaseUrl ||
  !Number.isInteger(port)
)
  throw new Error(USAGE);
const origin = setPasswordOrigin(
  publicUrl === undefined ? undefined : new URL(publicUrl).origin,
  port,
);

// Stores a fresh single-use set-password token for the Operator directly in
// Postgres, as app:create does, and prints its link (valid 24 hours). Any
// earlier link of the Operator stops working.
const reset = Effect.gen(function* () {
  const operators = yield* OperatorRepository;
  const token = generateSetPasswordToken();
  const id = yield* operators.issueTokenByEmail(email, token);
  if (Option.isNone(id))
    return yield* Effect.fail(new Error(`No Operator has the email ${email}`));
  yield* Effect.log(
    `Set-password link for Operator ${id.value} follows; it works once, within 24 hours.`,
  );
  yield* Console.log(setPasswordUrl(origin, token.token));
});

const database = PgClient.layer({
  url: Redacted.make(databaseUrl),
  types: makeGatewayTypes(),
});

NodeRuntime.runMain(
  reset.pipe(
    Effect.provide(
      OperatorRepository.layer.pipe(
        Layer.provide(Layer.effect(ReadDatabase, PgClient.PgClient)),
        Layer.provideMerge(Layer.mergeAll(database, Metrics.layer)),
      ),
    ),
  ),
);
