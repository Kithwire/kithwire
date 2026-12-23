import {
  createAdminHttp,
  type KithwireServerDeps,
  type KithwireServerOptions,
  resolveDeps,
} from "./http";
import {
  type ApiKeysResource,
  createApiKeysResource,
} from "./resources/api-keys";
import {
  type ApplicationResource,
  createApplicationResource,
  createPolicyResource,
  type PolicyResource,
} from "./resources/application";
import {
  type ChannelsResource,
  createChannelsResource,
} from "./resources/channels";
import {
  type AuditEventsResource,
  createAuditEventsResource,
} from "./resources/content";
import {
  createSessionsResource,
  createUsersResource,
  type SessionsResource,
  type UsersResource,
} from "./resources/users";
import { createPushResource, type PushResource } from "./resources/push";
import {
  createWebhooksResource,
  type WebhooksResource,
} from "./resources/webhooks";

/**
 * One Application's Admin API, as an API key of that Application may call it.
 * A group takes the ids of its own resources; what belongs to one User or one
 * Channel is nested under it and takes that id first: `users.sessions`,
 * `channels.participants`, `channels.admins`, `channels.messages`,
 * `webhooks.deliveries`.
 */
export interface KithwireServer {
  readonly application: ApplicationResource;
  readonly policy: PolicyResource;
  readonly users: UsersResource;
  readonly sessions: SessionsResource;
  readonly channels: ChannelsResource;
  readonly auditEvents: AuditEventsResource;
  readonly apiKeys: ApiKeysResource;
  readonly webhooks: WebhooksResource;
  readonly push: PushResource;
}

/**
 * A client of the Kithwire Admin API for one Application. Keep it, and the API
 * key it holds, on your server: a browser or app gets only the session tokens
 * `users.sessions.issue` returns. It reads nothing from the environment.
 * `deps` substitutes timers, clock and randomness in tests.
 */
export function createKithwireServer(
  options: KithwireServerOptions,
  deps?: Partial<KithwireServerDeps>,
): KithwireServer {
  const http = createAdminHttp(options, resolveDeps(deps));
  return {
    application: createApplicationResource(http),
    policy: createPolicyResource(http),
    users: createUsersResource(http),
    sessions: createSessionsResource(http),
    channels: createChannelsResource(http),
    auditEvents: createAuditEventsResource(http),
    apiKeys: createApiKeysResource(http),
    webhooks: createWebhooksResource(http),
    push: createPushResource(http),
  };
}
