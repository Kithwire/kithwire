import { randomUUID } from "node:crypto";
import { Clock, Effect, Option, Redacted } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import {
  type AdminActor,
  actorLabel,
  adminDecision,
} from "../../auth/admin-access";
import { GatewayConfig } from "../../config";
import {
  type DeliveryRow,
  WebhookDeliveryRepository,
} from "../../db/webhook-deliveries";
import {
  WEBHOOK_ENDPOINTS_MAX,
  type WebhookEndpointRow,
  WebhookEndpointRepository,
} from "../../db/webhook-endpoints";
import { wireId } from "../../validation/schemas";
import {
  type DestinationProblem,
  WebhookDestinations,
} from "../../webhooks/destination";
import {
  isWebhookEventType,
  WEBHOOK_EVENT_TYPES,
  type WebhookEventType,
} from "../../webhooks/events";
import {
  generateWebhookSecret,
  sealWebhookSecret,
} from "../../webhooks/secrets";
import { WebhookWake } from "../../webhooks/wake";
import { RestApi } from "../api/api";
import { CurrentAdmin } from "../api/admin-authorization";
import { ADMIN_PAGE_DEFAULT } from "../api/admin-pages";
import type { AdminWebhooksApi } from "../api/admin-webhooks-api";
import type { RequestOf } from "../api/request-of";
import { BadRequest, Forbidden, NotFound } from "../api/rest-errors";
import { recordAudit } from "./admin-audit";
import { nextKeyCursor, readKeyCursor } from "./admin-cursors";

type Request<Name extends keyof (typeof AdminWebhooksApi)["endpoints"]> =
  RequestOf<typeof AdminWebhooksApi, Name>;

const endpointNotFound = () =>
  new NotFound({ error: "Webhook endpoint not found" });

// The audit's rule: nobody without Content-read authority may
// cause Message content to be sent to a URL they choose. So an endpoint is
// left with include_content only by an actor that also holds messages.read;
// anyone with webhooks.manage may still stop the flow.
const contentRefused = () =>
  new Forbidden({
    error:
      "An endpoint with include_content can only be created or changed by a caller that also holds messages.read",
  });

const PROBLEMS: Readonly<Record<DestinationProblem, string>> = {
  invalid_url: "url must be an http(s) URL of at most 2048 characters",
  https_required: "url must use https",
  credentials_in_url: "url must not contain credentials",
  non_public_address:
    "url must not point to a loopback, private, link-local or otherwise non-public address",
};

const DELIVERY_ID = /^[1-9]\d{0,15}$/;

// Once each, in the order of the event list.
const normalized = (events: ReadonlyArray<WebhookEventType>) =>
  WEBHOOK_EVENT_TYPES.filter((type) => events.includes(type));

const body = (endpoint: WebhookEndpointRow) => ({
  id: endpoint.id,
  url: endpoint.url,
  description: endpoint.description,
  events: endpoint.events.filter(isWebhookEventType),
  enabled: endpoint.enabled,
  include_content: endpoint.include_content,
  created_by: endpoint.created_by,
  created_at: endpoint.created_at,
  updated_at: endpoint.updated_at,
  secret_rolled_at: endpoint.secret_rolled_at,
});

const deliveryBody = (delivery: DeliveryRow) => ({
  id: delivery.id,
  event_id: delivery.event_id,
  event_type: delivery.event_type,
  channel_id: delivery.channel_id,
  status: delivery.status,
  attempts: delivery.attempts,
  event_at: delivery.event_at,
  next_attempt_at: delivery.next_attempt_at,
  last_attempt_at: delivery.last_attempt_at,
  response_status: delivery.response_status,
  last_error: delivery.last_error,
  delivered_at: delivery.delivered_at,
});

const readsContent = (actor: AdminActor, app: string) =>
  adminDecision(actor, "messages.read", app).allowed;

// What the audit row of every endpoint mutation records beyond its path:
// which endpoint, whether content flows, and to which host (never the path
// or query, which may hold a receiver's own token). After a delete this row
// is the only record of where the endpoint sent.
const recordEndpoint = (
  endpoint: WebhookEndpointRow,
  more: Readonly<Record<string, string>> = {},
) =>
  recordAudit({
    created: {
      webhook_id: endpoint.id,
      destination: URL.canParse(endpoint.url) ? new URL(endpoint.url).host : "",
      include_content: String(endpoint.include_content),
      enabled: String(endpoint.enabled),
      ...more,
    },
  });

const makeRequireDestination = Effect.gen(function* () {
  const destinations = yield* WebhookDestinations;
  return (url: string) =>
    destinations
      .validate(url)
      .pipe(
        Effect.catchTag("DestinationRefused", ({ problem }) =>
          Effect.fail(new BadRequest({ error: PROBLEMS[problem] })),
        ),
      );
});

const makeSealedSecret = Effect.gen(function* () {
  const config = yield* GatewayConfig;
  return (endpointId: string) => {
    const secret = generateWebhookSecret();
    return {
      secret,
      ...sealWebhookSecret(
        Redacted.value(config.signingKeys),
        endpointId,
        secret,
      ),
    };
  };
});

const makeCreate = Effect.gen(function* () {
  const endpoints = yield* WebhookEndpointRepository;
  const requireDestination = yield* makeRequireDestination;
  const sealedSecret = yield* makeSealedSecret;
  return Effect.fn("WebhookHandlers.create")(function* ({
    params,
    payload,
  }: Request<"create">) {
    const { actor } = yield* CurrentAdmin;
    const includeContent = payload.include_content ?? false;
    if (includeContent && !readsContent(actor, params.app))
      return yield* contentRefused();
    yield* requireDestination(payload.url);
    const id = randomUUID();
    const { secret, kid, sealed } = sealedSecret(id);
    const created = yield* endpoints.create({
      id,
      applicationId: params.app,
      url: payload.url,
      description: payload.description ?? "",
      events: normalized(payload.events),
      enabled: payload.enabled ?? true,
      includeContent,
      secretKid: kid,
      secretSealed: sealed,
      createdBy: actorLabel(actor),
    });
    if (Option.isNone(created))
      return yield* new BadRequest({
        error: `An Application has at most ${WEBHOOK_ENDPOINTS_MAX} webhook endpoints`,
      });
    yield* recordEndpoint(created.value);
    return { ...body(created.value), secret };
  });
});

const makeUpdate = Effect.gen(function* () {
  const endpoints = yield* WebhookEndpointRepository;
  const requireDestination = yield* makeRequireDestination;
  return Effect.fn("WebhookHandlers.update")(function* ({
    params,
    payload,
  }: Request<"update">) {
    const { actor } = yield* CurrentAdmin;
    const current = yield* endpoints.find(params.app, params.webhookId);
    if (Option.isNone(current)) return yield* endpointNotFound();
    // Turning an endpoint off, and nothing else, is always allowed.
    const onlyDisables =
      payload.enabled === false && Object.keys(payload).length === 1;
    const contentAllowed = onlyDisables || readsContent(actor, params.app);
    const includeContent =
      payload.include_content ?? current.value.include_content;
    if (includeContent && !contentAllowed) return yield* contentRefused();
    if (payload.url !== undefined) yield* requireDestination(payload.url);
    const updated = yield* endpoints.update(
      params.app,
      params.webhookId,
      {
        url: payload.url,
        description: payload.description,
        events:
          payload.events === undefined ? undefined : normalized(payload.events),
        enabled: payload.enabled,
        includeContent: payload.include_content,
      },
      contentAllowed,
    );
    // The guarded statement changed nothing: the endpoint was deleted, or
    // gained include_content, meanwhile.
    if (Option.isNone(updated))
      return Option.isSome(yield* endpoints.find(params.app, params.webhookId))
        ? yield* contentRefused()
        : yield* endpointNotFound();
    yield* recordEndpoint(updated.value);
    return body(updated.value);
  });
});

const makeRollSecret = Effect.gen(function* () {
  const endpoints = yield* WebhookEndpointRepository;
  const sealedSecret = yield* makeSealedSecret;
  return Effect.fn("WebhookHandlers.rollSecret")(function* ({
    params,
  }: Request<"rollSecret">) {
    const { secret, kid, sealed } = sealedSecret(params.webhookId);
    const rolled = yield* endpoints.roll(params.app, params.webhookId, {
      kid,
      sealed,
    });
    if (Option.isNone(rolled)) return yield* endpointNotFound();
    yield* recordEndpoint(rolled.value);
    return { ...body(rolled.value), secret };
  });
});

const makeDeliveries = Effect.gen(function* () {
  const endpoints = yield* WebhookEndpointRepository;
  const deliveries = yield* WebhookDeliveryRepository;
  const wake = yield* WebhookWake;
  const requireEndpoint = Effect.fn("WebhookHandlers.requireEndpoint")(
    function* (app: string, id: string) {
      const endpoint = yield* endpoints.find(app, id);
      if (Option.isNone(endpoint)) return yield* endpointNotFound();
      return endpoint.value;
    },
  );
  return {
    listDeliveries: Effect.fn("WebhookHandlers.listDeliveries")(function* ({
      params,
      query,
    }: Request<"listDeliveries">) {
      const before = yield* readKeyCursor(query.cursor, (key) =>
        DELIVERY_ID.test(key),
      );
      yield* requireEndpoint(params.app, params.webhookId);
      const page = yield* deliveries.list(
        params.app,
        params.webhookId,
        before === undefined ? undefined : Number(before),
        query.limit ?? ADMIN_PAGE_DEFAULT,
      );
      return {
        items: page.items.map(deliveryBody),
        next_cursor: nextKeyCursor(
          page.next === undefined ? undefined : String(page.next),
        ),
      };
    }),
    redeliver: Effect.fn("WebhookHandlers.redeliver")(function* ({
      params,
    }: Request<"redeliver">) {
      const redelivery = yield* deliveries.redeliver(
        params.app,
        params.webhookId,
        wireId(params.deliveryId),
        new Date(yield* Clock.currentTimeMillis),
      );
      if (Option.isNone(redelivery)) return yield* endpointNotFound();
      const { endpoint, delivery } = redelivery.value;
      if (Option.isNone(delivery))
        return yield* new NotFound({ error: "Webhook delivery not found" });
      // The endpoint the delivery is now queued for, as the audit records it.
      yield* recordEndpoint(endpoint, {
        delivery_id: String(delivery.value.id),
        event_id: delivery.value.event_id,
      });
      yield* wake.signal;
      return deliveryBody(delivery.value);
    }),
  };
});

const makeReads = Effect.gen(function* () {
  const endpoints = yield* WebhookEndpointRepository;
  return {
    list: Effect.fn("WebhookHandlers.list")(function* ({
      params,
    }: Request<"list">) {
      const items = yield* endpoints.list(params.app);
      return { items: items.map(body), next_cursor: null };
    }),
    get: Effect.fn("WebhookHandlers.get")(function* ({
      params,
    }: Request<"get">) {
      const endpoint = yield* endpoints.find(params.app, params.webhookId);
      if (Option.isNone(endpoint)) return yield* endpointNotFound();
      return body(endpoint.value);
    }),
    remove: Effect.fn("WebhookHandlers.remove")(function* ({
      params,
    }: Request<"remove">) {
      const removed = yield* endpoints.remove(params.app, params.webhookId);
      if (Option.isNone(removed)) return yield* endpointNotFound();
      yield* recordEndpoint(removed.value);
    }),
  };
});

export const WebhookHandlers = HttpApiBuilder.group(
  RestApi,
  "webhooks",
  (handlers) =>
    Effect.map(
      Effect.all({
        reads: makeReads,
        create: makeCreate,
        update: makeUpdate,
        rollSecret: makeRollSecret,
        deliveries: makeDeliveries,
      }),
      ({ reads, create, update, rollSecret, deliveries }) =>
        handlers.handleAll({
          ...reads,
          create,
          update,
          rollSecret,
          ...deliveries,
        }),
    ),
);
