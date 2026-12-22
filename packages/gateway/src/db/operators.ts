import { PgClient } from "@effect/sql-pg";
import { Context, Effect, Layer, Option, Schema } from "effect";
import type { OperatorRole } from "../auth/admin-actions";
import { SET_PASSWORD_TTL_SECONDS } from "../auth/operators/operator-auth-options";
import type { SetPasswordToken } from "../auth/operators/set-password-token";
import { Metrics } from "../observability/metrics";
import {
  type OperatorRow,
  operatorReadQueries,
  operatorWriteQueries,
} from "./operator-queries";
import { ReadDatabase } from "./postgres-client";
import { repositoryCall } from "./repository-call";

export { OperatorRoleRow, OperatorRow } from "./operator-queries";

export interface OperatorRoleGrant {
  readonly application_id: string;
  readonly role: OperatorRole;
  readonly content_read: boolean;
}

export interface NewOperator {
  readonly email: string;
  readonly name: string;
  readonly roles: ReadonlyArray<OperatorRoleGrant>;
}

export interface OperatorChanges {
  // Replaces every role when given.
  readonly roles?: ReadonlyArray<OperatorRoleGrant> | undefined;
  readonly disabled?: boolean | undefined;
}

export interface OperatorPosition {
  readonly createdUs: number;
  readonly id: string;
}

export class OperatorEmailTaken extends Schema.TaggedError<OperatorEmailTaken>()(
  "OperatorEmailTaken",
  {},
) {}

// A role names an Application that does not exist.
export class UnknownApplication extends Schema.TaggedError<UnknownApplication>()(
  "UnknownApplication",
  {},
) {}

// The change would leave the deployment without an enabled owner.
export class LastActiveOwner extends Schema.TaggedError<LastActiveOwner>()(
  "LastActiveOwner",
  {},
) {}

// Operators and their roles, in Kithwire's own transactions: Better
// Auth only signs them in and consumes their set-password tokens.
export class OperatorRepository extends Context.Service<
  OperatorRepository,
  {
    // On the read pool: the Operator, its owner flag and roles in one query.
    find(id: string): Effect.Effect<Option.Option<OperatorRow>>;
    // Newest first: up to `limit` Operators after `after`.
    list(
      after: OperatorPosition | undefined,
      limit: number,
    ): Effect.Effect<{
      readonly operators: ReadonlyArray<OperatorRow>;
      readonly next: OperatorPosition | undefined;
    }>;
    // A new Operator without a password, its roles and a set-password token.
    create(
      operator: NewOperator,
      token: SetPasswordToken,
    ): Effect.Effect<OperatorRow, OperatorEmailTaken | UnknownApplication>;
    // None when no such Operator exists. Disabling also ends its Console
    // sessions and set-password links.
    update(
      id: string,
      changes: OperatorChanges,
    ): Effect.Effect<
      Option.Option<OperatorRow>,
      UnknownApplication | LastActiveOwner
    >;
    // Stores a set-password token for the Operator, replacing any earlier
    // one (every token store does: one link is outstanding at a time); false
    // when no such Operator exists.
    issueToken(id: string, token: SetPasswordToken): Effect.Effect<boolean>;
    // The same by email (`pnpm operator:reset-password`): the Operator's id.
    issueTokenByEmail(
      email: string,
      token: SetPasswordToken,
    ): Effect.Effect<Option.Option<string>>;
    // When no owner exists, makes `email` the owner (creating the Operator
    // without a password): true. False when an owner exists. Serialized
    // across gateways by an advisory lock. No set-password token is made
    // here: startup has nowhere private to show one, so
    // `operator:reset-password` issues it to the terminal that asks.
    bootstrapOwner(email: string): Effect.Effect<boolean>;
    // The emails of the enabled owners who have never set a password.
    ownersWithoutPassword(): Effect.Effect<ReadonlyArray<string>>;
  }
>()("@kithwire/gateway/db/OperatorRepository") {
  static readonly layer = Layer.effect(
    OperatorRepository,
    Effect.gen(function* () {
      const reads = yield* makeReads;
      const management = yield* makeManagement;
      const tokens = yield* makeTokens;
      return OperatorRepository.of({ ...reads, ...management, ...tokens });
    }),
  );
}

const makeReads = Effect.gen(function* () {
  const queries = operatorReadQueries(yield* ReadDatabase);
  const call = repositoryCall(yield* Metrics);
  return {
    find: Effect.fn("OperatorRepository.find")(queries.find, call),
    list: Effect.fn("OperatorRepository.list")(function* (
      after: OperatorPosition | undefined,
      limit: number,
    ) {
      const rows = yield* queries.page({
        createdUs: after?.createdUs ?? null,
        id: after?.id ?? null,
        fetchLimit: limit + 1,
      });
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        operators: page.map(({ created_us: _, ...operator }) => operator),
        next:
          rows.length > limit && last !== undefined
            ? { createdUs: last.created_us, id: last.id }
            : undefined,
      };
    }, call),
  };
});

// What the write methods share: the write client, its queries and the
// steps they compose inside their transactions.
const makeWriteSteps = Effect.gen(function* () {
  const sql = yield* PgClient.PgClient;
  const queries = operatorWriteQueries(sql);
  const call = repositoryCall(yield* Metrics);

  const storeToken = (id: string, token: SetPasswordToken) =>
    queries.replaceToken({
      id,
      identifier: token.identifier,
      ttlSeconds: SET_PASSWORD_TTL_SECONDS,
    });

  // Replaces the Operator's roles; fails, rolling back, on an unknown
  // Application.
  const replaceRoles = Effect.fnUntraced(function* (
    id: string,
    roles: ReadonlyArray<OperatorRoleGrant>,
  ) {
    yield* queries.clearRoles(id);
    if (roles.length === 0) return;
    const { inserted } = yield* queries.insertRoles({ id, roles });
    if (inserted !== roles.length) return yield* new UnknownApplication();
  });

  // Read back on the write connection, inside the transaction.
  const reread = (id: string) =>
    queries.find(id).pipe(Effect.flatMap(Effect.fromOption));

  return { sql, queries, call, storeToken, replaceRoles, reread };
});

const makeManagement = Effect.gen(function* () {
  const { sql, queries, call, storeToken, replaceRoles, reread } =
    yield* makeWriteSteps;

  // Disabling also ends the Operator's Console sessions and links, and is
  // refused when it would leave no enabled owner. Runs under the ownership
  // lock, so two owners cannot disable each other at once.
  const changeDisabled = Effect.fnUntraced(function* (
    current: {
      readonly id: string;
      readonly is_owner: boolean;
      readonly disabled: boolean;
    },
    disabled: boolean,
  ) {
    const lastOwner =
      disabled &&
      current.is_owner &&
      !current.disabled &&
      (yield* queries.otherActiveOwners(current.id)).length === 0;
    if (lastOwner) return yield* new LastActiveOwner();
    yield* queries.setDisabled({ id: current.id, disabled });
    if (disabled) yield* queries.revokeAccess(current.id);
  });

  const create = Effect.fn("OperatorRepository.create")(
    (operator: NewOperator, token: SetPasswordToken) =>
      sql.withTransaction(
        Effect.gen(function* () {
          const inserted = yield* queries.insert({
            email: operator.email,
            name: operator.name,
            isOwner: false,
          });
          if (Option.isNone(inserted)) return yield* new OperatorEmailTaken();
          const { id } = inserted.value;
          yield* replaceRoles(id, operator.roles);
          yield* storeToken(id, token);
          return yield* reread(id);
        }),
      ),
    call,
  );

  const update = Effect.fn("OperatorRepository.update")(
    (id: string, { disabled, roles }: OperatorChanges) =>
      sql.withTransaction(
        Effect.gen(function* () {
          yield* queries.lockOwnership(undefined);
          const current = yield* queries.lock(id);
          if (Option.isNone(current)) return Option.none();
          if (disabled !== undefined)
            yield* changeDisabled(current.value, disabled);
          if (roles !== undefined) yield* replaceRoles(id, roles);
          return Option.some(yield* reread(id));
        }),
      ),
    call,
  );

  return { create, update };
});

const makeTokens = Effect.gen(function* () {
  const { sql, queries, call, storeToken } = yield* makeWriteSteps;

  const issueToken = Effect.fn("OperatorRepository.issueToken")(
    (id: string, token: SetPasswordToken) =>
      sql.withTransaction(
        Effect.gen(function* () {
          if (Option.isNone(yield* queries.lock(id))) return false;
          yield* storeToken(id, token);
          return true;
        }),
      ),
    call,
  );

  const issueTokenByEmail = Effect.fn("OperatorRepository.issueTokenByEmail")(
    (email: string, token: SetPasswordToken) =>
      sql.withTransaction(
        Effect.gen(function* () {
          const found = yield* queries.idByEmail(email.toLowerCase());
          if (Option.isNone(found)) return Option.none<string>();
          yield* storeToken(found.value.id, token);
          return Option.some(found.value.id);
        }),
      ),
    call,
  );

  const bootstrapOwner = Effect.fn("OperatorRepository.bootstrapOwner")(
    (email: string) =>
      sql.withTransaction(
        Effect.gen(function* () {
          yield* queries.lockOwnership(undefined);
          if ((yield* queries.hasOwner(undefined)).present) return false;
          yield* queries.promoteOrInsertOwner(email.toLowerCase());
          return true;
        }),
      ),
    call,
  );

  // On the write pool: startup reads it right after its own bootstrap.
  const ownersWithoutPassword = Effect.fn(
    "OperatorRepository.ownersWithoutPassword",
  )(
    () =>
      queries
        .ownersWithoutPassword(undefined)
        .pipe(Effect.map((rows) => rows.map((row) => row.email))),
    call,
  );

  return {
    issueToken,
    issueTokenByEmail,
    bootstrapOwner,
    ownersWithoutPassword,
  };
});
