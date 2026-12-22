import { assert, it } from "@effect/vitest";
import { Effect, Option, Stream } from "effect";
import {
  MEMBERSHIP_RECOVERY_LIMIT,
  makeListenerFeeds,
} from "../src/db/listener-feeds";
import { routeMembership } from "../src/fanout/membership-recovery";
import { MEMBERSHIP_TOPIC } from "../src/fanout/notify-topics";

const membership = (userId: string, channelId = "c1") => ({
  channel: MEMBERSHIP_TOPIC,
  processId: 1,
  payload: JSON.stringify({
    application_id: "app",
    channel_id: channelId,
    user_id: userId,
    action: "joined",
    role: "member",
    joined_at: "2026-12-05 00:00:00+00",
  }),
});

const nextMissed = (missed: Stream.Stream<unknown>) =>
  missed.pipe(Stream.runHead, Effect.map(Option.getOrThrow));

it.effect(
  "a membership dropped from a full backlog is reported by its exact membership",
  () =>
    Effect.gen(function* () {
      const feeds = yield* makeListenerFeeds(1);
      const feed = yield* feeds.open(
        (topic) => topic === MEMBERSHIP_TOPIC,
        routeMembership,
      );
      yield* feeds.publish(membership("kept"));
      yield* feeds.publish(membership("dropped"));
      yield* feeds.publish(membership("dropped"));
      assert.deepEqual(yield* nextMissed(feed.missed), {
        topics: new Set(),
        channels: new Set(),
        memberships: [
          { applicationId: "app", channelId: "c1", userId: "dropped" },
        ],
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "tells its consumer of each routed notification the full backlog drops",
  () =>
    Effect.gen(function* () {
      const feeds = yield* makeListenerFeeds(1);
      const dropped: Array<string | undefined> = [];
      yield* feeds.open(
        (topic) => topic === MEMBERSHIP_TOPIC,
        routeMembership,
        (notification) => {
          dropped.push(notification.membership?.userId);
        },
      );
      yield* feeds.publish(membership("kept"));
      yield* feeds.publish(membership("first"));
      yield* feeds.publish(membership("second"));
      assert.deepEqual(dropped, ["first", "second"]);
    }).pipe(Effect.scoped),
);

it.effect(
  "an unroutable membership, or more than one recovery reconciles, reports the whole topic",
  () =>
    Effect.gen(function* () {
      const feeds = yield* makeListenerFeeds(1);
      const unroutable = yield* feeds.open(
        (topic) => topic === MEMBERSHIP_TOPIC,
        routeMembership,
      );
      yield* feeds.publish(membership("kept"));
      yield* feeds.publish({ ...membership("x"), payload: "not json" });
      assert.deepEqual(
        ((yield* nextMissed(unroutable.missed)) as { topics: Set<string> })
          .topics,
        new Set([MEMBERSHIP_TOPIC]),
      );

      const overflowing = yield* feeds.open(
        (topic) => topic === MEMBERSHIP_TOPIC,
        routeMembership,
      );
      for (let n = 0; n <= MEMBERSHIP_RECOVERY_LIMIT + 1; n++)
        yield* feeds.publish(membership(`user-${n}`));
      assert.deepEqual(yield* nextMissed(overflowing.missed), {
        topics: new Set([MEMBERSHIP_TOPIC]),
        channels: new Set(),
        memberships: [],
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "a lane's missed memberships reach only the feeds that take kithwire_membership",
  () =>
    Effect.gen(function* () {
      const feeds = yield* makeListenerFeeds(1);
      const memberships = yield* feeds.open(
        (topic) => topic === MEMBERSHIP_TOPIC,
      );
      const control = yield* feeds.open(
        (topic) => topic === "kithwire_control",
      );
      const missed = [{ applicationId: "app", channelId: "c1", userId: "u" }];
      yield* feeds.reconnected({
        topics: new Set(),
        channels: new Set(),
        memberships: missed,
      });
      assert.deepEqual(yield* nextMissed(memberships.missed), {
        topics: new Set(),
        channels: new Set(),
        memberships: missed,
      });
      // The control feed is told of the reconnect; its next missed report
      // (a drop of its own) carries none of the memberships.
      assert.isTrue(
        Option.isSome(yield* control.reconnects.pipe(Stream.runHead)),
      );
      const notice = {
        channel: "kithwire_control",
        processId: 1,
        payload: "{}",
      };
      yield* feeds.publish(notice);
      yield* feeds.publish(notice);
      assert.deepEqual(yield* nextMissed(control.missed), {
        topics: new Set(["kithwire_control"]),
        channels: new Set(),
        memberships: [],
      });
    }).pipe(Effect.scoped),
);
