import { PgClient } from "@effect/sql-pg";
import { Context, Effect, Layer, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { Metrics } from "../observability/metrics";
import { BigintColumn, JsonbObjectColumn, TimestamptzColumn } from "./columns";
import {
  keysetPage,
  MICROSECONDS_COLUMN,
  type TimePosition,
} from "./keyset-page";
import { ReadDatabase } from "./postgres-client";
import { repositoryCall } from "./repository-call";

export const AuditDecision = Schema.Literals(["allow", "deny"]);
export type AuditDecision = typeof AuditDecision.Type;

// `legacy_service` only labels rows V4 services wrote before migration 013.
export const AuditActorType = Schema.Literals([
  "operator",
  "api_key",
  "legacy_service",
]);
export type AuditActorType = typeof AuditActorType.Type;

// The action a Content read records (spec 2026-10-12-console).
export const CONTENT_READ_ACTION = "messages.read";

// A Content read repeated within this window by the same actor, of the same
// target, adds no row.
export const CONTENT_READ_DEDUPE = "10 minutes";

// One audit_events row. Never a secret, token or request body.
export const AuditEvent = Schema.Struct({
  actorType: AuditActorType,
  actorId: Schema.String,
  applicationId: Schema.NullOr(Schema.String),
  action: Schema.String,
  target: JsonbObjectColumn,
  decision: AuditDecision,
  requestId: Schema.NullOr(Schema.String),
});
export type AuditEvent = typeof AuditEvent.Type;

// A stored row, as the Admin API lists it.
export const AuditEventRow = Schema.Struct({
  id: BigintColumn,
  at: TimestamptzColumn,
  application_id: Schema.NullOr(Schema.String),
  actor_type: AuditActorType,
  actor_id: Schema.NullOr(Schema.String),
  action: Schema.String,
  target: JsonbObjectColumn,
  decision: AuditDecision,
  request_id: Schema.NullOr(Schema.String),
});
export type AuditEventRow = typeof AuditEventRow.Type;

const ListedAuditEventRow = Schema.Struct({
  ...AuditEventRow.fields,
  at_us: Schema.Int,
});

export interface AuditFilter {
  readonly actorType?: AuditActorType | undefined;
  readonly actorId?: string | undefined;
  readonly action?: string | undefined;
  readonly decision?: AuditDecision | undefined;
}

// A Content read: who read what, in which Application.
export const ContentRead = Schema.Struct({
  actorType: AuditActorType,
  actorId: Schema.String,
  applicationId: Schema.String,
  target: JsonbObjectColumn,
  requestId: Schema.NullOr(Schema.String),
});
export type ContentRead = typeof ContentRead.Type;

const COLUMNS = `id, at, application_id, actor_type, actor_id, action, target, decision, request_id, ${MICROSECONDS_COLUMN("at")} AS at_us`;

const ListRequest = Schema.Struct({
  app: Schema.NullOr(Schema.String),
  actorType: Schema.NullOr(Schema.String),
  actorId: Schema.NullOr(Schema.String),
  action: Schema.NullOr(Schema.String),
  decision: Schema.NullOr(Schema.String),
  atUs: Schema.NullOr(Schema.Int),
  id: Schema.NullOr(Schema.Int),
  fetchLimit: Schema.Int,
});

// The rows a list request selects: one Application's, or with `app` null the
// deployment's, filtered, and after the cursor's position.
const listConditions = (
  read: PgClient.PgClient,
  request: typeof ListRequest.Type,
) => {
  const { atUs, id } = request;
  const equal = (column: string, value: string | null) =>
    value === null ? [] : [read`${read(column)} = ${value}`];
  return read.and([
    request.app === null
      ? read`application_id IS NULL`
      : read`application_id = ${request.app}`,
    ...equal("actor_type", request.actorType),
    ...equal("actor_id", request.actorId),
    ...equal("action", request.action),
    ...equal("decision", request.decision),
    ...(atUs === null || id === null
      ? []
      : [
          read`(at, id) < (TIMESTAMPTZ 'epoch' + ${atUs}::int8 * INTERVAL '1 microsecond', ${id}::int8)`,
        ]),
  ]);
};

const makeList = Effect.gen(function* () {
  const read = yield* ReadDatabase;
  const call = repositoryCall(yield* Metrics);
  const columns = read.literal(COLUMNS);
  const page = SqlSchema.findAll({
    Request: ListRequest,
    Result: ListedAuditEventRow,
    execute: (request) =>
      read`SELECT ${columns} FROM audit_events WHERE ${listConditions(read, request)} ORDER BY at DESC, id DESC LIMIT ${request.fetchLimit}`,
  });
  return Effect.fn("AdminAuditLog.list")(function* (
    app: string | null,
    filter: AuditFilter,
    after: TimePosition | undefined,
    limit: number,
  ) {
    const rows = yield* page({
      app,
      actorType: filter.actorType ?? null,
      actorId: filter.actorId ?? null,
      action: filter.action ?? null,
      decision: filter.decision ?? null,
      atUs: after?.createdUs ?? null,
      id: after === undefined ? null : Number(after.id),
      fetchLimit: limit + 1,
    });
    const { items, next } = keysetPage(rows, limit, (row) => ({
      createdUs: row.at_us,
      id: String(row.id),
    }));
    return { events: items.map(({ at_us: _, ...row }) => row), next };
  }, call);
});

// The Admin API's durable record of who did what.
export class AdminAuditLog extends Context.Service<
  AdminAuditLog,
  {
    record(event: AuditEvent): Effect.Effect<void>;
    // Records a Content read unless the same actor recorded one of the same
    // target in the same Application within CONTENT_READ_DEDUPE (database
    // clock): one statement, on the write pool. Two concurrent first reads
    // may both write a row; a read is never left without one.
    recordContentRead(read: ContentRead): Effect.Effect<void>;
    // An Application's rows, or with `app` null the deployment's, newest
    // first, on the read pool.
    list(
      app: string | null,
      filter: AuditFilter,
      after: TimePosition | undefined,
      limit: number,
    ): Effect.Effect<{
      readonly events: ReadonlyArray<AuditEventRow>;
      readonly next: TimePosition | undefined;
    }>;
  }
>()("@kithwire/gateway/db/AdminAuditLog") {
  static readonly layer = Layer.effect(
    AdminAuditLog,
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const call = repositoryCall(yield* Metrics);
      const insert = SqlSchema.void({
        Request: AuditEvent,
        execute: (e) =>
          sql`INSERT INTO audit_events (actor_type,actor_id,application_id,action,target,decision,request_id) VALUES (${e.actorType},${e.actorId},${e.applicationId},${e.action},${sql.json(e.target)},${e.decision},${e.requestId})`,
      });
      const insertContentRead = SqlSchema.void({
        Request: ContentRead,
        execute: (r) =>
          sql`INSERT INTO audit_events (actor_type,actor_id,application_id,action,target,decision,request_id)
            SELECT ${r.actorType},${r.actorId},${r.applicationId},${CONTENT_READ_ACTION},${sql.json(r.target)},'allow',${r.requestId}
            WHERE NOT EXISTS (
              SELECT 1 FROM audit_events
              WHERE application_id = ${r.applicationId} AND actor_type = ${r.actorType}
                AND actor_id = ${r.actorId} AND action = ${CONTENT_READ_ACTION}
                AND decision = 'allow' AND target = ${sql.json(r.target)}
                AND at > NOW() - ${CONTENT_READ_DEDUPE}::interval)`,
      });
      return AdminAuditLog.of({
        record: Effect.fn("AdminAuditLog.record")(insert, call),
        recordContentRead: Effect.fn("AdminAuditLog.recordContentRead")(
          insertContentRead,
          call,
        ),
        list: yield* makeList,
      });
    }),
  );
}
