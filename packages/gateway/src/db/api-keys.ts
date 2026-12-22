import { PgClient } from "@effect/sql-pg";
import { Context, Effect, Layer, type Option, Schema } from "effect";
import { Metrics } from "../observability/metrics";
import {
  type ApiKeyRow,
  apiKeyReadQueries,
  apiKeyWriteQueries,
} from "./api-key-queries";
import { ReadDatabase } from "./postgres-client";
import {
  repositoryCall,
  type UnexpectedDatabaseFailure,
} from "./repository-call";

export { ApiKeyRow } from "./api-key-queries";

// Where a page of keys continues: after the key at (createdUs, id), newest
// first.
export interface ApiKeyPosition {
  readonly createdUs: number;
  readonly id: string;
}

// The only unique keys a write can violate are the active name and the
// secret hash; 256 random bits make the second a name clash in practice.
export class ApiKeyNameTaken extends Schema.TaggedError<ApiKeyNameTaken>()(
  "ApiKeyNameTaken",
  { name: Schema.String },
) {}

export interface NewApiKey {
  readonly applicationId: string;
  readonly name: string;
  readonly grants: ReadonlyArray<string>;
  readonly hash: string;
  readonly prefix: string;
  readonly createdBy: string | null;
  readonly expiresAt: Date | null;
}

export interface ApiKeyChanges {
  readonly name?: string | undefined;
  readonly grants?: ReadonlyArray<string> | undefined;
}

const rejectTakenName =
  (name: string) =>
  <A, R>(self: Effect.Effect<A, UnexpectedDatabaseFailure, R>) =>
    Effect.catchReason(self, "SqlError", "UniqueViolation", () =>
      Effect.fail(new ApiKeyNameTaken({ name })),
    );

const makeReads = Effect.gen(function* () {
  const queries = apiKeyReadQueries(yield* ReadDatabase);
  const call = repositoryCall(yield* Metrics);
  return {
    findUsableByHash: Effect.fn("ApiKeyRepository.findUsableByHash")(
      queries.usableByHash,
      call,
    ),
    find: Effect.fn("ApiKeyRepository.find")(
      (app: string, id: string) => queries.find({ app, id }),
      call,
    ),
    list: Effect.fn("ApiKeyRepository.list")(function* (
      app: string,
      after: ApiKeyPosition | undefined,
      limit: number,
    ) {
      const rows = yield* queries.page({
        app,
        createdUs: after?.createdUs ?? null,
        id: after?.id ?? null,
        fetchLimit: limit + 1,
      });
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        keys: page.map(({ created_us: _, ...key }) => key),
        next:
          rows.length > limit && last !== undefined
            ? { createdUs: last.created_us, id: last.id }
            : undefined,
      };
    }, call),
  };
});

const makeWrites = Effect.gen(function* () {
  const queries = apiKeyWriteQueries(yield* PgClient.PgClient);
  const call = repositoryCall(yield* Metrics);
  return {
    create: Effect.fn("ApiKeyRepository.create")(
      (key: NewApiKey) =>
        queries
          .insert({ ...key, grants: [...key.grants] })
          .pipe(rejectTakenName(key.name)),
      call,
    ),
    update: Effect.fn("ApiKeyRepository.update")(
      (
        app: string,
        id: string,
        changes: ApiKeyChanges,
        withheld: ReadonlyArray<string>,
      ) =>
        queries
          .update({
            app,
            id,
            withheld: [...withheld],
            name: changes.name ?? null,
            grants: changes.grants === undefined ? null : [...changes.grants],
          })
          .pipe(rejectTakenName(changes.name ?? "")),
      call,
    ),
    roll: Effect.fn("ApiKeyRepository.roll")(
      (
        app: string,
        id: string,
        { hash, prefix }: { readonly hash: string; readonly prefix: string },
        withheld: ReadonlyArray<string>,
      ) => queries.roll({ app, id, withheld: [...withheld], hash, prefix }),
      call,
    ),
    revoke: Effect.fn("ApiKeyRepository.revoke")(
      (app: string, id: string, withheld: ReadonlyArray<string>) =>
        queries.revoke({ app, id, withheld: [...withheld] }),
      call,
    ),
    touch: Effect.fn("ApiKeyRepository.touch")(queries.touch, call),
  };
});

// An Application's API keys. Authentication reads by hash on the
// read pool, per request: nothing is cached, so a roll or revocation holds on
// every gateway from its commit.
export class ApiKeyRepository extends Context.Service<
  ApiKeyRepository,
  {
    // The unrevoked key whose secret hashes to `hash`, unless it has expired
    // by the database's clock.
    findUsableByHash(hash: string): Effect.Effect<Option.Option<ApiKeyRow>>;
    // Newest first: up to `limit` keys after `after`, and whether more follow.
    list(
      app: string,
      after: ApiKeyPosition | undefined,
      limit: number,
    ): Effect.Effect<{
      readonly keys: ReadonlyArray<ApiKeyRow>;
      readonly next: ApiKeyPosition | undefined;
    }>;
    create(key: NewApiKey): Effect.Effect<ApiKeyRow, ApiKeyNameTaken>;
    // update, roll and revoke change only an unrevoked key of the Application
    // that holds none of the `withheld` actions, and answer None otherwise.
    update(
      app: string,
      id: string,
      changes: ApiKeyChanges,
      withheld: ReadonlyArray<string>,
    ): Effect.Effect<Option.Option<ApiKeyRow>, ApiKeyNameTaken>;
    // An unrevoked key of the Application.
    find(app: string, id: string): Effect.Effect<Option.Option<ApiKeyRow>>;
    // A new secret in place.
    roll(
      app: string,
      id: string,
      secret: { readonly hash: string; readonly prefix: string },
      withheld: ReadonlyArray<string>,
    ): Effect.Effect<Option.Option<ApiKeyRow>>;
    revoke(
      app: string,
      id: string,
      withheld: ReadonlyArray<string>,
    ): Effect.Effect<Option.Option<ApiKeyRow>>;
    touch(id: string): Effect.Effect<void>;
  }
>()("@kithwire/gateway/db/ApiKeyRepository") {
  static readonly layer = Layer.effect(
    ApiKeyRepository,
    Effect.gen(function* () {
      const reads = yield* makeReads;
      const writes = yield* makeWrites;
      return ApiKeyRepository.of({ ...reads, ...writes });
    }),
  );
}
