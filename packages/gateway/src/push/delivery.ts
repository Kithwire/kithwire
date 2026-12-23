import { Clock, Duration, Effect, Random, Redacted } from "effect";
import { GatewayConfig } from "../config";
import { IdentityRepository } from "../db/identities";
import {
  type ClaimedPush,
  type PushCandidate,
  PushDeliveryRepository,
} from "../db/push-deliveries";
import { PushConfigRepository } from "../db/push-configs";
import { PushDeviceRepository } from "../db/push-devices";
import { makeBoundedWarning } from "../observability/bounded-warning";
import { Metrics } from "../observability/metrics";
import { Connections } from "../ws/connections";
import { openPushCredential } from "./credentials";
import {
  FcmClient,
  type PushError,
  type PushRefused,
  refused,
} from "./fcm-client";
import { fcmMessage, pushText } from "./notification";

// An alert about a Message older than this is noise: what has waited longer,
// recorded or queued, is dropped.
export const PUSH_MAX_AGE = Duration.hours(1);
// Retry n waits base × 2^(n-1) with the upper half jittered, or as long as
// Firebase asks: six attempts over about five minutes.
export const PUSH_MAX_ATTEMPTS = 6;
const RETRY_BASE_MS = 10_000;
export const PUSH_TIMEOUT = Duration.seconds(10);
// A claim outlives its attempt by this much, so only a gateway that died
// leaves a push for another to claim.
const LEASE_MARGIN = Duration.seconds(20);
export const PUSH_EXPAND_BATCH = 100;
const FAILURE_LOG_INTERVAL = Duration.seconds(30);

export const pushRetryDelayMs = (attempt: number) =>
  RETRY_BASE_MS * 2 ** (attempt - 1);

// Failures another attempt cannot change.
const FINAL: ReadonlySet<PushError> = new Set([
  "unregistered",
  "sender_mismatch",
  "rejected",
]);

// Turns recorded Messages into pushes, claims due ones and sends them.
// Delivery is at least once: a gateway that dies after Firebase accepted a
// push leaves its lease to expire, and the device is alerted again.
export const makePushDelivery = Effect.gen(function* () {
  const config = yield* GatewayConfig;
  const deliveries = yield* PushDeliveryRepository;
  const configs = yield* PushConfigRepository;
  const devices = yield* PushDeviceRepository;
  const identities = yield* IdentityRepository;
  const connections = yield* Connections;
  const fcm = yield* FcmClient;
  const metrics = yield* Metrics;
  const warnFailing = yield* makeBoundedWarning(FAILURE_LOG_INTERVAL);
  const keys = Redacted.value(config.signingKeys);

  // The devices of members who may read the Channel and have no socket open
  // on this gateway: with one gateway, exactly the ones who are offline.
  const offline = Effect.fnUntraced(function* (
    candidates: ReadonlyArray<PushCandidate>,
  ) {
    const readers = new Map<string, ReadonlySet<string>>();
    const chosen: Array<PushCandidate> = [];
    for (const candidate of candidates) {
      const {
        application_id: applicationId,
        user_id: userId,
        channel_id: channelId,
      } = candidate;
      if (yield* connections.isUserOnline({ applicationId, userId })) continue;
      let allowed = readers.get(channelId);
      if (allowed === undefined) {
        allowed = yield* identities.readableMemberUserIds(
          applicationId,
          channelId,
        );
        readers.set(channelId, allowed);
      }
      if (allowed.has(userId)) chosen.push(candidate);
    }
    return chosen;
  });

  // One batch of recorded Messages into pushes; how many Messages it took.
  const expand = Effect.fn("PushDelivery.expand")(function* () {
    const now = yield* Clock.currentTimeMillis;
    const { events } = yield* deliveries.expand(
      {
        now: new Date(now),
        before: new Date(now - Duration.toMillis(PUSH_MAX_AGE)),
        limit: PUSH_EXPAND_BATCH,
      },
      offline,
    );
    return events;
  });

  const claim = Effect.fn("PushDelivery.claim")(function* (limit: number) {
    const now = yield* Clock.currentTimeMillis;
    return yield* deliveries.claim({
      now: new Date(now),
      leaseUntil: new Date(
        now + Duration.toMillis(PUSH_TIMEOUT) + Duration.toMillis(LEASE_MARGIN),
      ),
      limit,
    });
  });

  const attempt = Effect.fnUntraced(function* (push: ClaimedPush) {
    const privateKey = openPushCredential(keys, push.application_id, {
      kid: push.credential_kid,
      sealed: push.credential_sealed,
    });
    if (privateKey === undefined)
      return yield* refused("credentials_unavailable");
    const subject = {
      applicationId: push.application_id,
      userId: push.user_id,
      channelId: push.channel_id,
      messageId: push.message_id,
      senderId: push.sender_id,
      senderName: push.sender_name,
      senderIsAgent: push.sender_is_agent,
      channelMetadata: push.channel_metadata,
      type: push.type,
      content: push.content,
      fileName: push.file_name,
    };
    yield* fcm.send({
      applicationId: push.application_id,
      generation: push.generation,
      account: {
        projectId: push.project_id,
        clientEmail: push.client_email,
        privateKey,
      },
      message: fcmMessage(
        push.token,
        push.platform,
        subject,
        pushText(subject, push.include_content),
      ),
    });
  });

  const recordFailure = Effect.fnUntraced(function* (
    push: ClaimedPush,
    { reason, retryAfterMs }: PushRefused,
  ) {
    const at = yield* Clock.currentTimeMillis;
    const claimed = { id: push.id, token: push.claim_token };
    // An app that was removed is no failure, only a device to forget.
    if (reason === "unregistered") {
      yield* devices.forget(push.device_id, push.token);
      yield* deliveries.finish(claimed);
      metrics.countPush("unregistered");
      return;
    }
    const over = FINAL.has(reason) || push.attempts >= PUSH_MAX_ATTEMPTS;
    if (over) yield* deliveries.finish(claimed);
    else {
      const longest = pushRetryDelayMs(push.attempts);
      const wait = yield* Random.nextIntBetween(
        Math.ceil(longest / 2),
        longest,
      );
      yield* deliveries.retry(
        claimed,
        new Date(at + Math.max(wait, retryAfterMs ?? 0)),
      );
    }
    yield* configs.failed(
      push.application_id,
      push.generation,
      new Date(at),
      reason,
    );
    metrics.countPush(over ? "dead" : "failed");
    yield* warnFailing((events) =>
      Effect.logWarning(
        over ? "Push given up on" : "Push failed; it will be retried",
      ).pipe(
        Effect.annotateLogs({
          applicationId: push.application_id,
          messageId: push.message_id,
          attempt: push.attempts,
          error: reason,
          events,
        }),
      ),
    );
  });

  const deliver = Effect.fn("PushDelivery.deliver")(function* (
    push: ClaimedPush,
  ) {
    const outcome = yield* Effect.result(
      attempt(push).pipe(
        Effect.timeoutOrElse({
          duration: PUSH_TIMEOUT,
          orElse: () => refused("timeout"),
        }),
      ),
    );
    if (outcome._tag === "Failure")
      return yield* recordFailure(push, outcome.failure);
    const at = yield* Clock.currentTimeMillis;
    yield* deliveries.finish({ id: push.id, token: push.claim_token });
    yield* configs.sent(push.application_id, push.generation, new Date(at));
    metrics.countPush("sent");
    metrics.pushLatency.observe(
      Math.max(0, at - push.queued_at.getTime()) / 1000,
    );
  });

  return { expand, claim, deliver };
});
