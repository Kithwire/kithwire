import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { type Config, GatewayConfig } from "../src/config";
import { Metrics } from "../src/observability/metrics";
import {
  MESSAGE_RATE_WINDOW_MS,
  RateLimiters,
  STREAM_RATE_WINDOW_MS,
} from "../src/rate-limit/rate-limiters";
import { UserRateLimits } from "../src/rate-limit/user-rate-limits";
import { testConfig } from "./helpers/gateway";

const LIMITS = {
  rateLimitMessagesPerUserPerMin: 3,
  rateLimitMessagesPerChannelPerMin: 5,
  rateLimitStreamFramesPerUserPerSec: 2,
  rateLimitSyncChannelsPerUserPerMin: 10,
  rateLimitSearchesPerUserPerMin: 2,
  rateLimitUploadsPerUserPerMin: 2,
} satisfies Partial<Config>;

const user = (userId: string) => ({ applicationId: "app", userId });

// The buckets with each User's multiplier from `multipliers` (1 when absent),
// read on every check as UserRateLimits would answer it.
const limitersWith = (multipliers: ReadonlyMap<string, number>) =>
  RateLimiters.layer.pipe(
    Layer.provideMerge(Metrics.layer),
    Layer.provide(
      UserRateLimits.fixed(({ userId }) => multipliers.get(userId) ?? 1),
    ),
    Layer.provide(GatewayConfig.layer(testConfig(LIMITS))),
  );
const limiters = limitersWith(new Map());

const countAllowed = (times: number, check: () => Effect.Effect<boolean>) =>
  Effect.gen(function* () {
    let allowed = 0;
    for (let call = 0; call < times; call++) {
      if (yield* check()) allowed++;
    }
    return allowed;
  });

const rejections = Effect.gen(function* () {
  const metrics = yield* Metrics;
  const counter = yield* Effect.promise(() =>
    metrics.rateLimitRejections.get(),
  );
  return counter.values[0]?.value;
});

describe("rate limiters", () => {
  it.effect(
    "allow the configured messages per user per minute at once, then one per limit-th of a minute",
    () =>
      Effect.gen(function* () {
        const limits = yield* RateLimiters;
        const send = () => limits.message(user("alice"), "channel-1");
        assert.strictEqual(
          yield* countAllowed(LIMITS.rateLimitMessagesPerUserPerMin + 2, send),
          LIMITS.rateLimitMessagesPerUserPerMin,
        );

        const refill =
          MESSAGE_RATE_WINDOW_MS / LIMITS.rateLimitMessagesPerUserPerMin;
        yield* TestClock.adjust(refill - 1);
        assert.isFalse(yield* send());

        yield* TestClock.adjust(1);
        assert.isTrue(yield* send());
        assert.isFalse(yield* send());
      }).pipe(Effect.provide(limiters)),
  );

  it.effect("count each user and each channel separately", () =>
    Effect.gen(function* () {
      const limits = yield* RateLimiters;
      yield* countAllowed(LIMITS.rateLimitMessagesPerUserPerMin, () =>
        limits.message(user("alice"), "channel-1"),
      );
      assert.isFalse(yield* limits.message(user("alice"), "channel-2"));
      assert.isTrue(yield* limits.message(user("bob"), "channel-1"));

      // alice's three and bob's one; carol and dave spend the rest.
      assert.isTrue(yield* limits.message(user("carol"), "channel-1"));
      assert.isFalse(yield* limits.message(user("dave"), "channel-1"));
      assert.isTrue(yield* limits.message(user("dave"), "channel-2"));
    }).pipe(Effect.provide(limiters)),
  );

  it.effect("spend Card Actions from the sender's message bucket", () =>
    Effect.gen(function* () {
      const limits = yield* RateLimiters;
      yield* countAllowed(LIMITS.rateLimitMessagesPerUserPerMin, () =>
        limits.message(user("alice"), "channel-1"),
      );
      assert.isFalse(yield* limits.cardAction(user("alice")));
      assert.isTrue(yield* limits.cardAction(user("bob")));
    }).pipe(Effect.provide(limiters)),
  );

  it.effect(
    "allow the configured stream frames per user per second, independent of messages",
    () =>
      Effect.gen(function* () {
        const limits = yield* RateLimiters;
        const frame = () => limits.streamFrame(user("alice"));
        assert.strictEqual(
          yield* countAllowed(
            LIMITS.rateLimitStreamFramesPerUserPerSec + 2,
            frame,
          ),
          LIMITS.rateLimitStreamFramesPerUserPerSec,
        );
        assert.isTrue(yield* limits.message(user("alice"), "channel-1"));

        yield* TestClock.adjust(
          STREAM_RATE_WINDOW_MS / LIMITS.rateLimitStreamFramesPerUserPerSec,
        );
        assert.isTrue(yield* frame());
        assert.isFalse(yield* frame());
      }).pipe(Effect.provide(limiters)),
  );

  it.effect("charge a sync one unit per channel it names, at least one", () =>
    Effect.gen(function* () {
      const limits = yield* RateLimiters;
      assert.isTrue(yield* limits.sync(user("alice"), 9));
      assert.isTrue(yield* limits.sync(user("alice"), 0));
      assert.isFalse(yield* limits.sync(user("alice"), 1));
      assert.isTrue(yield* limits.sync(user("bob"), 10));
    }).pipe(Effect.provide(limiters)),
  );

  it.effect(
    "allow the configured searches per user per minute, independent of messages",
    () =>
      Effect.gen(function* () {
        const limits = yield* RateLimiters;
        assert.strictEqual(
          yield* countAllowed(LIMITS.rateLimitSearchesPerUserPerMin + 1, () =>
            limits.search(user("alice")),
          ),
          LIMITS.rateLimitSearchesPerUserPerMin,
        );
        assert.isTrue(yield* limits.search(user("bob")));
        assert.isTrue(yield* limits.message(user("alice"), "channel-1"));
      }).pipe(Effect.provide(limiters)),
  );

  it.effect(
    "allow the configured uploads per user per minute, independent of messages",
    () =>
      Effect.gen(function* () {
        const limits = yield* RateLimiters;
        assert.strictEqual(
          yield* countAllowed(LIMITS.rateLimitUploadsPerUserPerMin + 1, () =>
            limits.upload(user("alice")),
          ),
          LIMITS.rateLimitUploadsPerUserPerMin,
        );
        assert.isTrue(yield* limits.upload(user("bob")));
        assert.isTrue(yield* limits.message(user("alice"), "channel-1"));

        yield* TestClock.adjust(
          MESSAGE_RATE_WINDOW_MS / LIMITS.rateLimitUploadsPerUserPerMin,
        );
        assert.isTrue(yield* limits.upload(user("alice")));
        assert.isFalse(yield* limits.upload(user("alice")));
      }).pipe(Effect.provide(limiters)),
  );

  it.effect("count every refusal in kithwire_rate_limit_rejections_total", () =>
    Effect.gen(function* () {
      const limits = yield* RateLimiters;
      yield* countAllowed(LIMITS.rateLimitStreamFramesPerUserPerSec + 3, () =>
        limits.streamFrame(user("alice")),
      );
      assert.strictEqual(yield* rejections, 3);
    }).pipe(Effect.provide(limiters)),
  );
});

describe("rate limiters with a User's multiplier", () => {
  const AGENT_MULTIPLIER = 3;
  const multipliers = () => new Map([["agent", AGENT_MULTIPLIER]]);

  it.effect(
    "multiply the User's message bucket and its refill, across channels",
    () =>
      Effect.gen(function* () {
        const limits = yield* RateLimiters;
        const perUser = LIMITS.rateLimitMessagesPerUserPerMin;
        let channel = 0;
        // A new channel every send: only the User's bucket is spent.
        const send = (userId: string) => () =>
          limits.message(user(userId), `channel-${channel++}`);
        assert.strictEqual(
          yield* countAllowed(AGENT_MULTIPLIER * perUser + 2, send("agent")),
          AGENT_MULTIPLIER * perUser,
        );
        assert.strictEqual(
          yield* countAllowed(perUser + 2, send("person")),
          perUser,
        );

        const agentRefill =
          MESSAGE_RATE_WINDOW_MS / (AGENT_MULTIPLIER * perUser);
        yield* TestClock.adjust(agentRefill);
        assert.isTrue(yield* send("agent")());
        assert.isFalse(yield* send("agent")());
        assert.isFalse(yield* send("person")());
      }).pipe(Effect.provide(limitersWith(multipliers()))),
  );

  it.effect("never multiply the channel's bucket", () =>
    Effect.gen(function* () {
      const limits = yield* RateLimiters;
      assert.strictEqual(
        yield* countAllowed(LIMITS.rateLimitMessagesPerChannelPerMin + 2, () =>
          limits.message(user("agent"), "channel-1"),
        ),
        LIMITS.rateLimitMessagesPerChannelPerMin,
      );
    }).pipe(Effect.provide(limitersWith(multipliers()))),
  );

  it.effect(
    "multiply every other per-User bucket: Card Actions, Stream frames, syncs, searches and uploads",
    () =>
      Effect.gen(function* () {
        const limits = yield* RateLimiters;
        const agent = user("agent");
        const allowed = (limit: number, check: () => Effect.Effect<boolean>) =>
          countAllowed(AGENT_MULTIPLIER * limit + 1, check);
        assert.strictEqual(
          yield* allowed(LIMITS.rateLimitMessagesPerUserPerMin, () =>
            limits.cardAction(agent),
          ),
          AGENT_MULTIPLIER * LIMITS.rateLimitMessagesPerUserPerMin,
        );
        assert.strictEqual(
          yield* allowed(LIMITS.rateLimitStreamFramesPerUserPerSec, () =>
            limits.streamFrame(agent),
          ),
          AGENT_MULTIPLIER * LIMITS.rateLimitStreamFramesPerUserPerSec,
        );
        assert.strictEqual(
          yield* allowed(LIMITS.rateLimitSyncChannelsPerUserPerMin, () =>
            limits.sync(agent, 1),
          ),
          AGENT_MULTIPLIER * LIMITS.rateLimitSyncChannelsPerUserPerMin,
        );
        assert.strictEqual(
          yield* allowed(LIMITS.rateLimitSearchesPerUserPerMin, () =>
            limits.search(agent),
          ),
          AGENT_MULTIPLIER * LIMITS.rateLimitSearchesPerUserPerMin,
        );
        assert.strictEqual(
          yield* allowed(LIMITS.rateLimitUploadsPerUserPerMin, () =>
            limits.upload(agent),
          ),
          AGENT_MULTIPLIER * LIMITS.rateLimitUploadsPerUserPerMin,
        );
      }).pipe(Effect.provide(limitersWith(multipliers()))),
  );

  it.effect("keep what the User has spent when its multiplier changes", () => {
    const changing = new Map<string, number>();
    return Effect.gen(function* () {
      const limits = yield* RateLimiters;
      const perUser = LIMITS.rateLimitMessagesPerUserPerMin;
      let channel = 0;
      const send = () => limits.message(user("agent"), `channel-${channel++}`);
      assert.strictEqual(yield* countAllowed(perUser + 1, send), perUser);

      // Raised: the larger bucket holds what is left at once.
      changing.set("agent", AGENT_MULTIPLIER);
      assert.strictEqual(
        yield* countAllowed(AGENT_MULTIPLIER * perUser, send),
        (AGENT_MULTIPLIER - 1) * perUser,
      );

      // Lowered: nothing until the spent units fall within the smaller
      // bucket, at its slower refill.
      changing.set("agent", 1);
      assert.isFalse(yield* send());
      const refill = MESSAGE_RATE_WINDOW_MS / perUser;
      yield* TestClock.adjust(
        (AGENT_MULTIPLIER - 1) * perUser * refill + refill - 1,
      );
      assert.isFalse(yield* send());
      yield* TestClock.adjust(1);
      assert.isTrue(yield* send());
      assert.isFalse(yield* send());
    }).pipe(Effect.provide(limitersWith(changing)));
  });
});
