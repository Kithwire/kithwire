import { Cause, Effect, Schema } from "effect";
import { MEMBERSHIP_TOPIC } from "../fanout/notify-topics";
import { logFailureCause } from "../observability/failure-cause";
import {
  MEMBERSHIP_RECOVERY_LIMIT,
  type MembershipKey,
  type MissedNotifications,
} from "./listener-feeds";
import type { ListenerCheckpoint } from "./listener-checkpoint";
import { pinnedRead } from "./listener-gap";
import type { Session } from "./listener-session";
import { NOTIFICATION_OVERLAP } from "./notification-overlap";

// every participant changed since the checkpoint (minus the shared
// overlap) or by a transaction that may have committed after it, and whether
// a direct-SQL deletion, which leaves no row, happened in that window.
export const membershipGapQuery = `SELECT EXISTS (
    SELECT 1 FROM membership_deletion_watermark
    WHERE deleted_at >= $1::timestamptz - interval '${NOTIFICATION_OVERLAP}'
      OR delete_xid >= $2::xid8) AS deleted,
  COALESCE((SELECT json_agg(changed)::text FROM (
    SELECT application_id, channel_id::text AS channel_id, user_id
    FROM channel_participants
    WHERE changed_at >= $1::timestamptz - interval '${NOTIFICATION_OVERLAP}'
      OR change_xid >= $2::xid8::text::bigint
    LIMIT $3::int) changed), '[]') AS changes`;

const GapEvidence = Schema.Tuple([
  Schema.Struct({
    deleted: Schema.Boolean,
    changes: Schema.fromJsonString(
      Schema.Array(
        Schema.Struct({
          application_id: Schema.String,
          channel_id: Schema.String,
          user_id: Schema.String,
        }),
      ),
    ),
  }),
]);

const everyMembership: MissedNotifications = {
  topics: new Set([MEMBERSHIP_TOPIC]),
  channels: new Set(),
  memberships: [],
};

// The exact (channel, user) pairs whose membership notifications a lost lane
// may have missed; every socket reconnects when they cannot be known.
export const membershipGapRecovery = Effect.fn("ListenerGap.memberships")(
  function* (session: Session, checkpoint: ListenerCheckpoint | undefined) {
    if (checkpoint === undefined) return everyMembership;
    const [evidence] = yield* Schema.decodeUnknownEffect(GapEvidence)(
      yield* pinnedRead(session, membershipGapQuery, [
        checkpoint.databaseTime,
        checkpoint.oldestTransaction,
        MEMBERSHIP_RECOVERY_LIMIT + 1,
      ]),
    );
    if (evidence.deleted) {
      yield* Effect.logWarning(
        "Participants were deleted while the membership listener was lost; every socket reconnects",
      );
      return everyMembership;
    }
    if (evidence.changes.length > MEMBERSHIP_RECOVERY_LIMIT) {
      yield* Effect.logWarning(
        "Too many membership changes missed to reconcile; every socket reconnects",
      );
      return everyMembership;
    }
    const memberships: ReadonlyArray<MembershipKey> = evidence.changes.map(
      (row) => ({
        applicationId: row.application_id,
        channelId: row.channel_id,
        userId: row.user_id,
      }),
    );
    return {
      topics: new Set<string>(),
      channels: new Set<string>(),
      memberships,
    };
  },
  (effect) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : logFailureCause(
              "Membership gap check failed; every socket reconnects",
              cause,
            ).pipe(Effect.as(everyMembership)),
      ),
    ),
);
