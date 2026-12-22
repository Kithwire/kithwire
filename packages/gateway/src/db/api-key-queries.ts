import type { PgClient } from "@effect/sql-pg";
import { Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { TimestamptzColumn } from "./columns";
import { textArray } from "./pg-codecs";

// An api_keys row without its secret_hash, which is only ever compared.
export const ApiKeyRow = Schema.Struct({
  id: Schema.String,
  application_id: Schema.String,
  name: Schema.String,
  prefix: Schema.String,
  // Checked against the catalog when written; read back as stored.
  grants: Schema.Array(Schema.String),
  created_at: TimestamptzColumn,
  created_by: Schema.NullOr(Schema.String),
  expires_at: Schema.NullOr(TimestamptzColumn),
  last_used_at: Schema.NullOr(TimestamptzColumn),
  revoked_at: Schema.NullOr(TimestamptzColumn),
});
export type ApiKeyRow = typeof ApiKeyRow.Type;

// A row of a list, with its position: created_at in whole microseconds since
// the epoch, exact where a Date would round to milliseconds.
const ListedApiKeyRow = Schema.Struct({
  ...ApiKeyRow.fields,
  created_us: Schema.Int,
});

const COLUMNS =
  "id, application_id, name, prefix, grants, created_at, created_by, expires_at, last_used_at, revoked_at";

const KeyRef = Schema.Struct({ app: Schema.String, id: Schema.String });

// A change to a key only while it holds none of the `withheld` catalog
// actions: those its caller lacks. Checked in the statement, so a concurrent
// change of the key's grants cannot slip past the handler's own check. A
// stored grant the catalog no longer has allows nothing and is not compared.
const GuardedKeyRef = Schema.Struct({
  ...KeyRef.fields,
  withheld: Schema.Array(Schema.String),
});

// Reads, on the read pool.
export const apiKeyReadQueries = (read: PgClient.PgClient) => {
  const readColumns = read.literal(COLUMNS);
  return {
    // Only an unrevoked key unexpired by the database's clock, the one
    // revoked_at is written with.
    usableByHash: SqlSchema.findOneOption({
      Request: Schema.String,
      Result: ApiKeyRow,
      execute: (hash) =>
        read`SELECT ${readColumns} FROM api_keys WHERE secret_hash = decode(${hash}, 'hex') AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > NOW())`,
    }),
    page: SqlSchema.findAll({
      Request: Schema.Struct({
        app: Schema.String,
        createdUs: Schema.NullOr(Schema.Int),
        id: Schema.NullOr(Schema.String),
        fetchLimit: Schema.Int,
      }),
      Result: ListedApiKeyRow,
      execute: ({ app, createdUs, id, fetchLimit }) =>
        createdUs === null || id === null
          ? read`SELECT ${readColumns}, (extract(epoch FROM created_at) * 1000000)::int8 AS created_us FROM api_keys WHERE application_id = ${app} ORDER BY created_at DESC, id DESC LIMIT ${fetchLimit}`
          : read`SELECT ${readColumns}, (extract(epoch FROM created_at) * 1000000)::int8 AS created_us FROM api_keys WHERE application_id = ${app} AND (created_at, id) < (TIMESTAMPTZ 'epoch' + ${createdUs}::int8 * INTERVAL '1 microsecond', ${id}::uuid) ORDER BY created_at DESC, id DESC LIMIT ${fetchLimit}`,
    }),
    find: SqlSchema.findOneOption({
      Request: KeyRef,
      Result: ApiKeyRow,
      execute: ({ app, id }) =>
        read`SELECT ${readColumns} FROM api_keys WHERE application_id = ${app} AND id = ${id}::uuid AND revoked_at IS NULL`,
    }),
  };
};

// Writes, returning the row without its hash.
export const apiKeyWriteQueries = (sql: PgClient.PgClient) => {
  const columns = sql.literal(COLUMNS);
  return {
    insert: SqlSchema.findOne({
      Request: Schema.Struct({
        applicationId: Schema.String,
        name: Schema.String,
        grants: Schema.Array(Schema.String),
        hash: Schema.String,
        prefix: Schema.String,
        createdBy: Schema.NullOr(Schema.String),
        expiresAt: Schema.NullOr(Schema.Date),
      }),
      Result: ApiKeyRow,
      execute: (key) =>
        sql`INSERT INTO api_keys (application_id, name, prefix, secret_hash, grants, created_by, expires_at) VALUES (${key.applicationId}, ${key.name}, ${key.prefix}, decode(${key.hash}, 'hex'), ${textArray(key.grants)}, ${key.createdBy}, ${key.expiresAt}) RETURNING ${columns}`,
    }),
    // Only the fields given change; a revoked key is never changed again,
    // nor one holding any of the `withheld` actions (see GuardedKeyRef).
    update: SqlSchema.findOneOption({
      Request: Schema.Struct({
        ...GuardedKeyRef.fields,
        name: Schema.NullOr(Schema.String),
        grants: Schema.NullOr(Schema.Array(Schema.String)),
      }),
      Result: ApiKeyRow,
      execute: ({ app, id, withheld, name, grants }) =>
        sql`UPDATE api_keys SET name = COALESCE(${name}::text, name), grants = COALESCE(${grants === null ? null : textArray(grants)}::text[], grants) WHERE application_id = ${app} AND id = ${id}::uuid AND revoked_at IS NULL AND NOT (grants && ${textArray(withheld)}) RETURNING ${columns}`,
    }),
    roll: SqlSchema.findOneOption({
      Request: Schema.Struct({
        ...GuardedKeyRef.fields,
        hash: Schema.String,
        prefix: Schema.String,
      }),
      Result: ApiKeyRow,
      execute: ({ app, id, withheld, hash, prefix }) =>
        sql`UPDATE api_keys SET secret_hash = decode(${hash}, 'hex'), prefix = ${prefix} WHERE application_id = ${app} AND id = ${id}::uuid AND revoked_at IS NULL AND NOT (grants && ${textArray(withheld)}) RETURNING ${columns}`,
    }),
    revoke: SqlSchema.findOneOption({
      Request: GuardedKeyRef,
      Result: ApiKeyRow,
      execute: ({ app, id, withheld }) =>
        sql`UPDATE api_keys SET revoked_at = NOW() WHERE application_id = ${app} AND id = ${id}::uuid AND revoked_at IS NULL AND NOT (grants && ${textArray(withheld)}) RETURNING ${columns}`,
    }),
    touch: SqlSchema.void({
      Request: Schema.String,
      execute: (id) =>
        sql`UPDATE api_keys SET last_used_at = NOW() WHERE id = ${id}::uuid`,
    }),
  };
};
