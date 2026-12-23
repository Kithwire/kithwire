import { queryString } from "./query";
import {
  createTransport,
  path,
  type RequestOptions,
  type Send,
  type TransportOptions,
} from "./request";
import type {
  ApiKey,
  ApiKeyChanges,
  ApiKeyWithSecret,
  Application,
  ApplicationChanges,
  AttachmentUrl,
  AuditEvent,
  AuditQuery,
  Channel,
  ChannelChanges,
  ChannelQuery,
  CreatedOperator,
  DeploymentAuditQuery,
  IssuedSession,
  Me,
  MessagePage,
  MessageQuery,
  NewApiKey,
  NewApplication,
  NewChannel,
  NewOperator,
  NewParticipant,
  Ok,
  Operator,
  OperatorChanges,
  Page,
  PageQuery,
  Participant,
  Policy,
  Session,
  SetPasswordLink,
  User,
  UserProfile,
  UserQuery,
  UserStatus,
  NewWebhook,
  PushChanges,
  PushStatus,
  PushTestResult,
  Webhook,
  WebhookChanges,
  WebhookDelivery,
  WebhookWithSecret,
} from "./types";

const page = ({ cursor, limit }: PageQuery) => ({ cursor, limit });
const app = (id: string) => path`/applications/${id}`;
const user = (appId: string, userId: string) =>
  `${app(appId)}${path`/users/${userId}`}`;
const channel = (appId: string, channelId: string) =>
  `${app(appId)}${path`/channels/${channelId}`}`;
const auditSearch = (query: AuditQuery) =>
  queryString({
    actor_type: query.actor_type,
    actor_id: query.actor_id,
    action: query.action,
    content_reads: query.content_reads ? true : undefined,
    ...page(query),
  });

/** Deployment level: the Operator, Applications and Operators. */
const deploymentEndpoints = (send: Send) => ({
  me: (options?: RequestOptions) => send<Me>("GET", "/me", undefined, options),
  listApplications: (query: PageQuery = {}, options?: RequestOptions) =>
    send<Page<Application>>(
      "GET",
      `/applications${queryString(page(query))}`,
      undefined,
      options,
    ),
  createApplication: (body: NewApplication) =>
    send<Application>("POST", "/applications", body),
  listOperators: (query: PageQuery = {}, options?: RequestOptions) =>
    send<Page<Operator>>(
      "GET",
      `/operators${queryString(page(query))}`,
      undefined,
      options,
    ),
  inviteOperator: (body: NewOperator) =>
    send<CreatedOperator>("POST", "/operators", body),
  updateOperator: (operatorId: string, changes: OperatorChanges) =>
    send<Operator>("PATCH", path`/operators/${operatorId}`, changes),
  operatorResetLink: (operatorId: string) =>
    send<SetPasswordLink>(
      "POST",
      path`/operators/${operatorId}/reset-link`,
      {},
    ),
  /** The deployment audit log (owner only): rows that belong to no Application. */
  deploymentAuditEvents: (
    query: DeploymentAuditQuery = {},
    options?: RequestOptions,
  ) =>
    send<Page<AuditEvent>>(
      "GET",
      `/audit-events${auditSearch(query)}`,
      undefined,
      options,
    ),
});

/** An Application's settings, policy and API keys. */
const applicationEndpoints = (send: Send) => ({
  application: (appId: string, options?: RequestOptions) =>
    send<Application>("GET", app(appId), undefined, options),
  updateApplication: (appId: string, changes: ApplicationChanges) =>
    send<Application>("PATCH", app(appId), changes),
  policy: (appId: string, options?: RequestOptions) =>
    send<Policy>("GET", `${app(appId)}/policy`, undefined, options),
  replacePolicy: (appId: string, policy: Policy) =>
    send<Policy>("PUT", `${app(appId)}/policy`, policy),
  listApiKeys: (
    appId: string,
    query: PageQuery = {},
    options?: RequestOptions,
  ) =>
    send<Page<ApiKey>>(
      "GET",
      `${app(appId)}/api-keys${queryString(page(query))}`,
      undefined,
      options,
    ),
  createApiKey: (appId: string, body: NewApiKey) =>
    send<ApiKeyWithSecret>("POST", `${app(appId)}/api-keys`, body),
  updateApiKey: (appId: string, keyId: string, changes: ApiKeyChanges) =>
    send<ApiKey>("PATCH", `${app(appId)}${path`/api-keys/${keyId}`}`, changes),
  revokeApiKey: (appId: string, keyId: string) =>
    send<void>("DELETE", `${app(appId)}${path`/api-keys/${keyId}`}`),
  rollApiKey: (appId: string, keyId: string) =>
    send<ApiKeyWithSecret>(
      "POST",
      `${app(appId)}${path`/api-keys/${keyId}/roll`}`,
      {},
    ),
});

const webhook = (appId: string, webhookId: string) =>
  `${app(appId)}${path`/webhooks/${webhookId}`}`;

/** An Application's webhook endpoints and their deliveries. */
const webhookEndpoints = (send: Send) => ({
  /** One page: an Application has at most 20 endpoints. */
  listWebhooks: (appId: string, options?: RequestOptions) =>
    send<Page<Webhook>>("GET", `${app(appId)}/webhooks`, undefined, options),
  createWebhook: (appId: string, body: NewWebhook) =>
    send<WebhookWithSecret>("POST", `${app(appId)}/webhooks`, body),
  webhook: (appId: string, webhookId: string, options?: RequestOptions) =>
    send<Webhook>("GET", webhook(appId, webhookId), undefined, options),
  updateWebhook: (appId: string, webhookId: string, changes: WebhookChanges) =>
    send<Webhook>("PATCH", webhook(appId, webhookId), changes),
  rollWebhookSecret: (appId: string, webhookId: string) =>
    send<WebhookWithSecret>(
      "POST",
      `${webhook(appId, webhookId)}/roll-secret`,
      {},
    ),
  deleteWebhook: (appId: string, webhookId: string) =>
    send<void>("DELETE", webhook(appId, webhookId)),
  webhookDeliveries: (
    appId: string,
    webhookId: string,
    query: PageQuery = {},
    options?: RequestOptions,
  ) =>
    send<Page<WebhookDelivery>>(
      "GET",
      `${webhook(appId, webhookId)}/deliveries${queryString(page(query))}`,
      undefined,
      options,
    ),
  redeliverWebhook: (appId: string, webhookId: string, deliveryId: number) =>
    send<WebhookDelivery>(
      "POST",
      `${webhook(appId, webhookId)}${path`/deliveries/${String(deliveryId)}/redeliver`}`,
      {},
    ),
});

/** An Application's Firebase credentials and push settings. */
const pushEndpoints = (send: Send) => ({
  push: (appId: string, options?: RequestOptions) =>
    send<PushStatus>("GET", `${app(appId)}/push`, undefined, options),
  savePush: (appId: string, changes: PushChanges) =>
    send<PushStatus>("PUT", `${app(appId)}/push`, changes),
  deletePush: (appId: string) => send<void>("DELETE", `${app(appId)}/push`),
  testPush: (appId: string, userId: string) =>
    send<PushTestResult>("POST", `${app(appId)}/push/test`, {
      user_id: userId,
    }),
});

/** Users and their Sessions. */
const userEndpoints = (send: Send) => ({
  listUsers: (appId: string, query: UserQuery = {}, options?: RequestOptions) =>
    send<Page<User>>(
      "GET",
      `${app(appId)}/users${queryString({ q: query.q, status: query.status, ...page(query) })}`,
      undefined,
      options,
    ),
  user: (appId: string, userId: string, options?: RequestOptions) =>
    send<User>("GET", user(appId, userId), undefined, options),
  upsertUser: (appId: string, userId: string, profile: UserProfile) =>
    send<User>("PUT", user(appId, userId), profile),
  setUserStatus: (appId: string, userId: string, status: UserStatus) =>
    send<User>("PATCH", user(appId, userId), { status }),
  userSessions: (
    appId: string,
    userId: string,
    query: PageQuery = {},
    options?: RequestOptions,
  ) =>
    send<Page<Session>>(
      "GET",
      `${user(appId, userId)}/sessions${queryString(page(query))}`,
      undefined,
      options,
    ),
  issueSession: (appId: string, userId: string, expiresAt?: number) =>
    send<IssuedSession>(
      "POST",
      `${user(appId, userId)}/session-tokens`,
      expiresAt === undefined ? {} : { expires_at: expiresAt },
    ),
  revokeUserSessions: (appId: string, userId: string) =>
    send<Ok>("POST", `${user(appId, userId)}/session-tokens/revoke`, {}),
  revokeSession: (appId: string, sessionId: string) =>
    send<void>("DELETE", `${app(appId)}${path`/sessions/${sessionId}`}`),
});

/** Channels and their Participants and Channel admins. */
const channelEndpoints = (send: Send) => ({
  listChannels: (
    appId: string,
    query: ChannelQuery = {},
    options?: RequestOptions,
  ) =>
    send<Page<Channel>>(
      "GET",
      `${app(appId)}/channels${queryString({ type: query.type, status: query.status, sort: query.sort, ...page(query) })}`,
      undefined,
      options,
    ),
  createChannel: (appId: string, body: NewChannel) =>
    send<Channel>("POST", `${app(appId)}/channels`, body),
  channel: (appId: string, channelId: string, options?: RequestOptions) =>
    send<Channel>("GET", channel(appId, channelId), undefined, options),
  updateChannel: (appId: string, channelId: string, changes: ChannelChanges) =>
    send<Channel>("PATCH", channel(appId, channelId), changes),
  participants: (
    appId: string,
    channelId: string,
    query: PageQuery = {},
    options?: RequestOptions,
  ) =>
    send<Page<Participant>>(
      "GET",
      `${channel(appId, channelId)}/participants${queryString(page(query))}`,
      undefined,
      options,
    ),
  addParticipant: (appId: string, channelId: string, body: NewParticipant) =>
    send<Ok>("POST", `${channel(appId, channelId)}/participants`, body),
  removeParticipant: (appId: string, channelId: string, userId: string) =>
    send<void>(
      "DELETE",
      `${channel(appId, channelId)}${path`/participants/${userId}`}`,
    ),
  assignAdmin: (appId: string, channelId: string, userId: string) =>
    send<Ok>("PUT", `${channel(appId, channelId)}${path`/admins/${userId}`}`),
  removeAdmin: (appId: string, channelId: string, userId: string) =>
    send<void>(
      "DELETE",
      `${channel(appId, channelId)}${path`/admins/${userId}`}`,
    ),
});

/** Message history and attachments (Content reads), deletion and the audit log. */
const contentEndpoints = (send: Send) => ({
  /**
   * One page of history: a Content read, which the gateway records itself
   * (once per Operator and Channel within ten minutes).
   */
  messages: (
    appId: string,
    channelId: string,
    query: MessageQuery = {},
    options?: RequestOptions,
  ) =>
    send<MessagePage>(
      "GET",
      `${channel(appId, channelId)}/messages${queryString({
        before: query.before,
        after: query.after,
        limit: query.limit,
      })}`,
      undefined,
      options,
    ),
  deleteMessage: (appId: string, channelId: string, messageId: string) =>
    send<void>(
      "DELETE",
      `${channel(appId, channelId)}${path`/messages/${messageId}`}`,
    ),
  attachmentUrl: (appId: string, channelId: string, attachmentId: string) =>
    send<AttachmentUrl>(
      "GET",
      `${channel(appId, channelId)}${path`/attachments/${attachmentId}/url`}`,
    ),
  auditEvents: (
    appId: string,
    query: AuditQuery = {},
    options?: RequestOptions,
  ) =>
    send<Page<AuditEvent>>(
      "GET",
      `${app(appId)}/audit-events${auditSearch(query)}`,
      undefined,
      options,
    ),
});

/**
 * One typed method per Admin API endpoint (spec "Admin API (`/admin/v1`)").
 * Application-level methods take the Application id first.
 */
export function createAdminClient(options: TransportOptions) {
  const send = createTransport(options);
  return {
    ...deploymentEndpoints(send),
    ...applicationEndpoints(send),
    ...webhookEndpoints(send),
    ...pushEndpoints(send),
    ...userEndpoints(send),
    ...channelEndpoints(send),
    ...contentEndpoints(send),
  };
}

export type AdminClient = ReturnType<typeof createAdminClient>;
