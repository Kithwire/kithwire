import { Clock, Duration, Effect, Random, Redacted, Schema } from "effect";
import { GatewayConfig } from "../config";
import { IdentityRepository } from "../db/identities";
import {
  type ClaimedDelivery,
  WebhookDeliveryRepository,
} from "../db/webhook-deliveries";
import { Metrics } from "../observability/metrics";
import { makeBoundedWarning } from "../observability/bounded-warning";
import { Connections } from "../ws/connections";
import { WebhookDestinations } from "./destination";
import { encodeEvent, isWebhookEventType, renderEventData } from "./events";
import { openWebhookSecret } from "./secrets";
import {
  ATTEMPT_HEADER,
  EVENT_ID_HEADER,
  EVENT_TYPE_HEADER,
  SIGNATURE_HEADER,
  signatureHeader,
} from "./signature";
import { WebhookTransport } from "./transport";

// Retry n waits base × 2^(n-1), capped, with the upper half jittered: twelve
// attempts spread over about six hours (docs/webhooks.md).
export const RETRY_BASE_MS = 10_000;
export const RETRY_CAP_MS = 6 * 60 * 60 * 1000;
// A claim outlives its attempt by this much, so only a gateway that died
// leaves a delivery for another to claim. The attempt as a whole (resolving
// the name, the reads, the request) is cut off at WEBHOOK_TIMEOUT_MS; the
// margin covers recording its outcome.
const LEASE_MARGIN_MS = 20_000;
// Events expanded into deliveries per statement: at most this many times the
// endpoints of an Application (20) rows.
export const EXPAND_BATCH = 100;
const FAILURE_LOG_INTERVAL = Duration.seconds(30);

// Why an attempt failed, as recorded on the delivery and logged: a class,
// never a response body or a URL.
export const DELIVERY_ERRORS = [
  "http_status",
  "timeout",
  "connection_failed",
  "tls_failed",
  "name_unresolved",
  "destination_refused",
  "secret_unavailable",
  "unknown_event",
] as const;
export type DeliveryError = (typeof DELIVERY_ERRORS)[number];

class AttemptFailed extends Schema.TaggedError<AttemptFailed>()(
  "AttemptFailed",
  {
    error: Schema.Literals(DELIVERY_ERRORS),
    responseStatus: Schema.NullOr(Schema.Int),
  },
) {}

const failed = (error: DeliveryError, responseStatus: number | null = null) =>
  new AttemptFailed({ error, responseStatus });

// The claim stopped being the delivery's, or its endpoint was disabled,
// changed or deleted, before the request left: nothing is sent.
class ClaimVoid extends Schema.TaggedError<ClaimVoid>()("ClaimVoid", {}) {}

// How many of a gateway's delivery slots one endpoint may hold: a quarter, so
// an endpoint that times out leaves the rest to the others.
export const endpointConcurrency = (concurrency: number) =>
  Math.max(1, Math.ceil(concurrency / 4));

// The longest wait before retry `attempt + 1`; the actual wait is between
// half of it and all of it.
export const retryDelayMs = (attempt: number) =>
  Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** (attempt - 1));

const senderOf = (data: Readonly<Record<string, unknown>>) => {
  const message = data["message"];
  const sender =
    typeof message === "object" && message !== null
      ? (message as Readonly<Record<string, unknown>>)["sender_id"]
      : undefined;
  return typeof sender === "string" ? sender : undefined;
};

// Expands recorded events into deliveries, claims due deliveries and sends
// each one: signed, bounded in time, to addresses checked for this attempt,
// then recorded as delivered, to retry, or dead. Delivery is at least once: a
// gateway that dies after the receiver answered leaves its lease to expire,
// and the event is sent again with the same id.
//
// Handoff: a claim copies the endpoint's URL, content choice and secret, and
// the attempt then resolves the name and reads the Channel's members. The
// last thing before the request is one statement that holds only while the
// claim is still the delivery's and the endpoint is enabled and of the same
// generation. An Operator's change that commits before that statement stops
// the request; one that commits after it finds a request already on its way,
// which ends within the timeout.
export const makeWebhookDelivery = Effect.gen(function* () {
  const config = yield* GatewayConfig;
  const deliveries = yield* WebhookDeliveryRepository;
  const identities = yield* IdentityRepository;
  const connections = yield* Connections;
  const destinations = yield* WebhookDestinations;
  const transport = yield* WebhookTransport;
  const metrics = yield* Metrics;
  const warnFailing = yield* makeBoundedWarning(FAILURE_LOG_INTERVAL);
  const warnDead = yield* makeBoundedWarning(FAILURE_LOG_INTERVAL);
  const keys = Redacted.value(config.signingKeys);
  const timeout = Duration.millis(config.webhookTimeoutMs);

  // The Channel's members who may read it and have no socket open on this
  // gateway, the sender excluded: with one gateway, exactly who is offline.
  const offlineUserIds = Effect.fnUntraced(function* (
    delivery: ClaimedDelivery,
  ) {
    if (delivery.event_type !== "message.new" || delivery.channel_id === null)
      return undefined;
    const applicationId = delivery.application_id;
    const sender = senderOf(delivery.data);
    const readers = yield* identities.readableMemberUserIds(
      applicationId,
      delivery.channel_id,
    );
    const offline: Array<string> = [];
    for (const userId of readers)
      if (
        userId !== sender &&
        !(yield* connections.isUserOnline({ applicationId, userId }))
      )
        offline.push(userId);
    return offline.sort();
  });

  // One attempt: the response's 2xx status, or why it failed.
  const attempt = Effect.fnUntraced(function* (delivery: ClaimedDelivery) {
    const type = delivery.event_type;
    if (!isWebhookEventType(type)) return yield* failed("unknown_event");
    const secret = openWebhookSecret(keys, delivery.endpoint_id, {
      kid: delivery.secret_kid,
      sealed: delivery.secret_sealed,
    });
    if (secret === undefined) return yield* failed("secret_unavailable");
    const destination = yield* destinations.vet(delivery.url).pipe(
      Effect.catchTags({
        DestinationRefused: () => failed("destination_refused"),
        NameUnresolved: () => failed("name_unresolved"),
      }),
    );
    const body = encodeEvent({
      id: delivery.event_id,
      type,
      applicationId: delivery.application_id,
      createdAt: delivery.event_at,
      data: renderEventData(type, delivery.data, {
        includeContent: delivery.include_content,
        offlineUserIds: yield* offlineUserIds(delivery),
      }),
    });
    // Signed at the handoff: resolving and reading took time the receiver's
    // tolerance should not pay for.
    const handedOffAt = yield* Clock.currentTimeMillis;
    const current = yield* deliveries.handoff({
      id: delivery.id,
      token: delivery.claim_token,
      generation: delivery.generation,
      at: new Date(handedOffAt),
    });
    if (!current) return yield* new ClaimVoid();
    const started = yield* Clock.currentTimeNanos;
    const status = yield* transport
      .post({
        destination,
        body,
        headers: {
          "content-type": "application/json",
          "user-agent": "Kithwire-Webhooks/1",
          [SIGNATURE_HEADER]: signatureHeader(
            secret,
            Math.floor(handedOffAt / 1000),
            body,
          ),
          [EVENT_ID_HEADER]: delivery.event_id,
          [EVENT_TYPE_HEADER]: type,
          [ATTEMPT_HEADER]: String(delivery.attempts),
        },
      })
      .pipe(
        Effect.catchTag("WebhookRequestFailed", ({ reason }) => failed(reason)),
      );
    const finished = yield* Clock.currentTimeNanos;
    metrics.webhookRequestSeconds.observe(Number(finished - started) / 1e9);
    if (status < 200 || status > 299)
      return yield* failed("http_status", status);
    return status;
  });

  const recordFailure = Effect.fnUntraced(function* (
    delivery: ClaimedDelivery,
    { error, responseStatus }: AttemptFailed,
  ) {
    const at = yield* Clock.currentTimeMillis;
    const dead = delivery.attempts >= config.webhookMaxAttempts;
    const longest = retryDelayMs(delivery.attempts);
    const wait = yield* Random.nextIntBetween(Math.ceil(longest / 2), longest);
    const settled = yield* deliveries.failed({
      id: delivery.id,
      token: delivery.claim_token,
      at: new Date(at),
      responseStatus,
      error,
      retryAt: dead ? null : new Date(at + wait),
    });
    // A claim replaced meanwhile: the delivery's outcome is its successor's.
    if (!settled) return;
    metrics.countWebhookDelivery(dead ? "dead" : "failed");
    const annotations = {
      applicationId: delivery.application_id,
      endpointId: delivery.endpoint_id,
      eventId: delivery.event_id,
      eventType: delivery.event_type,
      attempt: delivery.attempts,
      error,
      responseStatus,
    };
    yield* (dead ? warnDead : warnFailing)((events) =>
      Effect.logWarning(
        dead
          ? "Webhook delivery dead-lettered after its last attempt"
          : "Webhook delivery failed; it will be retried",
      ).pipe(Effect.annotateLogs({ ...annotations, events })),
    );
  });

  const deliver = Effect.fn("WebhookDelivery.deliver")(function* (
    delivery: ClaimedDelivery,
  ) {
    // Everything an attempt waits for is inside the one bound, so it ends
    // well within the claim's lease.
    const outcome = yield* Effect.result(
      attempt(delivery).pipe(
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () => failed("timeout"),
        }),
      ),
    );
    const at = yield* Clock.currentTimeMillis;
    const held = { id: delivery.id, token: delivery.claim_token };
    if (outcome._tag === "Failure") {
      if (outcome.failure._tag === "AttemptFailed")
        return yield* recordFailure(delivery, outcome.failure);
      // Not sent: the attempt is not spent, and whoever claims the delivery
      // next sends it as the endpoint then is.
      if (yield* deliveries.release({ ...held, now: new Date(at) }))
        metrics.countWebhookDelivery("released");
      return;
    }
    const settled = yield* deliveries.delivered({
      ...held,
      at: new Date(at),
      responseStatus: outcome.success,
    });
    if (!settled) return;
    metrics.countWebhookDelivery("delivered");
    metrics.webhookDeliveryLatency.observe(
      Math.max(0, at - delivery.event_at.getTime()) / 1000,
    );
  });

  // `inFlight` names the endpoint of each delivery this gateway is sending.
  const claim = Effect.fn("WebhookDelivery.claim")(function* (
    limit: number,
    inFlight: ReadonlyArray<string>,
  ) {
    const now = yield* Clock.currentTimeMillis;
    return yield* deliveries.claim({
      now: new Date(now),
      leaseUntil: new Date(now + config.webhookTimeoutMs + LEASE_MARGIN_MS),
      limit,
      perEndpoint: endpointConcurrency(config.webhookConcurrency),
      inFlight,
    });
  });

  // One batch of recorded events into deliveries; how many events it took.
  const expand = Effect.fn("WebhookDelivery.expand")(function* () {
    const now = yield* Clock.currentTimeMillis;
    const { events } = yield* deliveries.expand(new Date(now), EXPAND_BATCH);
    return events;
  });

  return { expand, claim, deliver };
});
