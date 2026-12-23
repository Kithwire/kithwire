import { PgClient } from "@effect/sql-pg";
import { Context, Effect, Layer, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { Metrics } from "../observability/metrics";
import { BigintColumn, JsonbObjectColumn, TimestamptzColumn } from "./columns";
import { int8Array, textArray, uuidArray } from "./pg-codecs";
import { ReadDatabase } from "./postgres-client";
import { PushCredentialRow } from "./push-configs";
import { PushPlatform } from "./push-devices";
import { repositoryCall } from "./repository-call";

const RecordedPush = Schema.Struct({
  seq: BigintColumn,
  message_id: BigintColumn,
  recorded_at: TimestamptzColumn,
});

// One device that a recorded Message may be pushed to.
export const PushCandidate = Schema.Struct({
  application_id: Schema.String,
  channel_id: Schema.String,
  message_id: BigintColumn,
  user_id: Schema.String,
  device_id: Schema.String,
});
export type PushCandidate = typeof PushCandidate.Type;

// A push this gateway holds the claim of, with the Message, the device and
// the credentials as they are at the claim.
export const ClaimedPush = Schema.Struct({
  id: BigintColumn,
  // This attempt's number, from 1.
  attempts: Schema.Int,
  // This claim's own name: only its holder settles the push.
  claim_token: Schema.String,
  queued_at: TimestamptzColumn,
  application_id: Schema.String,
  user_id: Schema.String,
  device_id: Schema.String,
  token: Schema.String,
  platform: PushPlatform,
  channel_id: Schema.String,
  channel_metadata: Schema.NullOr(JsonbObjectColumn),
  message_id: BigintColumn,
  sender_id: Schema.String,
  sender_name: Schema.NullOr(Schema.String),
  sender_is_agent: Schema.Boolean,
  type: Schema.String,
  content: Schema.NullOr(Schema.String),
  file_name: Schema.NullOr(Schema.String),
  ...PushCredentialRow.fields,
});
export type ClaimedPush = typeof ClaimedPush.Type;

export interface PushClaim {
  readonly id: number;
  readonly token: string;
}

const Claim = Schema.Struct({ id: BigintColumn, token: Schema.String });
const Count = Schema.Struct({ count: Schema.Int });
// The backlog gauge stops counting here.
const PENDING_COUNT_MAX = 100_000;

// Who a Message `m` still reaches: its members `p` but the sender, active,
// that have not read it and are shown it, on devices `d` whose sign-in is not
// revoked, while the Application's push `c` is on.
const REACHED = `
  JOIN channel_participants p ON p.channel_id = m.channel_id
    AND p.left_at IS NULL AND p.user_id <> m.sender_id
  JOIN users u ON u.application_id = p.application_id AND u.id = p.user_id
    AND u.status = 'active'
  JOIN push_configs c ON c.application_id = p.application_id AND c.enabled
  JOIN push_devices d ON d.application_id = p.application_id AND d.user_id = p.user_id
  JOIN sessions s ON s.id = d.session_id AND s.revoked_at IS NULL
  LEFT JOIN read_receipts r ON r.channel_id = m.channel_id AND r.user_id = p.user_id`;
const UNSEEN = `NOT m.is_deleted AND COALESCE(r.last_read_msg_id, 0) < m.id
  AND wants_push(m.metadata) AND shown_to(m.metadata, p.user_id)`;

const intakeQueries = (sql: PgClient.PgClient) => {
  const reached = sql.literal(REACHED);
  const unseen = sql.literal(UNSEEN);
  return {
    recorded: SqlSchema.findAll({
      Request: Schema.Int,
      Result: RecordedPush,
      execute: (limit) =>
        sql`SELECT seq, message_id, recorded_at FROM push_events ORDER BY seq LIMIT ${limit}`,
    }),
    candidates: SqlSchema.findAll({
      Request: Schema.Array(BigintColumn),
      Result: PushCandidate,
      execute: (ids) =>
        sql`SELECT p.application_id, m.channel_id, m.id AS message_id, p.user_id, d.id AS device_id
          FROM messages m ${reached}
          WHERE m.id = ANY(${int8Array(ids)}) AND ${unseen}
          ORDER BY m.id, d.id`,
    }),
    // The gateway that removes a recorded Message is the one that queues its
    // pushes, so two that read the same one queue them once.
    replace: SqlSchema.findOne({
      Request: Schema.Struct({
        seqs: Schema.Array(BigintColumn),
        chosen: Schema.Array(PushCandidate),
        now: Schema.Date,
      }),
      Result: Count,
      execute: ({ seqs, chosen, now }) =>
        sql`WITH taken AS (
            DELETE FROM push_events e USING (
              SELECT seq FROM push_events WHERE seq = ANY(${int8Array(seqs)})
              ORDER BY seq FOR UPDATE SKIP LOCKED
            ) picked WHERE e.seq = picked.seq
            RETURNING e.message_id
          ), queued AS (
            INSERT INTO push_deliveries (application_id, channel_id, message_id, device_id, next_attempt_at, queued_at)
            SELECT t.app, t.channel, t.message, d.id, ${now}, ${now} FROM unnest(
              ${textArray(chosen.map((c) => c.application_id))},
              ${uuidArray(chosen.map((c) => c.channel_id))},
              ${int8Array(chosen.map((c) => c.message_id))},
              ${uuidArray(chosen.map((c) => c.device_id))}
            ) AS t(app, channel, message, device)
            JOIN taken ON taken.message_id = t.message
            JOIN push_devices d ON d.id = t.device
            RETURNING 1
          ) SELECT count(*)::int AS count FROM queued`,
    }),
    // Due pushes, oldest due first, each claimed by this gateway until
    // `leaseUntil` under a token of its own. One whose reason has gone since
    // it was queued (read, deleted, push turned off, signed out) is passed
    // over, and leaves by age.
    claim: SqlSchema.findAll({
      Request: Schema.Struct({
        now: Schema.Date,
        leaseUntil: Schema.Date,
        limit: Schema.Int,
      }),
      Result: ClaimedPush,
      execute: ({ now, leaseUntil, limit }) =>
        sql`WITH due AS (
            SELECT q.id FROM push_deliveries q
            JOIN messages m ON m.id = q.message_id ${reached}
            WHERE q.next_attempt_at <= ${now} AND d.id = q.device_id AND ${unseen}
            ORDER BY q.next_attempt_at, q.id
            LIMIT ${limit} FOR UPDATE OF q SKIP LOCKED
          ), claimed AS (
            UPDATE push_deliveries q
            SET attempts = q.attempts + 1, next_attempt_at = ${leaseUntil}, claim_token = gen_random_uuid()
            FROM due WHERE q.id = due.id
            RETURNING q.id, q.attempts, q.claim_token, q.queued_at, q.device_id, q.message_id
          )
          SELECT q.id, q.attempts, q.claim_token, q.queued_at,
            d.application_id, d.user_id, d.id AS device_id, d.token, d.platform,
            m.channel_id, ch.metadata AS channel_metadata, m.id AS message_id,
            m.sender_id, sender.nickname AS sender_name,
            COALESCE(sp.metadata->'agent' = 'true'::jsonb, false) AS sender_is_agent,
            m.type, m.content,
            (SELECT a.file_name FROM attachments a WHERE a.message_id = m.id ORDER BY a.id LIMIT 1) AS file_name,
            c.project_id, c.client_email, c.include_content, c.generation, c.credential_kid, c.credential_sealed
          FROM claimed q
          JOIN push_devices d ON d.id = q.device_id
          JOIN push_configs c ON c.application_id = d.application_id
          JOIN messages m ON m.id = q.message_id
          JOIN channels ch ON ch.id = m.channel_id
          LEFT JOIN users sender ON sender.application_id = d.application_id AND sender.id = m.sender_id
          LEFT JOIN channel_participants sp ON sp.channel_id = m.channel_id AND sp.user_id = m.sender_id
          ORDER BY q.id`,
    }),
  };
};

const settleQueries = (sql: PgClient.PgClient) => ({
  finish: SqlSchema.void({
    Request: Claim,
    execute: ({ id, token }) =>
      sql`DELETE FROM push_deliveries WHERE id = ${id} AND claim_token = ${token}::uuid`,
  }),
  retry: SqlSchema.void({
    Request: Schema.Struct({ ...Claim.fields, at: Schema.Date }),
    execute: ({ id, token, at }) =>
      sql`UPDATE push_deliveries SET next_attempt_at = ${at}, claim_token = NULL
        WHERE id = ${id} AND claim_token = ${token}::uuid`,
  }),
  expireDeliveries: SqlSchema.findOne({
    Request: Schema.Struct({ before: Schema.Date, limit: Schema.Int }),
    Result: Count,
    execute: ({ before, limit }) =>
      sql`WITH gone AS (
          DELETE FROM push_deliveries WHERE id IN (
            SELECT id FROM push_deliveries WHERE queued_at < ${before}
            ORDER BY queued_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
          RETURNING 1
        ) SELECT count(*)::int AS count FROM gone`,
  }),
});

const pendingQuery = (read: PgClient.PgClient) =>
  SqlSchema.findOne({
    Request: Schema.Void,
    Result: Count,
    execute: () =>
      read`SELECT count(*)::int AS count FROM (
          SELECT 1 FROM push_deliveries LIMIT ${PENDING_COUNT_MAX}
        ) AS waiting`,
  });

export interface PushExpansion {
  // Recorded Messages read, and the pushes this gateway made of them.
  readonly events: number;
  readonly deliveries: number;
}

// Pushes still owed. The outbox dispatcher records Messages (sql/023);
// `expand` turns them into one row per device, which a push leaves once it is
// settled.
export class PushDeliveryRepository extends Context.Service<
  PushDeliveryRepository,
  {
    // Replaces the oldest recorded Messages with a push for each device that
    // `choose` keeps. One recorded before `before` is dropped: the moment for
    // an alert has passed. One statement replaces them, not a transaction:
    // this runs all the time, and a rollback cannot be interrupted, so on a
    // link that went silent it would keep the gateway from stopping.
    expand(
      request: {
        readonly now: Date;
        readonly before: Date;
        readonly limit: number;
      },
      choose: (
        candidates: ReadonlyArray<PushCandidate>,
      ) => Effect.Effect<ReadonlyArray<PushCandidate>>,
    ): Effect.Effect<PushExpansion>;
    claim(request: {
      readonly now: Date;
      readonly leaseUntil: Date;
      readonly limit: number;
    }): Effect.Effect<ReadonlyArray<ClaimedPush>>;
    // Settled, whether sent or given up on.
    finish(claim: PushClaim): Effect.Effect<void>;
    retry(claim: PushClaim, at: Date): Effect.Effect<void>;
    // One bounded batch of pushes queued before `before`; how many.
    expire(before: Date, limit: number): Effect.Effect<number>;
    pending(): Effect.Effect<number>;
  }
>()("@kithwire/gateway/db/PushDeliveryRepository") {
  static readonly layer = Layer.effect(
    PushDeliveryRepository,
    Effect.gen(function* () {
      const sql = yield* PgClient.PgClient;
      const intake = intakeQueries(sql);
      const settle = settleQueries(sql);
      const pending = pendingQuery(yield* ReadDatabase);
      const call = repositoryCall(yield* Metrics);
      return PushDeliveryRepository.of({
        expand: Effect.fn("PushDeliveryRepository.expand")(
          (
            {
              now,
              before,
              limit,
            }: {
              readonly now: Date;
              readonly before: Date;
              readonly limit: number;
            },
            choose: (
              candidates: ReadonlyArray<PushCandidate>,
            ) => Effect.Effect<ReadonlyArray<PushCandidate>>,
          ) =>
            Effect.gen(function* () {
              const recorded = yield* intake.recorded(limit);
              if (recorded.length === 0) return { events: 0, deliveries: 0 };
              const fresh = recorded.filter((e) => e.recorded_at >= before);
              const candidates =
                fresh.length === 0
                  ? []
                  : yield* intake.candidates(fresh.map((e) => e.message_id));
              const chosen =
                candidates.length === 0 ? [] : yield* choose(candidates);
              const { count } = yield* intake.replace({
                seqs: recorded.map((e) => e.seq),
                chosen: [...chosen],
                now,
              });
              return { events: recorded.length, deliveries: count };
            }),
          call,
        ),
        claim: Effect.fn("PushDeliveryRepository.claim")(intake.claim, call),
        finish: Effect.fn("PushDeliveryRepository.finish")(settle.finish, call),
        retry: Effect.fn("PushDeliveryRepository.retry")(
          (claim: PushClaim, at: Date) => settle.retry({ ...claim, at }),
          call,
        ),
        expire: Effect.fn("PushDeliveryRepository.expire")(
          (before: Date, limit: number) =>
            Effect.map(
              settle.expireDeliveries({ before, limit }),
              ({ count }) => count,
            ),
          call,
        ),
        pending: Effect.fn("PushDeliveryRepository.pending")(
          () => Effect.map(pending(), ({ count }) => count),
          call,
        ),
      });
    }),
  );
}
