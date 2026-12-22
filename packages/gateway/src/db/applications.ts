import { PgClient } from "@effect/sql-pg";
import { Context, Effect, Layer, type Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { Metrics } from "../observability/metrics";
import { TimestamptzColumn } from "./columns";
import { ReadDatabase } from "./postgres-client";
import { repositoryCall } from "./repository-call";

// An Application as the Admin API lists it: its settings without the policy.
export const ApplicationSummaryRow = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  session_ttl_seconds: Schema.Int,
  session_max_ttl_seconds: Schema.Int,
  created_at: TimestamptzColumn,
  updated_at: TimestamptzColumn,
});
export type ApplicationSummaryRow = typeof ApplicationSummaryRow.Type;

const ListedApplicationRow = Schema.Struct({
  ...ApplicationSummaryRow.fields,
  created_us: Schema.Int,
});

export interface ApplicationPosition {
  readonly createdUs: number;
  readonly id: string;
}

// The settings an Admin API PATCH changes; absent fields are kept.
export const ApplicationChanges = Schema.Struct({
  name: Schema.optional(Schema.String),
  session_ttl_seconds: Schema.optional(Schema.Int),
  session_max_ttl_seconds: Schema.optional(Schema.Int),
});
export type ApplicationChanges = typeof ApplicationChanges.Type;

// The id is taken by an existing Application.
export class ApplicationIdTaken extends Schema.TaggedError<ApplicationIdTaken>()(
  "ApplicationIdTaken",
  {},
) {}

// The changed session lifetimes break the table's CHECK constraints
// (sql/006): a concurrent change made the request's combination invalid.
export class InvalidSessionLifetimes extends Schema.TaggedError<InvalidSessionLifetimes>()(
  "InvalidSessionLifetimes",
  {},
) {}

const SUMMARY_COLUMNS =
  "id, name, session_ttl_seconds, session_max_ttl_seconds, created_at, updated_at";
const LISTED_COLUMNS =
  "a.id, a.name, a.session_ttl_seconds, a.session_max_ttl_seconds, a.created_at, a.updated_at, (extract(epoch FROM a.created_at) * 1000000)::int8 AS created_us";

const makeList = Effect.gen(function* () {
  const read = yield* ReadDatabase;
  const call = repositoryCall(yield* Metrics);
  const columns = read.literal(LISTED_COLUMNS);
  const page = SqlSchema.findAll({
    Request: Schema.Struct({
      operatorId: Schema.NullOr(Schema.String),
      createdUs: Schema.NullOr(Schema.Int),
      id: Schema.NullOr(Schema.String),
      fetchLimit: Schema.Int,
    }),
    Result: ListedApplicationRow,
    execute: ({ operatorId, createdUs, id, fetchLimit }) => {
      const roles =
        operatorId === null
          ? read.literal("")
          : read`JOIN operator_roles r ON r.application_id = a.id AND r.operator_id = ${operatorId}`;
      const position =
        createdUs === null || id === null
          ? read.literal("")
          : read`WHERE (a.created_at, a.id) < (TIMESTAMPTZ 'epoch' + ${createdUs}::int8 * INTERVAL '1 microsecond', ${id})`;
      return read`SELECT ${columns} FROM applications a ${roles} ${position} ORDER BY a.created_at DESC, a.id DESC LIMIT ${fetchLimit}`;
    },
  });
  return Effect.fn("ApplicationRepository.list")(function* (
    operatorId: string | undefined,
    after: ApplicationPosition | undefined,
    limit: number,
  ) {
    const rows = yield* page({
      operatorId: operatorId ?? null,
      createdUs: after?.createdUs ?? null,
      id: after?.id ?? null,
      fetchLimit: limit + 1,
    });
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return {
      applications: items.map(({ created_us: _, ...row }) => row),
      next:
        rows.length > limit && last !== undefined
          ? { createdUs: last.created_us, id: last.id }
          : undefined,
    };
  }, call);
});

const makeWrites = Effect.gen(function* () {
  const sql = yield* PgClient.PgClient;
  const call = repositoryCall(yield* Metrics);
  const columns = sql.literal(SUMMARY_COLUMNS);
  const insert = SqlSchema.findOne({
    Request: Schema.Struct({ id: Schema.String, name: Schema.String }),
    Result: ApplicationSummaryRow,
    execute: ({ id, name }) =>
      sql`INSERT INTO applications (id, name) VALUES (${id}, ${name}) RETURNING ${columns}`,
  });
  const update = SqlSchema.findOneOption({
    Request: Schema.Struct({ id: Schema.String, changes: ApplicationChanges }),
    Result: ApplicationSummaryRow,
    execute: ({ id, changes }) => {
      const assignments = [
        ...(changes.name === undefined ? [] : [sql`name = ${changes.name}`]),
        ...(changes.session_ttl_seconds === undefined
          ? []
          : [sql`session_ttl_seconds = ${changes.session_ttl_seconds}`]),
        ...(changes.session_max_ttl_seconds === undefined
          ? []
          : [
              sql`session_max_ttl_seconds = ${changes.session_max_ttl_seconds}`,
            ]),
        sql`updated_at = NOW()`,
      ];
      return sql`UPDATE applications SET ${sql.csv(assignments)} WHERE id = ${id} RETURNING ${columns}`;
    },
  });
  return {
    create: Effect.fn("ApplicationRepository.create")(
      (id: string, name: string) => insert({ id, name }),
      (created) =>
        Effect.catchReason(created, "SqlError", "UniqueViolation", () =>
          Effect.fail(new ApplicationIdTaken({})),
        ),
      call,
    ),
    update: Effect.fn("ApplicationRepository.update")(
      (id: string, changes: ApplicationChanges) => update({ id, changes }),
      (updated) =>
        Effect.catchReason(updated, "SqlError", "ConstraintError", () =>
          Effect.fail(new InvalidSessionLifetimes({})),
        ),
      call,
    ),
  };
});

// Applications across the deployment, for the Admin API.
export class ApplicationRepository extends Context.Service<
  ApplicationRepository,
  {
    // Newest first, after `after`: every Application, or only those
    // `operatorId` holds a role on.
    list(
      operatorId: string | undefined,
      after: ApplicationPosition | undefined,
      limit: number,
    ): Effect.Effect<{
      readonly applications: ReadonlyArray<ApplicationSummaryRow>;
      readonly next: ApplicationPosition | undefined;
    }>;
    // A new Application with the default policy and session lifetimes.
    create(
      id: string,
      name: string,
    ): Effect.Effect<ApplicationSummaryRow, ApplicationIdTaken>;
    update(
      id: string,
      changes: ApplicationChanges,
    ): Effect.Effect<
      Option.Option<ApplicationSummaryRow>,
      InvalidSessionLifetimes
    >;
  }
>()("@kithwire/gateway/db/ApplicationRepository") {
  static readonly layer = Layer.effect(
    ApplicationRepository,
    Effect.gen(function* () {
      return ApplicationRepository.of({
        list: yield* makeList,
        ...(yield* makeWrites),
      });
    }),
  );
}
