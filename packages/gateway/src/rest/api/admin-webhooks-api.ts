import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";
import { DeliveryStatus } from "../../db/webhook-deliveries";
import { WEBHOOK_URL_MAX } from "../../webhooks/destination";
import { WEBHOOK_EVENT_TYPES } from "../../webhooks/events";
import {
  ADMIN_APPLICATION_PATH,
  ADMIN_ERRORS,
  AdminApplicationId,
} from "./admin-api";
import { AdminAuthorization } from "./admin-authorization";
import { AdminPageQuery, adminPage } from "./admin-pages";
import { NO_QUERY, text, Uuid, WireIdText } from "./wire-schemas";

export const WEBHOOK_DESCRIPTION_MAX = 200;

// At least one event, each once.
const Events = Schema.Array(Schema.Literals(WEBHOOK_EVENT_TYPES)).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(WEBHOOK_EVENT_TYPES.length),
);
// Whether the gateway may send to it is decided by the handler
// (webhooks/destination.ts): the rules depend on the deployment.
const Url = text(WEBHOOK_URL_MAX);
const Description = Schema.String.check(
  Schema.isMaxCodePoints(WEBHOOK_DESCRIPTION_MAX),
);

// A webhook endpoint as the Admin API shows it: never its signing secret.
export const WebhookBody = Schema.Struct({
  id: Uuid,
  url: Schema.String,
  description: Schema.String,
  events: Events,
  enabled: Schema.Boolean,
  // Message bodies, custom metadata and attachment names are sent only when
  // true; setting it needs `messages.read` as well as `webhooks.manage`.
  include_content: Schema.Boolean,
  // Who created it: `operator:<id>` or `api_key:<id>`.
  created_by: Schema.NullOr(Schema.String),
  created_at: Schema.Date,
  updated_at: Schema.Date,
  secret_rolled_at: Schema.Date,
});

// Creating an endpoint or rolling its secret answers the secret, this once.
export const WebhookWithSecret = Schema.Struct({
  ...WebhookBody.fields,
  secret: Schema.String,
});

// One event's delivery to one endpoint: its state, never the event's data.
export const WebhookDeliveryBody = Schema.Struct({
  id: Schema.Int,
  // Shared by an event's deliveries to every endpoint, and by its retries.
  event_id: Uuid,
  event_type: Schema.String,
  channel_id: Schema.NullOr(Uuid),
  status: DeliveryStatus,
  attempts: Schema.Int,
  event_at: Schema.Date,
  // When a pending delivery is due (while a request is in flight, the end of
  // its lease); null once it is delivered or dead.
  next_attempt_at: Schema.NullOr(Schema.Date),
  // When the last request was sent.
  last_attempt_at: Schema.NullOr(Schema.Date),
  // The last response's HTTP status, when there was a response.
  response_status: Schema.NullOr(Schema.Int),
  // Why the last attempt failed: a class such as `timeout` or `http_status`,
  // or `expired` for a delivery given up on after the retention period.
  last_error: Schema.NullOr(Schema.String),
  delivered_at: Schema.NullOr(Schema.Date),
});

const base = `${ADMIN_APPLICATION_PATH}/webhooks`;
const endpoint = `${base}/:webhookId`;
const app = AdminApplicationId;
const endpointParams = { app, webhookId: Uuid };

// An Application's webhook endpoints and their deliveries (// docs/webhooks.md); every endpoint needs `webhooks.manage`.
export class AdminWebhooksApi extends HttpApiGroup.make("webhooks")
  .add(
    // Every endpoint in one answer (`next_cursor` is always null): each one
    // is sent to, so none may be out of sight.
    HttpApiEndpoint.get("list", base, {
      params: { app },
      query: NO_QUERY,
      success: adminPage(WebhookBody),
      error: ADMIN_ERRORS,
    }),
    HttpApiEndpoint.post("create", base, {
      params: { app },
      query: NO_QUERY,
      payload: Schema.Struct({
        url: Url,
        events: Events,
        description: Schema.optionalKey(Description),
        enabled: Schema.optionalKey(Schema.Boolean),
        include_content: Schema.optionalKey(Schema.Boolean),
      }),
      success: WebhookWithSecret.pipe(HttpApiSchema.status(201)),
      error: ADMIN_ERRORS,
    }),
    HttpApiEndpoint.get("get", endpoint, {
      params: endpointParams,
      query: NO_QUERY,
      success: WebhookBody,
      error: ADMIN_ERRORS,
    }),
    HttpApiEndpoint.patch("update", endpoint, {
      params: endpointParams,
      query: NO_QUERY,
      payload: Schema.Struct({
        url: Schema.optionalKey(Url),
        events: Schema.optionalKey(Events),
        description: Schema.optionalKey(Description),
        enabled: Schema.optionalKey(Schema.Boolean),
        include_content: Schema.optionalKey(Schema.Boolean),
      }).check(Schema.isMinProperties(1)),
      success: WebhookBody,
      error: ADMIN_ERRORS,
    }),
    // A new secret in place; the old one stops signing with the commit.
    HttpApiEndpoint.post("rollSecret", `${endpoint}/roll-secret`, {
      params: endpointParams,
      query: NO_QUERY,
      success: WebhookWithSecret,
      error: ADMIN_ERRORS,
    }),
    HttpApiEndpoint.delete("remove", endpoint, {
      params: endpointParams,
      query: NO_QUERY,
      error: ADMIN_ERRORS,
    }),
    // Newest first.
    HttpApiEndpoint.get("listDeliveries", `${endpoint}/deliveries`, {
      params: endpointParams,
      query: AdminPageQuery,
      success: adminPage(WebhookDeliveryBody),
      error: ADMIN_ERRORS,
    }),
    // Sends the event again, with the same event id and its attempts anew.
    // A request still in flight for it no longer settles it.
    HttpApiEndpoint.post(
      "redeliver",
      `${endpoint}/deliveries/:deliveryId/redeliver`,
      {
        params: { ...endpointParams, deliveryId: WireIdText },
        query: NO_QUERY,
        success: WebhookDeliveryBody,
        error: ADMIN_ERRORS,
      },
    ),
  )
  .middleware(AdminAuthorization) {}
