import { Effect, Layer } from "effect";
import pg from "pg";
import { AttachmentRepository } from "../../src/db/attachments";
import { MEMBERSHIP_TOPIC } from "../../src/fanout/notify-topics";
import { ObjectStorage } from "../../src/s3/object-storage";
import { UserProfiles } from "../../src/user-profile/user-profiles";
import { Connections } from "../../src/ws/connections";
import {
  makeMembershipLoad,
  makeMembershipRecheck,
} from "../../src/ws/membership-recheck";
import { createFixturePool, DATABASE_URL } from "./database";
import { deliveryFixture } from "./delivery-fixture";

// The delivery fixture with what membership ordering tests need:
// user-2's membership of the first channel, its notifications and its stored
// activation. user-0 is a peer member of the channel.
export const membershipFixture = () => {
  const fixture = deliveryFixture(3);
  const layer = Layer.mergeAll(
    AttachmentRepository.layer,
    ObjectStorage.layer,
    UserProfiles.layer,
  ).pipe(Layer.provideMerge(fixture.layer));
  const channel = fixture.channels[0]!.id;
  const [peer, , member] = [0, 1, 2].map(fixture.makeConnection);
  // user-2's notification of the membership activated as `activation`.
  const notification = (
    action: "joined" | "left" | "updated",
    activation: number,
  ) => ({
    channel: MEMBERSHIP_TOPIC,
    processId: 0,
    payload: JSON.stringify({
      application_id: fixture.app.id,
      channel_id: channel,
      user_id: "user-2",
      action,
      role: "member",
      joined_at: new Date().toISOString(),
      activation,
    }),
  });
  const missed = {
    topics: new Set<string>(),
    channels: new Set<string>(),
    memberships: [
      { applicationId: fixture.app.id, channelId: channel, userId: "user-2" },
    ],
  };
  return { fixture, layer, channel, peer, member, notification, missed };
};

export type MembershipFixture = ReturnType<typeof membershipFixture>;

// One statement on a pool of its own, outside the statement probe.
export const fixtureSql = (text: string, values: ReadonlyArray<unknown> = []) =>
  Effect.acquireUseRelease(
    Effect.sync(createFixturePool),
    (pool) => Effect.promise(() => pool.query(text, [...values])),
    (pool) => Effect.promise(() => pool.end()),
  );

// user-2's stored activation of the channel.
export const activationOf = (channel: string) =>
  fixtureSql(
    "SELECT activation FROM channel_participants WHERE channel_id = $1 AND user_id = 'user-2'",
    [channel],
  ).pipe(Effect.map((result) => Number(result.rows[0].activation)));

// Rejoins user-2 in Postgres; its NOTIFY reaches no feed here. Returns the
// new activation.
export const rejoin = (channel: string) =>
  fixtureSql(
    "UPDATE channel_participants SET left_at = NULL, joined_at = now() WHERE channel_id = $1 AND user_id = 'user-2' RETURNING activation",
    [channel],
  ).pipe(Effect.map((result) => Number(result.rows[0].activation)));

// A new socket of user-`index`, set up as registration sets one up: its
// first read of what is stored, registration, then the re-read.
export const setUpSocket = (f: MembershipFixture, id: string, index = 2) =>
  Effect.gen(function* () {
    const connections = yield* Connections;
    const load = yield* makeMembershipLoad;
    const recheck = yield* makeMembershipRecheck;
    const test = f.fixture.makeConnection(index);
    const socket = { ...test.connection, id };
    const { ids, read } = yield* load(socket.principal);
    connections.addUnsafe(socket, ids, read);
    yield* recheck(socket);
    return { ...test, connection: socket };
  });

// user-2's notifications of `channel` as PostgreSQL emits them on
// kithwire_membership, in order, from a LISTEN of its own. `next` waits up to
// two seconds for the next one.
export const membershipNotifications = (channel: string) =>
  Effect.gen(function* () {
    const received: pg.Notification[] = [];
    const waiting: Array<(notification: pg.Notification) => void> = [];
    const deliver = (notification: pg.Notification) => {
      const payload = JSON.parse(notification.payload ?? "{}");
      if (payload.channel_id !== channel || payload.user_id !== "user-2")
        return;
      const waiter = waiting.shift();
      if (waiter) waiter(notification);
      else received.push(notification);
    };
    yield* Effect.acquireRelease(
      Effect.promise(async () => {
        const client = new pg.Client({ connectionString: DATABASE_URL });
        await client.connect();
        client.on("notification", deliver);
        await client.query(`LISTEN ${MEMBERSHIP_TOPIC}`);
        return client;
      }),
      (client) => Effect.promise(() => client.end()),
    );
    const arrival = () =>
      new Promise<pg.Notification>((resolve, reject) => {
        const ready = received.shift();
        if (ready) return resolve(ready);
        const timer = setTimeout(
          () => reject(new Error("No membership notification arrived")),
          2000,
        );
        waiting.push((notification) => {
          clearTimeout(timer);
          resolve(notification);
        });
      });
    return {
      next: Effect.promise(arrival).pipe(
        Effect.map((notification) => ({
          channel: notification.channel,
          processId: notification.processId,
          payload: notification.payload ?? "",
        })),
      ),
    };
  });

export const frameTypes = (frames: ReadonlyArray<{ type: string }>) =>
  frames.map((frame) =>
    "user_id" in frame ? `${frame.type}:${frame.user_id}` : frame.type,
  );
