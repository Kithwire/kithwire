import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
// Subpath import: the package root also loads its Redis client.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { PgClient } from "@effect/sql-pg";
import dotenv from "dotenv";
import { Console, Effect, Layer, Redacted } from "effect";
import { compileSigningKeys } from "../src/auth/keys";
import { makeGatewayTypes } from "../src/db/pg-codecs";
import { ReadDatabase } from "../src/db/postgres-client";
import { WebhookEndpointRepository } from "../src/db/webhook-endpoints";
import { Metrics } from "../src/observability/metrics";
import { webhookSecretRotation } from "../src/webhooks/secret-rotation";
import { parseSigningKeys } from "./auth-decoders";

dotenv.config({
  path: fileURLToPath(new URL("../../../.env", import.meta.url)),
  quiet: true,
});
const USAGE =
  "Usage: webhooks:secrets [--reseal]; DATABASE_URL and SESSION_SIGNING_KEYS are required";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    // Seal under the active key what a configured key opens, then report.
    reseal: { type: "boolean" },
  },
});
const databaseUrl = process.env["DATABASE_URL"];
const signingKeys = process.env["SESSION_SIGNING_KEYS"];
if (positionals.length > 0 || !databaseUrl || !signingKeys)
  throw new Error(USAGE);
const keys = compileSigningKeys(parseSigningKeys(signingKeys));

// Which session signing keys the deployment's webhook signing secrets are
// sealed under, as this configuration sees them (docs/webhooks.md, "Webhook
// secrets"). A key can be retired from SESSION_SIGNING_KEYS when no endpoint
// is sealed under it: the command succeeds only when every endpoint is sealed
// under the active key. It prints key ids and counts, never a secret.
const check = Effect.gen(function* () {
  const rotation = webhookSecretRotation(
    keys,
    yield* WebhookEndpointRepository,
  );
  if (values.reseal === true) {
    const { resealed } = yield* rotation.reseal();
    yield* Console.log(`resealed under the active key: ${resealed}`);
  }
  const report = yield* rotation.report();
  yield* Console.log(`active signing key: ${report.active}`);
  for (const key of report.keys)
    yield* Console.log(
      `key ${key.kid}: ${key.endpoints} endpoint(s), ${key.active ? "active" : key.configured ? "configured, still needed" : "NOT CONFIGURED: these endpoints cannot be signed for"}`,
    );
  yield* Console.log(
    `not sealed under the active key: ${report.unrotated} (of which no configured key opens: ${report.stranded})`,
  );
  if (report.unrotated > 0)
    return yield* Effect.fail(
      new Error(
        report.stranded === report.unrotated
          ? "Some webhook secrets are sealed under a key that is not configured: restore that key, or roll those endpoints' secrets"
          : "A signing key other than the active one is still needed: run again with --reseal before retiring it",
      ),
    );
  yield* Console.log("Every other signing key can be retired.");
});

const database = PgClient.layer({
  url: Redacted.make(databaseUrl),
  types: makeGatewayTypes(),
});

NodeRuntime.runMain(
  check.pipe(
    Effect.provide(
      WebhookEndpointRepository.layer.pipe(
        Layer.provide(Layer.effect(ReadDatabase, PgClient.PgClient)),
        Layer.provideMerge(Layer.mergeAll(database, Metrics.layer)),
      ),
    ),
  ),
);
