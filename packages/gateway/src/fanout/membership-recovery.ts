import { Effect } from "effect";
import type { FeedNotification, MembershipKey } from "../db/listener-feeds";
import type { Notification } from "../db/listener-session";
import {
  ParticipantRepository,
  type StoredMembership,
} from "../db/participants";
import { Connections } from "../ws/connections";
import type { MembershipOrder } from "./membership-order";
import type { MembershipChanged } from "./notification-payloads";

// Missed memberships applied at once.
const RECOVERIES_IN_FLIGHT = 16;

export const membershipKey = (channelId: string, userId: string) =>
  JSON.stringify([channelId, userId]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

// Parses a kithwire_membership payload once at ingress, so a notification the
// backlog drops is still known by its exact membership. The
// handler validates the parsed value in full.
export const routeMembership = (
  notification: Notification,
): FeedNotification => {
  let decoded: unknown;
  try {
    decoded = JSON.parse(notification.payload);
  } catch {
    return notification;
  }
  if (!isRecord(decoded)) return notification;
  const { application_id, channel_id, user_id } = decoded;
  if (
    typeof application_id !== "string" ||
    typeof channel_id !== "string" ||
    typeof user_id !== "string"
  )
    return { ...notification, decoded };
  return {
    ...notification,
    decoded,
    membership: {
      applicationId: application_id,
      channelId: channel_id,
      userId: user_id,
    },
  };
};

// The change that brings a membership to what is stored: an active member
// (re)joins; anyone else, a deleted row included, has left. A deleted row
// ended whatever activation a socket was registered by.
export const storedChange = (
  { applicationId, channelId, userId }: MembershipKey,
  stored: StoredMembership | undefined,
): MembershipChanged => ({
  application_id: applicationId,
  channel_id: channelId,
  user_id: userId,
  action: stored?.active ? "joined" : "left",
  role: stored?.role ?? "",
  joined_at: stored?.joined_at ?? "",
  activation: stored?.activation ?? Number.MAX_SAFE_INTEGER,
});

const keyOf = (membership: MembershipKey) =>
  membershipKey(membership.channelId, membership.userId);

type Apply = (change: MembershipChanged, asOf: number) => Effect.Effect<void>;

// Reads the local memberships' stored rows and applies each, under its lock,
// unless a newer change of it was applied first.
const makeReconcileLocal = (order: MembershipOrder) =>
  Effect.gen(function* () {
    const participants = yield* ParticipantRepository;
    return Effect.fnUntraced(function* (
      local: ReadonlyArray<MembershipKey>,
      barrier: number,
      undecided: Set<string>,
      apply: Apply,
    ) {
      // It reaches the sockets that last read their memberships before the
      // recovery began; one that read since read a newer state, and the
      // changes after it reach it live.
      const stored = new Map(
        (yield* participants.stored(local)).map((row) => [
          membershipKey(row.channel_id, row.user_id),
          row,
        ]),
      );
      yield* Effect.forEach(
        local,
        (membership) => {
          const key = keyOf(membership);
          return order.exclusive(
            key,
            Effect.suspend(() => {
              undecided.delete(key);
              return order.admitRecovered(key, barrier)
                ? apply(storedChange(membership, stored.get(key)), barrier)
                : Effect.void;
            }),
          );
        },
        { concurrency: RECOVERIES_IN_FLIGHT, discard: true },
      );
    });
  });

// Memberships held nowhere here: nothing to apply, but no older notification
// still queued may be applied after what is stored now.
const recordElsewhere = (
  order: MembershipOrder,
  keys: ReadonlyArray<string>,
  local: ReadonlySet<string>,
  barrier: number,
  undecided: Set<string>,
) => {
  for (const key of keys)
    if (!local.has(key)) {
      undecided.delete(key);
      order.admitRecovered(key, barrier);
    }
};

// Reconciles memberships whose notifications were missed with what Postgres
// holds now, through the live notification's own handling: a join registers
// the user's sockets, catches them up and announces participant.joined; a
// departure unregisters them and announces participant.left. Each applies in
// ingress order with the live changes of its membership (MembershipOrder),
// including those held nowhere here, whose recovered state is only recorded.
export const makeMembershipRecovery = (order: MembershipOrder) =>
  Effect.gen(function* () {
    const connections = yield* Connections;
    const reconcileLocal = yield* makeReconcileLocal(order);
    const isLocal = (membership: MembershipKey) =>
      connections.hasChannel(membership.channelId)
        ? Effect.succeed(true)
        : connections.isUserOnline(membership);

    return {
      // Returns how many missed memberships were held locally and reconciled.
      recover: Effect.fn("MembershipRecovery.recover")(function* (
        missed: ReadonlyArray<MembershipKey>,
        apply: Apply,
        invalidate: (membership: MembershipKey) => Effect.Effect<void>,
      ) {
        yield* Effect.forEach(missed, invalidate, { discard: true });
        const keys = missed.map(keyOf);
        const undecided = new Set(keys);
        // Taken before anything is read: every notification numbered up to
        // it committed before the read.
        const barrier = order.beginRecovery(keys);
        return yield* Effect.gen(function* () {
          const local = yield* Effect.filter(missed, isLocal);
          const localKeys = new Set(local.map(keyOf));
          recordElsewhere(order, keys, localKeys, barrier, undecided);
          if (local.length > 0)
            yield* reconcileLocal(local, barrier, undecided, apply);
          return local.length;
        }).pipe(
          Effect.ensuring(Effect.sync(() => order.endRecovery(undecided))),
        );
      }),
    };
  });
