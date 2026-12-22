import type { AdminHttp, RequestOptions } from "../http";
import { walkPages } from "../pagination";
import type {
  NewWebhook,
  Page,
  PageParams,
  WalkParams,
  Webhook,
  WebhookChanges,
  WebhookDelivery,
  WebhookWithSecret,
} from "../types";
import * as wire from "../wire";

/** The deliveries of one endpoint. Grant: `webhooks.manage`. */
export interface WebhookDeliveriesResource {
  /** One page of the endpoint's deliveries, newest first. */
  list(
    webhookId: string,
    params?: PageParams,
    options?: RequestOptions,
  ): Promise<Page<WebhookDelivery>>;
  /** Every delivery of the endpoint still kept, newest first. */
  listAll(
    webhookId: string,
    params?: WalkParams<PageParams>,
    options?: RequestOptions,
  ): AsyncGenerator<WebhookDelivery>;
  /**
   * Sends the event again, with the same event id and its attempts anew; a
   * request still in flight for it no longer settles it. Never retried: a
   * repeat after a redelivery that was already sent sends the event again.
   */
  redeliver(
    webhookId: string,
    deliveryId: number,
    options?: RequestOptions,
  ): Promise<WebhookDelivery>;
}

/**
 * The Application's webhook endpoints (docs/webhooks.md). Every method needs
 * `webhooks.manage`; `includeContent: true` needs `messages.read` as well.
 * Verify what Kithwire sends with `verifyWebhookSignature` from
 * `@kithwire/server/webhooks`.
 */
export interface WebhooksResource {
  /** Every endpoint of the Application (at most 20), in one answer. */
  list(options?: RequestOptions): Promise<Webhook[]>;
  get(webhookId: string, options?: RequestOptions): Promise<Webhook>;
  /** The signing secret is in the answer, this once. Never retried. */
  create(
    webhook: NewWebhook,
    options?: RequestOptions,
  ): Promise<WebhookWithSecret>;
  /**
   * Changes the endpoint. It holds for every request not yet sent, retries
   * included; events from before it was enabled or subscribed are not sent.
   */
  update(
    webhookId: string,
    changes: WebhookChanges,
    options?: RequestOptions,
  ): Promise<Webhook>;
  /** A new secret; the old one stops signing at once. Never retried. */
  rollSecret(
    webhookId: string,
    options?: RequestOptions,
  ): Promise<WebhookWithSecret>;
  /**
   * Deletes the endpoint and its deliveries. Never retried: a second deletion
   * answers 404 like an unknown endpoint.
   */
  remove(webhookId: string, options?: RequestOptions): Promise<void>;
  readonly deliveries: WebhookDeliveriesResource;
}

const createDeliveriesResource = (
  http: AdminHttp,
): WebhookDeliveriesResource => {
  const list: WebhookDeliveriesResource["list"] = (
    webhookId,
    params = {},
    options,
  ) =>
    http.call(
      "webhooks.listDeliveries",
      () => ({ params: { webhookId }, query: wire.encode.page(params) }),
      wire.webhookDeliveryPage,
      options,
    );
  return {
    list,
    listAll: (webhookId, params = {}, options) =>
      walkPages((cursor) => list(webhookId, { ...params, cursor }, options)),
    redeliver: (webhookId, deliveryId, options) =>
      http.call(
        "webhooks.redeliver",
        () => ({ params: { webhookId, deliveryId: String(deliveryId) } }),
        wire.webhookDelivery,
        options,
      ),
  };
};

export const createWebhooksResource = (http: AdminHttp): WebhooksResource => ({
  list: (options) =>
    http.call(
      "webhooks.list",
      () => ({ params: {} }),
      wire.webhookList,
      options,
    ),
  get: (webhookId, options) =>
    http.call(
      "webhooks.get",
      () => ({ params: { webhookId } }),
      wire.webhook,
      options,
    ),
  create: (webhook, options) =>
    http.call(
      "webhooks.create",
      () => ({ params: {}, body: wire.encode.newWebhook(webhook) }),
      wire.webhookWithSecret,
      options,
    ),
  update: (webhookId, changes, options) =>
    http.call(
      "webhooks.update",
      () => ({
        params: { webhookId },
        body: wire.encode.webhookChanges(changes),
      }),
      wire.webhook,
      options,
    ),
  rollSecret: (webhookId, options) =>
    http.call(
      "webhooks.rollSecret",
      () => ({ params: { webhookId } }),
      wire.webhookWithSecret,
      options,
    ),
  remove: (webhookId, options) =>
    http.call(
      "webhooks.remove",
      () => ({ params: { webhookId } }),
      wire.none,
      options,
    ),
  deliveries: createDeliveriesResource(http),
});
