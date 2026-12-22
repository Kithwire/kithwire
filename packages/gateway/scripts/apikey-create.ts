import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
// Subpath import: the package root also loads its Redis client.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { PgClient } from "@effect/sql-pg";
import dotenv from "dotenv";
import { Clock, Console, Effect, Layer, Option, Redacted } from "effect";
import { ungrantableActions } from "../src/auth/admin-actions";
import {
  type ApiKeySecret,
  generateApiKeySecret,
} from "../src/auth/api-key-secret";
import { isApplicationId } from "../src/auth/identifiers";
import {
  type ApiKeyPosition,
  ApiKeyRepository,
  type ApiKeyRow,
} from "../src/db/api-keys";
import { makeGatewayTypes } from "../src/db/pg-codecs";
import { ReadDatabase } from "../src/db/postgres-client";
import { Metrics } from "../src/observability/metrics";

dotenv.config({
  path: fileURLToPath(new URL("../../../.env", import.meta.url)),
  quiet: true,
});
const USAGE =
  "Usage: apikey:create <application-id> <name> --grants a,b,c [--expires-at <ISO 8601>] [--roll]; DATABASE_URL is required";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    grants: { type: "string" },
    "expires-at": { type: "string" },
    // Roll the unrevoked key with this name, if there is one, instead of
    // failing: a new secret and these grants, same id, expiry and history.
    roll: { type: "boolean" },
  },
});
const [app, name] = positionals;
const grants = (values.grants ?? "")
  .split(",")
  .map((grant) => grant.trim())
  .filter(Boolean);
const expiresAt =
  values["expires-at"] === undefined ? null : new Date(values["expires-at"]);
const databaseUrl = process.env["DATABASE_URL"];
if (
  !app ||
  !isApplicationId(app) ||
  !name ||
  name.length > 100 ||
  positionals.length !== 2 ||
  !databaseUrl ||
  (expiresAt !== null && Number.isNaN(expiresAt.getTime()))
)
  throw new Error(USAGE);
const refused = ungrantableActions(grants);
if (refused.length > 0)
  throw new Error(`Not grantable to an API key: ${refused.join(", ")}`);

const uniqueGrants = [...new Set(grants)];
const nameTaken = () =>
  new Error(
    `${app} already has an unrevoked API key named ${name} (--roll replaces its secret)`,
  );

// The unrevoked key of the Application with this name, if any.
const findNamed = Effect.gen(function* () {
  const keys = yield* ApiKeyRepository;
  let after: ApiKeyPosition | undefined;
  do {
    const page = yield* keys.list(app, after, 100);
    const key = page.keys.find(
      (key) => key.name === name && key.revoked_at === null,
    );
    if (key !== undefined) return Option.some(key);
    after = page.next;
  } while (after !== undefined);
  return Option.none<ApiKeyRow>();
});

// A new secret and the given grants for an existing key, which keeps its id,
// expiry and audit history; the old secret stops working at once.
const rollKey = Effect.fn(function* (key: ApiKeyRow, secret: ApiKeySecret) {
  const keys = yield* ApiKeyRepository;
  const now = yield* Clock.currentTimeMillis;
  if (expiresAt !== null)
    return yield* Effect.fail(
      new Error("--roll keeps the key's expiry; --expires-at needs a new key"),
    );
  if (key.expires_at !== null && key.expires_at.getTime() <= now)
    return yield* Effect.fail(
      new Error(`API key ${name} of ${app} has expired; revoke it first`),
    );
  // The CLI acts with the database's own authority: nothing is withheld.
  yield* keys
    .update(app, key.id, { grants: uniqueGrants }, [])
    .pipe(Effect.orDie);
  const rolled = yield* keys.roll(app, key.id, secret, []);
  if (Option.isNone(rolled))
    return yield* Effect.fail(
      new Error(`API key ${name} of ${app} was revoked meanwhile`),
    );
  return rolled.value;
});

// Creates the key directly in Postgres, as app:create does (or, with --roll,
// rolls the key with that name), and prints its secret once: it is stored
// only as a hash.
const create = Effect.gen(function* () {
  const keys = yield* ApiKeyRepository;
  const secret = generateApiKeySecret();
  const existing = values.roll ? yield* findNamed : Option.none<ApiKeyRow>();
  const key = Option.isSome(existing)
    ? yield* rollKey(existing.value, secret)
    : yield* keys
        .create({
          applicationId: app,
          name,
          grants: uniqueGrants,
          hash: secret.hash,
          prefix: secret.prefix,
          createdBy: null,
          expiresAt,
        })
        .pipe(
          Effect.catchTag("ApiKeyNameTaken", () => Effect.fail(nameTaken())),
        );
  yield* Effect.log(
    `API key ${key.name} (${key.id}) of ${app} ${Option.isSome(existing) ? "rolled" : "created"}: ${key.grants.join(", ") || "no grants"}. Its secret follows and is not shown again.`,
  );
  yield* Console.log(secret.secret);
});

const database = PgClient.layer({
  url: Redacted.make(databaseUrl),
  types: makeGatewayTypes(),
});

NodeRuntime.runMain(
  create.pipe(
    Effect.provide(
      ApiKeyRepository.layer.pipe(
        Layer.provide(Layer.effect(ReadDatabase, PgClient.PgClient)),
        Layer.provideMerge(Layer.mergeAll(database, Metrics.layer)),
      ),
    ),
  ),
);
