// The one boundary between this SDK's camelCase types (types.ts) and the
// Admin API's snake_case wire (generated/admin-api.ts). Responses are checked
// field by field before they are converted; requests are built as the wire
// types, so a contract change that this module does not follow fails to compile.
import {
  array,
  boolean,
  type Check,
  epochMillis,
  integer,
  jsonObject,
  literal,
  nothing,
  nullable,
  object,
  optional,
  string,
  timestamp,
} from "./checks";
import type { WireBody, WireQuery, WireSuccess } from "./operations";
import { epochMillisOf, isoOf } from "./timestamps";
import type {
  ApiKey,
  ApiKeyChanges,
  ApiKeyWithSecret,
  Application,
  ApplicationChanges,
  Attachment,
  AttachmentUrl,
  AuditEvent,
  Channel,
  ChannelChanges,
  ChannelParticipant,
  ChannelWithParticipants,
  IssuedSession,
  IssueSessionOptions,
  ListAuditEventsParams,
  ListChannelsParams,
  ListMessagesParams,
  ListUsersParams,
  Message,
  MessagePage,
  NewApiKey,
  NewChannel,
  NewParticipant,
  Page,
  PageParams,
  Participant,
  Policy,
  Session,
  User,
  UserProfile,
  PushChanges,
  PushStatus,
  PushTestResult,
  Webhook,
  WebhookChanges,
  WebhookDelivery,
  WebhookWithSecret,
  NewWebhook,
} from "./types";

/** Checks a response body as its wire type, then converts it. */
export interface Decoder<Wire, Domain> {
  readonly check: Check<Wire>;
  readonly convert: (wire: Wire) => Domain;
}

const decoder = <Wire, Domain>(
  check: Check<Wire>,
  convert: (wire: Wire) => Domain,
): Decoder<Wire, Domain> => ({ check, convert });

type WirePage<Item> = {
  readonly items: readonly Item[];
  readonly next_cursor: string | null;
};

const pageOf = <Wire, Domain>({
  check,
  convert,
}: Decoder<Wire, Domain>): Decoder<WirePage<Wire>, Page<Domain>> =>
  decoder(
    object<WirePage<Wire>>({
      items: array(check),
      next_cursor: nullable(string),
    }),
    (wire) => ({
      items: wire.items.map(convert),
      nextCursor: wire.next_cursor,
    }),
  );

const metadata = nullable(jsonObject);

/** A 204: no body. */
export const none = decoder(nothing, () => undefined);

/** `{ ok: true }`, which says no more than the status did. */
export const acknowledged = decoder(
  object<{ readonly ok: true }>({ ok: literal(true) }),
  () => undefined,
);

type WireApplication = WireSuccess<"application.get">;

export const application: Decoder<WireApplication, Application> = decoder(
  object<WireApplication>({
    id: string,
    name: string,
    session_ttl_seconds: integer,
    session_max_ttl_seconds: integer,
    created_at: timestamp,
    updated_at: timestamp,
  }),
  (wire) => ({
    id: wire.id,
    name: wire.name,
    sessionTtlSeconds: wire.session_ttl_seconds,
    sessionMaxTtlSeconds: wire.session_max_ttl_seconds,
    createdAt: wire.created_at,
    updatedAt: wire.updated_at,
  }),
);

type WirePolicy = WireSuccess<"admin.getPolicy">;
type WireRules = NonNullable<WirePolicy["allow"]>;

const clientActions = array(
  literal(
    "channel.read",
    "channel.list",
    "message.send",
    "message.update_own",
    "message.delete_own",
    "message.delete_any",
    "channel.create",
    "channel.update",
    "member.add",
    "member.remove",
    "member.leave",
  ),
);

const rulesCheck = optional(
  nullable(
    object<WireRules>({
      member: optional(nullable(clientActions)),
      admin: optional(nullable(clientActions)),
    }),
  ),
);

// A policy reads the same on both sides: its keys are single words.
export const policy: Decoder<WirePolicy, Policy> = decoder(
  object<WirePolicy>({
    preset: literal("server_managed", "collaborative"),
    allow: rulesCheck,
    deny: rulesCheck,
  }),
  (wire) => wire,
);

type WireUser = WireSuccess<"directory.getUser">;

export const user: Decoder<WireUser, User> = decoder(
  object<WireUser>({
    application_id: string,
    id: string,
    nickname: nullable(string),
    profile_url: nullable(string),
    metadata: jsonObject,
    status: literal("active", "disabled"),
    rate_limit_multiplier: integer,
    created_at: timestamp,
    updated_at: timestamp,
  }),
  (wire) => ({
    applicationId: wire.application_id,
    id: wire.id,
    nickname: wire.nickname,
    profileUrl: wire.profile_url,
    metadata: wire.metadata,
    status: wire.status,
    rateLimitMultiplier: wire.rate_limit_multiplier,
    createdAt: wire.created_at,
    updatedAt: wire.updated_at,
  }),
);

export const userPage = pageOf(user);

type WireIssuedSession = WireSuccess<"admin.issueSession">;

export const issuedSession: Decoder<WireIssuedSession, IssuedSession> = decoder(
  object<WireIssuedSession>({
    token: string,
    session_id: string,
    expires_at: epochMillis,
  }),
  // The one timestamp the gateway sends as milliseconds.
  (wire) => ({
    token: wire.token,
    sessionId: wire.session_id,
    expiresAt: isoOf(wire.expires_at),
  }),
);

type WireSession = WireSuccess<"directory.listSessions">["items"][number];

const session: Decoder<WireSession, Session> = decoder(
  object<WireSession>({
    id: string,
    application_id: string,
    user_id: string,
    issued_by: nullable(string),
    created_at: timestamp,
    expires_at: timestamp,
    revoked_at: nullable(timestamp),
  }),
  (wire) => ({
    id: wire.id,
    applicationId: wire.application_id,
    userId: wire.user_id,
    issuedBy: wire.issued_by,
    createdAt: wire.created_at,
    expiresAt: wire.expires_at,
    revokedAt: wire.revoked_at,
  }),
);

export const sessionPage = pageOf(session);

const channelStatus = literal("active", "ended", "archived");

type WireChannel = WireSuccess<"directory.getChannel">;

export const channel: Decoder<WireChannel, Channel> = decoder(
  object<WireChannel>({
    id: string,
    type: string,
    status: channelStatus,
    metadata,
    created_at: timestamp,
    updated_at: timestamp,
    last_message_at: nullable(timestamp),
  }),
  (wire) => ({
    id: wire.id,
    type: wire.type,
    status: wire.status,
    metadata: wire.metadata,
    createdAt: wire.created_at,
    updatedAt: wire.updated_at,
    lastMessageAt: wire.last_message_at,
  }),
);

export const channelPage = pageOf(channel);

type WireCreatedChannel = WireSuccess<"admin.createChannel">;
type WireChannelParticipant = WireCreatedChannel["participants"][number];

const channelParticipantShape = {
  user_id: string,
  role: string,
  metadata,
  joined_at: timestamp,
  left_at: nullable(timestamp),
};

const channelParticipantOf = (
  wire: WireChannelParticipant,
): ChannelParticipant => ({
  userId: wire.user_id,
  role: wire.role,
  metadata: wire.metadata,
  joinedAt: wire.joined_at,
  leftAt: wire.left_at,
});

// `my_capabilities` describes a User's own session on client routes; the
// Admin API has no such caller, and this SDK does not show it.
const createdChannelShape = {
  id: string,
  type: string,
  status: channelStatus,
  metadata,
  created_at: timestamp,
  updated_at: timestamp,
  // A creation also answers each participant's profile (`nickname`,
  // `profile_url`), which the Admin API's other answers do not carry; this SDK
  // checks it and leaves it out.
  participants: array(
    object<WireChannelParticipant>({
      ...channelParticipantShape,
      nickname: optional(string),
      profile_url: optional(string),
    }),
  ),
  my_capabilities: optional(clientActions),
};

// The answer to a creation carries no `last_message_at`: a new Channel has no
// Message, which is what null says.
const createdChannelOf = (
  wire: WireCreatedChannel,
): ChannelWithParticipants => ({
  id: wire.id,
  type: wire.type,
  status: wire.status,
  metadata: wire.metadata,
  createdAt: wire.created_at,
  updatedAt: wire.updated_at,
  lastMessageAt: null,
  participants: wire.participants.map(channelParticipantOf),
});

export const createdChannel: Decoder<
  WireCreatedChannel,
  ChannelWithParticipants
> = decoder(object<WireCreatedChannel>(createdChannelShape), createdChannelOf);

type WireUpdatedChannel = WireSuccess<"admin.updateChannel">;

export const updatedChannel: Decoder<
  WireUpdatedChannel,
  ChannelWithParticipants
> = decoder(
  object<WireUpdatedChannel>({
    ...createdChannelShape,
    last_message_at: nullable(timestamp),
  }),
  (wire) => ({
    ...createdChannelOf(wire),
    lastMessageAt: wire.last_message_at,
  }),
);

type WireParticipant =
  WireSuccess<"directory.listParticipants">["items"][number];

const participant: Decoder<WireParticipant, Participant> = decoder(
  object<WireParticipant>({ ...channelParticipantShape, is_admin: boolean }),
  (wire) => ({ ...channelParticipantOf(wire), isAdmin: wire.is_admin }),
);

export const participantPage = pageOf(participant);

type WireMessagePage = WireSuccess<"content.listMessages">;
type WireMessage = WireMessagePage["messages"][number];
type WireAttachment = WireMessage["attachments"][number];

const attachmentOf = (wire: WireAttachment): Attachment => ({
  id: wire.id,
  messageId: wire.message_id,
  storageKey: wire.storage_key,
  fileName: wire.file_name,
  mimeType: wire.mime_type,
  fileSize: wire.file_size,
  thumbnailKey: wire.thumbnail_key,
  createdAt: wire.created_at,
});

const messageOf = (wire: WireMessage): Message => ({
  id: wire.id,
  channelId: wire.channel_id,
  senderId: wire.sender_id,
  type: wire.type,
  content: wire.content,
  metadata: wire.metadata,
  customType: wire.custom_type,
  clientMsgId: wire.client_msg_id,
  parentId: wire.parent_id,
  isDeleted: wire.is_deleted,
  createdAt: wire.created_at,
  updatedAt: wire.updated_at,
  attachments: wire.attachments.map(attachmentOf),
});

const messageCheck = object<WireMessage>({
  id: integer,
  channel_id: string,
  sender_id: string,
  type: literal("text", "file", "system", "custom"),
  content: nullable(string),
  metadata,
  custom_type: nullable(string),
  client_msg_id: string,
  parent_id: nullable(integer),
  is_deleted: boolean,
  created_at: timestamp,
  updated_at: timestamp,
  attachments: array(
    object<WireAttachment>({
      id: integer,
      message_id: integer,
      storage_key: string,
      file_name: string,
      mime_type: string,
      file_size: integer,
      thumbnail_key: nullable(string),
      created_at: timestamp,
    }),
  ),
});

const messagePageCheck = object<WireMessagePage>({
  messages: array(messageCheck),
  has_more: boolean,
});

/**
 * A page of history in the direction it was read. The gateway answers every
 * page oldest first; one read back in time is turned round, so that the last
 * item is always where the next page starts.
 */
export const messagePage = (
  direction: "back" | "forward",
): Decoder<WireMessagePage, MessagePage> =>
  decoder(messagePageCheck, (wire) => {
    const items = wire.messages.map(messageOf);
    return {
      items: direction === "back" ? items.reverse() : items,
      hasMore: wire.has_more,
    };
  });

type WireAttachmentUrl = WireSuccess<"content.attachmentUrl">;

export const attachmentUrl: Decoder<WireAttachmentUrl, AttachmentUrl> = decoder(
  object<WireAttachmentUrl>({ url: string, expires_at: timestamp }),
  (wire) => ({ url: wire.url, expiresAt: wire.expires_at }),
);

type WireAuditEvent = WireSuccess<"content.listAuditEvents">["items"][number];

const auditEvent: Decoder<WireAuditEvent, AuditEvent> = decoder(
  object<WireAuditEvent>({
    id: integer,
    at: timestamp,
    application_id: nullable(string),
    actor_type: literal("operator", "api_key", "legacy_service"),
    actor_id: nullable(string),
    action: string,
    target: jsonObject,
    decision: literal("allow", "deny"),
    request_id: nullable(string),
  }),
  (wire) => ({
    id: wire.id,
    at: wire.at,
    applicationId: wire.application_id,
    actorType: wire.actor_type,
    actorId: wire.actor_id,
    action: wire.action,
    target: wire.target,
    decision: wire.decision,
    requestId: wire.request_id,
  }),
);

export const auditEventPage = pageOf(auditEvent);

type WireApiKey = WireSuccess<"apiKeys.update">;
type WireApiKeyWithSecret = WireSuccess<"apiKeys.create">;

const apiKeyShape = {
  id: string,
  name: string,
  prefix: string,
  grants: array(
    literal(
      "application.read",
      "application.write",
      "policy.write",
      "api_keys.manage",
      "webhooks.manage",
      "push.manage",
      "users.read",
      "users.write",
      "users.rate_limits",
      "sessions.issue",
      "sessions.revoke",
      "channels.read",
      "channels.write",
      "members.write",
      "admins.assign",
      "messages.read",
      "messages.delete",
      "audit.read",
    ),
  ),
  created_at: timestamp,
  created_by: nullable(string),
  expires_at: nullable(timestamp),
  last_used_at: nullable(timestamp),
  revoked_at: nullable(timestamp),
};

const apiKeyOf = (wire: WireApiKey): ApiKey => ({
  id: wire.id,
  name: wire.name,
  prefix: wire.prefix,
  grants: [...wire.grants],
  createdAt: wire.created_at,
  createdBy: wire.created_by,
  expiresAt: wire.expires_at,
  lastUsedAt: wire.last_used_at,
  revokedAt: wire.revoked_at,
});

export const apiKey: Decoder<WireApiKey, ApiKey> = decoder(
  object<WireApiKey>(apiKeyShape),
  apiKeyOf,
);

export const apiKeyPage = pageOf(apiKey);

export const apiKeyWithSecret: Decoder<WireApiKeyWithSecret, ApiKeyWithSecret> =
  decoder(
    object<WireApiKeyWithSecret>({ ...apiKeyShape, secret: string }),
    (wire) => ({ ...apiKeyOf(wire), secret: wire.secret }),
  );

type WirePushStatus = WireSuccess<"push.get">;
type WirePushConfig = NonNullable<WirePushStatus["config"]>;
type WirePushTest = WireSuccess<"push.test">;

export const pushStatus: Decoder<WirePushStatus, PushStatus> = decoder(
  object<WirePushStatus>({
    config: nullable(
      object<WirePushConfig>({
        project_id: string,
        client_email: string,
        enabled: boolean,
        include_content: boolean,
        updated_by: nullable(string),
        created_at: timestamp,
        updated_at: timestamp,
        last_sent_at: nullable(timestamp),
        last_error: nullable(string),
        last_error_at: nullable(timestamp),
      }),
    ),
    devices: integer,
  }),
  ({ config, devices }) => ({
    config: config && {
      projectId: config.project_id,
      clientEmail: config.client_email,
      enabled: config.enabled,
      includeContent: config.include_content,
      updatedBy: config.updated_by,
      createdAt: config.created_at,
      updatedAt: config.updated_at,
      lastSentAt: config.last_sent_at,
      lastError: config.last_error,
      lastErrorAt: config.last_error_at,
    },
    devices,
  }),
);

export const pushTest: Decoder<WirePushTest, PushTestResult> = decoder(
  object<WirePushTest>({
    devices: array(
      object<WirePushTest["devices"][number]>({
        platform: literal("android", "ios", "web"),
        error: nullable(string),
      }),
    ),
  }),
  ({ devices }) => ({ devices: devices.map((device) => ({ ...device })) }),
);

type WireWebhook = WireSuccess<"webhooks.get">;
type WireWebhookWithSecret = WireSuccess<"webhooks.create">;

const webhookShape = {
  id: string,
  url: string,
  description: string,
  events: array(
    literal(
      "message.new",
      "message.updated",
      "message.deleted",
      "card.actioned",
      "participant.joined",
      "participant.left",
    ),
  ),
  enabled: boolean,
  include_content: boolean,
  created_by: nullable(string),
  created_at: timestamp,
  updated_at: timestamp,
  secret_rolled_at: timestamp,
};

const webhookOf = (wire: WireWebhook): Webhook => ({
  id: wire.id,
  url: wire.url,
  description: wire.description,
  events: [...wire.events],
  enabled: wire.enabled,
  includeContent: wire.include_content,
  createdBy: wire.created_by,
  createdAt: wire.created_at,
  updatedAt: wire.updated_at,
  secretRolledAt: wire.secret_rolled_at,
});

export const webhook: Decoder<WireWebhook, Webhook> = decoder(
  object<WireWebhook>(webhookShape),
  webhookOf,
);

// The gateway answers every endpoint on one page: each is sent to, so none
// may be out of sight.
export const webhookList: Decoder<WirePage<WireWebhook>, Webhook[]> = decoder(
  object<WirePage<WireWebhook>>({
    items: array(webhook.check),
    next_cursor: nullable(string),
  }),
  (wire) => wire.items.map(webhookOf),
);

export const webhookWithSecret: Decoder<
  WireWebhookWithSecret,
  WebhookWithSecret
> = decoder(
  object<WireWebhookWithSecret>({ ...webhookShape, secret: string }),
  (wire) => ({ ...webhookOf(wire), secret: wire.secret }),
);

type WireWebhookDelivery = WireSuccess<"webhooks.redeliver">;

export const webhookDelivery: Decoder<WireWebhookDelivery, WebhookDelivery> =
  decoder(
    object<WireWebhookDelivery>({
      id: integer,
      event_id: string,
      event_type: string,
      channel_id: nullable(string),
      status: literal("pending", "delivered", "dead"),
      attempts: integer,
      event_at: timestamp,
      next_attempt_at: nullable(timestamp),
      last_attempt_at: nullable(timestamp),
      response_status: nullable(integer),
      last_error: nullable(string),
      delivered_at: nullable(timestamp),
    }),
    (wire) => ({
      id: wire.id,
      eventId: wire.event_id,
      eventType: wire.event_type,
      channelId: wire.channel_id,
      status: wire.status,
      attempts: wire.attempts,
      eventAt: wire.event_at,
      nextAttemptAt: wire.next_attempt_at,
      lastAttemptAt: wire.last_attempt_at,
      responseStatus: wire.response_status,
      lastError: wire.last_error,
      deliveredAt: wire.delivered_at,
    }),
  );

export const webhookDeliveryPage = pageOf(webhookDelivery);

// Requests.

const pageQuery = ({ cursor, limit }: PageParams) => ({
  cursor,
  limit: limit === undefined ? undefined : String(limit),
});

const participantBody = (participant: NewParticipant) => ({
  user_id: participant.userId,
  role: participant.role,
  metadata: participant.metadata,
});

export const encode = {
  page: (params: PageParams): WireQuery<"apiKeys.list"> => pageQuery(params),

  applicationChanges: (
    changes: ApplicationChanges,
  ): WireBody<"application.update"> => ({
    name: changes.name,
    session_ttl_seconds: changes.sessionTtlSeconds,
    session_max_ttl_seconds: changes.sessionMaxTtlSeconds,
  }),

  policy: (value: Policy): WireBody<"admin.putPolicy"> => value,

  userProfile: (profile: UserProfile): WireBody<"admin.upsertUser"> => ({
    nickname: profile.nickname,
    profile_url: profile.profileUrl,
    metadata: profile.metadata,
    rate_limit_multiplier: profile.rateLimitMultiplier,
  }),

  usersQuery: (params: ListUsersParams): WireQuery<"directory.listUsers"> => ({
    ...pageQuery(params),
    q: params.query,
    status: params.status,
  }),

  // The gateway takes a point in time, in milliseconds; `now` turns a
  // lifetime into one.
  sessionOptions: (
    { expiresAt, ttlSeconds }: IssueSessionOptions,
    now: number,
  ): WireBody<"admin.issueSession"> => {
    if (ttlSeconds === undefined)
      return {
        expires_at:
          expiresAt === undefined
            ? undefined
            : epochMillisOf(expiresAt, "expiresAt"),
      };
    if (expiresAt !== undefined)
      throw new TypeError(
        "Kithwire Admin API: give ttlSeconds or expiresAt, not both",
      );
    if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0)
      throw new TypeError(
        "Kithwire Admin API: ttlSeconds must be a positive number",
      );
    return { expires_at: Math.trunc(now + ttlSeconds * 1000) };
  },

  newChannel: (value: NewChannel): WireBody<"admin.createChannel"> => ({
    type: value.type,
    metadata: value.metadata,
    participants: value.participants.map(participantBody),
  }),

  channelChanges: (
    changes: ChannelChanges,
  ): WireBody<"admin.updateChannel"> => ({
    status: changes.status,
    metadata: changes.metadata,
  }),

  channelsQuery: (
    params: ListChannelsParams,
  ): WireQuery<"directory.listChannels"> => ({
    ...pageQuery(params),
    type: params.type,
    status: params.status,
    sort: params.sort,
  }),

  newParticipant: (value: NewParticipant): WireBody<"admin.addMember"> =>
    participantBody(value),

  messagesQuery: (
    params: ListMessagesParams,
  ): WireQuery<"content.listMessages"> => {
    if (params.before !== undefined && params.after !== undefined)
      throw new TypeError("Kithwire Admin API: give before or after, not both");
    return {
      before: params.before === undefined ? undefined : String(params.before),
      after: params.after === undefined ? undefined : String(params.after),
      limit: params.limit === undefined ? undefined : String(params.limit),
    };
  },

  auditEventsQuery: (
    params: ListAuditEventsParams,
  ): WireQuery<"content.listAuditEvents"> => ({
    ...pageQuery(params),
    actor_type: params.actorType,
    actor_id: params.actorId,
    action: params.action,
    content_reads:
      params.contentReads === undefined
        ? undefined
        : params.contentReads
          ? "true"
          : "false",
  }),

  newApiKey: (value: NewApiKey): WireBody<"apiKeys.create"> => ({
    name: value.name,
    grants: value.grants,
    expires_at:
      value.expiresAt === undefined
        ? undefined
        : isoOf(epochMillisOf(value.expiresAt, "expiresAt")),
  }),

  apiKeyChanges: (changes: ApiKeyChanges): WireBody<"apiKeys.update"> => ({
    name: changes.name,
    grants: changes.grants,
  }),

  pushChanges: (changes: PushChanges): WireBody<"push.save"> => ({
    service_account: changes.serviceAccount,
    enabled: changes.enabled,
    include_content: changes.includeContent,
  }),

  newWebhook: (value: NewWebhook): WireBody<"webhooks.create"> => ({
    url: value.url,
    events: value.events,
    description: value.description,
    enabled: value.enabled,
    include_content: value.includeContent,
  }),

  webhookChanges: (changes: WebhookChanges): WireBody<"webhooks.update"> => ({
    url: changes.url,
    events: changes.events,
    description: changes.description,
    enabled: changes.enabled,
    include_content: changes.includeContent,
  }),
};
