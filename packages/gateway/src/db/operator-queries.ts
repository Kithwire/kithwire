import type { PgClient } from "@effect/sql-pg";
import { Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { OPERATOR_ROLES } from "../auth/admin-actions";
import { TimestamptzColumn } from "./columns";

export const OperatorRoleRow = Schema.Struct({
  application_id: Schema.String,
  role: Schema.Literals(OPERATOR_ROLES),
  content_read: Schema.Boolean,
});
export type OperatorRoleRow = typeof OperatorRoleRow.Type;

// An Operator as Kithwire reads it: never a password, session or token.
export const OperatorRow = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
  name: Schema.String,
  is_owner: Schema.Boolean,
  disabled_at: Schema.NullOr(TimestamptzColumn),
  created_at: TimestamptzColumn,
  roles: Schema.Array(OperatorRoleRow),
});
export type OperatorRow = typeof OperatorRow.Type;

const ListedOperatorRow = Schema.Struct({
  ...OperatorRow.fields,
  created_us: Schema.Int,
});

// The Operator's columns and its roles, in one row.
const OPERATOR_COLUMNS = `o.id, o.email, o.name, o.is_owner, o.disabled_at, o.created_at,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('application_id', r.application_id, 'role', r.role, 'content_read', r.content_read) ORDER BY r.application_id)
    FROM operator_roles r WHERE r.operator_id = o.id), '[]'::jsonb) AS roles`;

// Reads one Operator with its roles; on either pool.
export const operatorFind = (sql: PgClient.PgClient) =>
  SqlSchema.findOneOption({
    Request: Schema.String,
    Result: OperatorRow,
    execute: (id) =>
      sql`SELECT ${sql.literal(OPERATOR_COLUMNS)} FROM operators o WHERE o.id = ${id}`,
  });

export const operatorReadQueries = (read: PgClient.PgClient) => {
  const columns = read.literal(OPERATOR_COLUMNS);
  return {
    find: operatorFind(read),
    // Newest first, after the given position.
    page: SqlSchema.findAll({
      Request: Schema.Struct({
        createdUs: Schema.NullOr(Schema.Int),
        id: Schema.NullOr(Schema.String),
        fetchLimit: Schema.Int,
      }),
      Result: ListedOperatorRow,
      execute: ({ createdUs, id, fetchLimit }) =>
        createdUs === null || id === null
          ? read`SELECT ${columns}, (extract(epoch FROM o.created_at) * 1000000)::int8 AS created_us FROM operators o ORDER BY o.created_at DESC, o.id DESC LIMIT ${fetchLimit}`
          : read`SELECT ${columns}, (extract(epoch FROM o.created_at) * 1000000)::int8 AS created_us FROM operators o WHERE (o.created_at, o.id) < (TIMESTAMPTZ 'epoch' + ${createdUs}::int8 * INTERVAL '1 microsecond', ${id}) ORDER BY o.created_at DESC, o.id DESC LIMIT ${fetchLimit}`,
    }),
  };
};

const RoleGrant = Schema.Struct({
  application_id: Schema.String,
  role: Schema.String,
  content_read: Schema.Boolean,
});

const IdRow = Schema.Struct({ id: Schema.String });

// Deployment ownership: the bootstrap and the last-owner rule.
const ownershipQueries = (sql: PgClient.PgClient) => ({
  hasOwner: SqlSchema.findOne({
    Request: Schema.Void,
    Result: Schema.Struct({ present: Schema.Boolean }),
    execute: () =>
      sql`SELECT EXISTS (SELECT 1 FROM operators WHERE is_owner) AS present`,
  }),
  // Serializes owner bootstraps across gateways for the transaction.
  lockOwnership: SqlSchema.void({
    Request: Schema.Void,
    execute: () =>
      sql`SELECT pg_advisory_xact_lock(hashtext('kithwire.operator_owners'))`,
  }),
  // The bootstrap's: the owner's email may already name an Operator.
  promoteOrInsertOwner: SqlSchema.findOne({
    Request: Schema.String,
    Result: IdRow,
    execute: (email) =>
      sql`INSERT INTO operators (id, name, email, email_verified, is_owner) VALUES (gen_random_uuid()::text, ${email}, ${email}, false, true) ON CONFLICT (email) DO UPDATE SET is_owner = true, disabled_at = NULL, updated_at = NOW() RETURNING id`,
  }),
  // Enabled owners with no credential account: Better Auth writes one, with
  // the password hash, the first time a set-password link is used.
  ownersWithoutPassword: SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Struct({ email: Schema.String }),
    execute: () =>
      sql`SELECT o.email FROM operators o WHERE o.is_owner AND o.disabled_at IS NULL AND NOT EXISTS (SELECT 1 FROM operator_accounts a WHERE a.operator_id = o.id AND a.provider_id = 'credential' AND a.password IS NOT NULL) ORDER BY o.email`,
  }),
  // Active owners other than `id`, locked so two owners cannot disable each
  // other at once.
  otherActiveOwners: SqlSchema.findAll({
    Request: Schema.String,
    Result: IdRow,
    execute: (id) =>
      sql`SELECT id FROM operators WHERE is_owner AND disabled_at IS NULL AND id <> ${id} FOR UPDATE`,
  }),
});

// Operator rows: creation, lookup, locking and disabling.
const operatorQueries = (sql: PgClient.PgClient) => ({
  find: operatorFind(sql),
  insert: SqlSchema.findOneOption({
    Request: Schema.Struct({
      email: Schema.String,
      name: Schema.String,
      isOwner: Schema.Boolean,
    }),
    Result: IdRow,
    execute: ({ email, name, isOwner }) =>
      sql`INSERT INTO operators (id, name, email, email_verified, is_owner) VALUES (gen_random_uuid()::text, ${name}, ${email}, false, ${isOwner}) ON CONFLICT (email) DO NOTHING RETURNING id`,
  }),
  // Locks the Operator's row for the transaction, as `lock` does.
  idByEmail: SqlSchema.findOneOption({
    Request: Schema.String,
    Result: IdRow,
    execute: (email) =>
      sql`SELECT id FROM operators WHERE email = ${email} FOR UPDATE`,
  }),
  // Locks the Operator's row for the transaction.
  lock: SqlSchema.findOneOption({
    Request: Schema.String,
    Result: Schema.Struct({
      id: Schema.String,
      is_owner: Schema.Boolean,
      disabled: Schema.Boolean,
    }),
    execute: (id) =>
      sql`SELECT id, is_owner, disabled_at IS NOT NULL AS disabled FROM operators WHERE id = ${id} FOR UPDATE`,
  }),
  setDisabled: SqlSchema.void({
    Request: Schema.Struct({ id: Schema.String, disabled: Schema.Boolean }),
    execute: ({ id, disabled }) =>
      disabled
        ? sql`UPDATE operators SET disabled_at = COALESCE(disabled_at, NOW()), updated_at = NOW() WHERE id = ${id}`
        : sql`UPDATE operators SET disabled_at = NULL, updated_at = NOW() WHERE id = ${id}`,
  }),
  // A disabled Operator keeps no Console session and no set-password link.
  revokeAccess: SqlSchema.void({
    Request: Schema.String,
    execute: (id) =>
      sql`WITH sessions AS (DELETE FROM operator_sessions WHERE operator_id = ${id}) DELETE FROM operator_verifications WHERE value = ${id}`,
  }),
});

// Roles and set-password tokens.
const grantQueries = (sql: PgClient.PgClient) => ({
  clearRoles: SqlSchema.void({
    Request: Schema.String,
    execute: (id) => sql`DELETE FROM operator_roles WHERE operator_id = ${id}`,
  }),
  // Inserts the grants whose Application exists; answers how many did.
  insertRoles: SqlSchema.findOne({
    Request: Schema.Struct({
      id: Schema.String,
      roles: Schema.Array(RoleGrant),
    }),
    Result: Schema.Struct({ inserted: Schema.Int }),
    execute: ({ id, roles }) =>
      sql`WITH inserted AS (INSERT INTO operator_roles (operator_id, application_id, role, content_read)
        SELECT ${id}, g.application_id, g.role, g.content_read
        FROM jsonb_to_recordset(${sql.json(roles)}) AS g(application_id text, role text, content_read boolean)
        JOIN applications a ON a.id = g.application_id RETURNING 1)
        SELECT count(*)::int8 AS inserted FROM inserted`,
  }),
  // The Operator's only set-password link: any earlier one stops working. Its
  // callers hold the Operator's row lock, so concurrent issues leave one.
  replaceToken: SqlSchema.void({
    Request: Schema.Struct({
      id: Schema.String,
      identifier: Schema.String,
      ttlSeconds: Schema.Int,
    }),
    execute: ({ id, identifier, ttlSeconds }) =>
      sql`WITH earlier AS (DELETE FROM operator_verifications WHERE value = ${id}) INSERT INTO operator_verifications (id, identifier, value, expires_at) VALUES (gen_random_uuid()::text, ${identifier}, ${id}, NOW() + ${ttlSeconds}::int8 * INTERVAL '1 second')`,
  }),
});

// Writes; the repository runs them in its transactions.
export const operatorWriteQueries = (sql: PgClient.PgClient) => ({
  ...ownershipQueries(sql),
  ...operatorQueries(sql),
  ...grantQueries(sql),
});
