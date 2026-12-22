import { Context, Effect, Layer, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { Metrics } from "../observability/metrics";
import { TimestamptzColumn } from "./columns";
import { UserRow, type UserStatus } from "./identity-queries";
import {
  keysetPage,
  likePrefix,
  MICROSECONDS_COLUMN,
  type TimePosition,
} from "./keyset-page";
import { ReadDatabase } from "./postgres-client";
import { repositoryCall } from "./repository-call";

// A Session as the Admin API shows it: never its token, which is not stored.
export const SessionRow = Schema.Struct({
  id: Schema.String,
  application_id: Schema.String,
  user_id: Schema.String,
  issued_by: Schema.NullOr(Schema.String),
  created_at: TimestamptzColumn,
  expires_at: TimestamptzColumn,
  revoked_at: Schema.NullOr(TimestamptzColumn),
});
export type SessionRow = typeof SessionRow.Type;

const ListedSessionRow = Schema.Struct({
  ...SessionRow.fields,
  created_us: Schema.Int,
});

export interface UserFilter {
  // A case-insensitive prefix of the id or the nickname.
  readonly q?: string | undefined;
  readonly status?: UserStatus | undefined;
}

const SESSION_COLUMNS = `id, application_id, user_id, issued_by, created_at, expires_at, revoked_at, ${MICROSECONDS_COLUMN("created_at")} AS created_us`;

const makeUserPages = Effect.gen(function* () {
  const read = yield* ReadDatabase;
  const call = repositoryCall(yield* Metrics);
  const page = SqlSchema.findAll({
    Request: Schema.Struct({
      app: Schema.String,
      prefix: Schema.NullOr(Schema.String),
      status: Schema.NullOr(Schema.String),
      after: Schema.NullOr(Schema.String),
      fetchLimit: Schema.Int,
    }),
    Result: UserRow,
    execute: ({ app, prefix, status, after, fetchLimit }) => {
      const where = read.and([
        read`application_id = ${app}`,
        ...(prefix === null
          ? []
          : [
              read`(lower(id) LIKE lower(${prefix}) OR lower(nickname) LIKE lower(${prefix}))`,
            ]),
        ...(status === null ? [] : [read`status = ${status}`]),
        ...(after === null ? [] : [read`id > ${after}`]),
      ]);
      return read`SELECT * FROM users WHERE ${where} ORDER BY id LIMIT ${fetchLimit}`;
    },
  });
  // Ordered by id: the primary key serves every page.
  return Effect.fn("AdminUserRepository.list")(function* (
    app: string,
    filter: UserFilter,
    after: string | undefined,
    limit: number,
  ) {
    const rows = yield* page({
      app,
      prefix: filter.q === undefined ? null : likePrefix(filter.q),
      status: filter.status ?? null,
      after: after ?? null,
      fetchLimit: limit + 1,
    });
    const { items, next } = keysetPage(rows, limit, (user) => user.id);
    return { users: items, next };
  }, call);
});

const makeSessionPages = Effect.gen(function* () {
  const read = yield* ReadDatabase;
  const call = repositoryCall(yield* Metrics);
  const columns = read.literal(SESSION_COLUMNS);
  const page = SqlSchema.findAll({
    Request: Schema.Struct({
      app: Schema.String,
      user: Schema.String,
      createdUs: Schema.NullOr(Schema.Int),
      id: Schema.NullOr(Schema.String),
      fetchLimit: Schema.Int,
    }),
    Result: ListedSessionRow,
    execute: ({ app, user, createdUs, id, fetchLimit }) => {
      const position =
        createdUs === null || id === null
          ? read.literal("")
          : read`AND (created_at, id) < (TIMESTAMPTZ 'epoch' + ${createdUs}::int8 * INTERVAL '1 microsecond', ${id}::uuid)`;
      return read`SELECT ${columns} FROM sessions WHERE application_id = ${app} AND user_id = ${user} ${position} ORDER BY created_at DESC, id DESC LIMIT ${fetchLimit}`;
    },
  });
  // Newest first, revoked and expired ones included.
  return Effect.fn("AdminUserRepository.sessions")(function* (
    app: string,
    user: string,
    after: TimePosition | undefined,
    limit: number,
  ) {
    const rows = yield* page({
      app,
      user,
      createdUs: after?.createdUs ?? null,
      id: after?.id ?? null,
      fetchLimit: limit + 1,
    });
    const { items, next } = keysetPage(rows, limit, (session) => ({
      createdUs: session.created_us,
      id: session.id,
    }));
    return {
      sessions: items.map(({ created_us: _, ...session }) => session),
      next,
    };
  }, call);
});

// An Application's Users and their Sessions as the Admin API lists them, on
// the read pool.
export class AdminUserRepository extends Context.Service<
  AdminUserRepository,
  {
    // Ordered by id, after `after`.
    list(
      app: string,
      filter: UserFilter,
      after: string | undefined,
      limit: number,
    ): Effect.Effect<{
      readonly users: ReadonlyArray<UserRow>;
      readonly next: string | undefined;
    }>;
    sessions(
      app: string,
      user: string,
      after: TimePosition | undefined,
      limit: number,
    ): Effect.Effect<{
      readonly sessions: ReadonlyArray<SessionRow>;
      readonly next: TimePosition | undefined;
    }>;
  }
>()("@kithwire/gateway/db/AdminUserRepository") {
  static readonly layer = Layer.effect(
    AdminUserRepository,
    Effect.gen(function* () {
      return AdminUserRepository.of({
        list: yield* makeUserPages,
        sessions: yield* makeSessionPages,
      });
    }),
  );
}
