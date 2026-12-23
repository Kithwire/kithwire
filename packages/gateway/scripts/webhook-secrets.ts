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
import { PushConfigRepository } from "../src/db/push-configs";
import { WebhookEndpointRepository } from "../src/db/webhook-endpoints";
import { Metrics } from "../src/observability/metrics";
import { pushCredentialRotation } from "../src/push/credentials";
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

// One kind of sealed secret: what its rows are called, and what to do about
// the ones that no configured key opens.
interface Kind {
  readonly rows: string;
  readonly effect: string;
  readonly repair: string;
}
const WEBHOOKS: Kind = {
  rows: "endpoint(s)",
  effect: "these endpoints cannot be signed for",
  repair:
    "Some webhook secrets are sealed under a key that is not configured: restore that key, or roll those endpoints' secrets",
};
const PUSH: Kind = {
  rows: "push credential(s)",
  effect: "these Applications cannot send pushes",
  repair:
    "Some push credentials are sealed under a key that is not configured: restore that key, or save those Applications' service accounts again",
};

interface UsedKey {
  readonly kid: string;
  readonly count: number;
  readonly active: boolean;
  readonly configured: boolean;
}

// Prints what one kind is sealed under; the problem it leaves, if any.
const describe = Effect.fnUntraced(function* (
  kind: Kind,
  used: ReadonlyArray<UsedKey>,
  { unrotated, stranded }: { unrotated: number; stranded: number },
) {
  for (const key of used)
    yield* Console.log(
      `key ${key.kid}: ${key.count} ${kind.rows}, ${key.active ? "active" : key.configured ? "configured, still needed" : `NOT CONFIGURED: ${kind.effect}`}`,
    );
  yield* Console.log(
    `not sealed under the active key: ${unrotated} ${kind.rows} (of which no configured key opens: ${stranded})`,
  );
  if (unrotated === 0) return undefined;
  return stranded === unrotated
    ? kind.repair
    : "A signing key other than the active one is still needed: run again with --reseal before retiring it";
});

// Which session signing keys the deployment's webhook signing secrets and
// Firebase credentials are sealed under, as this configuration sees them
// (docs/webhooks.md, "Webhook secrets"). A key can be retired from
// SESSION_SIGNING_KEYS when nothing is sealed under it: the command succeeds
// only when everything is sealed under the active key. It prints key ids and
// counts, never a secret.
const check = Effect.gen(function* () {
  const webhooks = webhookSecretRotation(
    keys,
    yield* WebhookEndpointRepository,
  );
  const push = pushCredentialRotation(keys, yield* PushConfigRepository);
  if (values.reseal === true) {
    const endpoints = yield* webhooks.reseal();
    const credentials = yield* push.reseal();
    yield* Console.log(
      `resealed under the active key: ${endpoints.resealed} ${WEBHOOKS.rows}, ${credentials.resealed} ${PUSH.rows}`,
    );
  }
  yield* Console.log(`active signing key: ${keys.active}`);
  const endpoints = yield* webhooks.report();
  const credentials = yield* push.report();
  const problems = [
    yield* describe(
      WEBHOOKS,
      endpoints.keys.map((key) => ({ ...key, count: key.endpoints })),
      endpoints,
    ),
    yield* describe(
      PUSH,
      credentials.keys.map((key) => ({ ...key, count: key.secrets })),
      credentials,
    ),
  ].filter((problem) => problem !== undefined);
  if (problems.length > 0)
    return yield* Effect.fail(new Error([...new Set(problems)].join(". ")));
  yield* Console.log("Every other signing key can be retired.");
});

const database = PgClient.layer({
  url: Redacted.make(databaseUrl),
  types: makeGatewayTypes(),
});

NodeRuntime.runMain(
  check.pipe(
    Effect.provide(
      Layer.mergeAll(
        WebhookEndpointRepository.layer,
        PushConfigRepository.layer,
      ).pipe(
        Layer.provide(Layer.effect(ReadDatabase, PgClient.PgClient)),
        Layer.provideMerge(Layer.mergeAll(database, Metrics.layer)),
      ),
    ),
  ),
);
