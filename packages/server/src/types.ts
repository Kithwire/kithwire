// The Admin API's resources as this SDK shows them: camelCase, and every
// timestamp an ISO 8601 string. `wire.ts` converts each to and from the
// snake_case wire types generated from the gateway's OpenAPI document, and the
// compiler rejects any difference between the two.

/** Free-form JSON the product owns; Kithwire stores and returns it unread. */
export type Metadata = Record<string, unknown>;

/**
 * A point in time as a caller may give it: a `Date`, an ISO 8601 date-time
 * with a time zone (`2027-01-01T00:00:00Z`, `…+05:30`), or milliseconds since
 * the epoch, as `Date.now()` counts. Anything else is refused with a
 * `TypeError` before a request is made. What the SDK returns is always the
 * ISO 8601 string.
 */
export type TimestampInput = Date | string | number;

/** `Fields`, any of them, but not none. */
export type AtLeastOne<Fields> = {
  [Key in keyof Fields]-?: Pick<Fields, Key> & Partial<Fields>;
}[keyof Fields];

/** One page of a list. `nextCursor` is null on the last page. */
export interface Page<Item> {
  items: Item[];
  nextCursor: string | null;
}

/** Where a list starts and how many items a page holds (1 to 100, default 50). */
export interface PageParams {
  cursor?: string;
  limit?: number;
}

/** What a walk over every page takes: the page size, and the list's filters. */
export type WalkParams<Params extends PageParams> = Omit<Params, "cursor">;

export interface Application {
  id: string;
  name: string;
  sessionTtlSeconds: number;
  sessionMaxTtlSeconds: number;
  createdAt: string;
  updatedAt: string;
}

/** At least one field; absent ones are kept. */
export type ApplicationChanges = AtLeastOne<{
  name: string;
  sessionTtlSeconds: number;
  sessionMaxTtlSeconds: number;
}>;

/** What a User may do on client routes and the socket, as a policy names it. */
export type ClientAction =
  | "channel.read"
  | "channel.list"
  | "message.send"
  | "message.update_own"
  | "message.delete_own"
  | "message.delete_any"
  | "channel.create"
  | "channel.update"
  | "member.add"
  | "member.remove"
  | "member.leave";

export type PolicyPreset = "server_managed" | "collaborative";

export interface PolicyRules {
  member?: readonly ClientAction[] | null;
  admin?: readonly ClientAction[] | null;
}

/** An Application's policy: a preset, plus what it allows or denies on top. */
export interface Policy {
  preset: PolicyPreset;
  allow?: PolicyRules | null;
  deny?: PolicyRules | null;
}

export type UserStatus = "active" | "disabled";

export interface User {
  applicationId: string;
  id: string;
  nickname: string | null;
  profileUrl: string | null;
  metadata: Metadata;
  status: UserStatus;
  /** What every per-User rate limit of this User is multiplied by; 1 by default. */
  rateLimitMultiplier: number;
  createdAt: string;
  updatedAt: string;
}

/** A User's profile; absent fields keep their stored value. */
export interface UserProfile {
  nickname?: string;
  profileUrl?: string;
  metadata?: Metadata;
  /**
   * A whole number from 1 to 100 that multiplies every per-User rate limit of
   * the User (messages and Card Actions, Stream frames, syncs, searches and
   * uploads), for a User such as an Agent that serves many Channels at once.
   * Per-Channel limits stay as configured; 1 restores the configured limits.
   * A change holds on the User's open sockets within notification latency.
   * Setting it needs the grant `users.rate_limits` besides `users.write`.
   */
  rateLimitMultiplier?: number;
}

export interface ListUsersParams extends PageParams {
  /** A case-insensitive prefix of the id or the nickname. */
  query?: string;
  status?: UserStatus;
}

/** A session token for the client SDK, shown once: Kithwire does not store it. */
export interface IssuedSession {
  token: string;
  sessionId: string;
  expiresAt: string;
}

/**
 * When the session ends: `ttlSeconds` from now, or at `expiresAt`, never both;
 * neither gives the Application's default lifetime. Both must lie within the
 * Application's limits (`sessionMaxTtlSeconds`), or the gateway answers 400.
 * `ttlSeconds` is counted on this machine's clock and sent as a point in time:
 * a clock ahead of the gateway's can push a lifetime at the limit past it.
 */
export type IssueSessionOptions =
  | { expiresAt?: TimestampInput; ttlSeconds?: never }
  | { ttlSeconds?: number; expiresAt?: never };

export interface Session {
  id: string;
  applicationId: string;
  userId: string;
  /** Who issued it: `api_key:<id>` or `operator:<id>`. */
  issuedBy: string | null;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
}

export type ChannelStatus = "active" | "ended" | "archived";

export interface Channel {
  id: string;
  type: string;
  status: ChannelStatus;
  metadata: Metadata | null;
  createdAt: string;
  updatedAt: string;
  /** When its newest Message was created; null without Messages. */
  lastMessageAt: string | null;
}

/** A Participant as a created or updated Channel lists it. */
export interface ChannelParticipant {
  userId: string;
  role: string;
  metadata: Metadata | null;
  joinedAt: string;
  leftAt: string | null;
}

/** A Channel as creating or updating it answers: with its Participants. */
export interface ChannelWithParticipants extends Channel {
  participants: ChannelParticipant[];
}

/** A Participant to add; `role` is display only and grants nothing. */
export interface NewParticipant {
  userId: string;
  role: string;
  metadata?: Metadata;
}

export interface NewChannel {
  type: string;
  metadata?: Metadata;
  /** 1 to 10 Users of the Application. */
  participants: readonly NewParticipant[];
}

/** At least one field; `metadata` replaces what is stored. */
export type ChannelChanges = AtLeastOne<{
  status: ChannelStatus;
  metadata: Metadata;
}>;

export type ChannelSort = "last_activity" | "created";

export interface ListChannelsParams extends PageParams {
  type?: string;
  status?: ChannelStatus;
  /** Most recently active first by default. */
  sort?: ChannelSort;
}

/** A current Participant of a Channel. */
export interface Participant extends ChannelParticipant {
  /** A Channel admin: what the policy grants admins applies to them. */
  isAdmin: boolean;
}

export type MessageType = "text" | "file" | "system" | "custom";

/** A file of a Message. It carries no URL: ask `messages.attachmentUrl`. */
export interface Attachment {
  id: number;
  messageId: number;
  storageKey: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  thumbnailKey: string | null;
  createdAt: string;
}

export interface Message {
  id: number;
  channelId: string;
  senderId: string;
  type: MessageType;
  content: string | null;
  metadata: Metadata | null;
  customType: string | null;
  clientMsgId: string;
  parentId: number | null;
  isDeleted: boolean;
  createdAt: string;
  updatedAt: string;
  attachments: Attachment[];
}

/**
 * One page of history, in the direction it was read: newest first, or oldest
 * first when the request said `after`. The id of the last item is where the
 * next page starts, as the same `before` or `after`.
 */
export interface MessagePage {
  items: Message[];
  /** Whether Messages lie beyond the last item, in the page's direction. */
  hasMore: boolean;
}

/**
 * Where history is read from: back in time `before` a Message id, forward
 * `after` one, never both; neither starts at the newest Message and reads
 * back. `limit` is 1 to 100 (default 50).
 */
export type ListMessagesParams = { limit?: number } & (
  | { before?: number; after?: never }
  | { after?: number; before?: never }
);

export interface AttachmentUrl {
  /** A presigned download URL, valid for a few minutes. */
  url: string;
  expiresAt: string;
}

/**
 * Who acted. `legacy_service` is historical: it labels rows a deployment's
 * signed service calls wrote before API keys replaced them (migration 013).
 * Nothing writes it any more, so a database created since never holds one.
 */
export type AuditActorType = "operator" | "api_key" | "legacy_service";

export interface AuditEvent {
  id: number;
  at: string;
  applicationId: string | null;
  actorType: AuditActorType;
  actorId: string | null;
  action: string;
  target: Metadata;
  decision: "allow" | "deny";
  requestId: string | null;
}

export interface ListAuditEventsParams extends PageParams {
  actorType?: AuditActorType;
  actorId?: string;
  action?: string;
  /** True lists only Content reads (admitted `messages.read` rows). */
  contentReads?: boolean;
}

/** What an API key may be granted (docs/console.md lists what each allows). */
export type ApiKeyGrant =
  | "application.read"
  | "application.write"
  | "policy.write"
  | "api_keys.manage"
  | "webhooks.manage"
  | "push.manage"
  | "users.read"
  | "users.write"
  | "users.rate_limits"
  | "sessions.issue"
  | "sessions.revoke"
  | "channels.read"
  | "channels.write"
  | "members.write"
  | "admins.assign"
  | "messages.read"
  | "messages.delete"
  | "audit.read";

/** An API key as the Admin API shows it: never its secret. */
export interface ApiKey {
  id: string;
  name: string;
  /** The first 15 characters of the secret, for recognising it. */
  prefix: string;
  grants: ApiKeyGrant[];
  createdAt: string;
  /** `operator:<id>`, `api_key:<id>`, or null for `pnpm apikey:create`. */
  createdBy: string | null;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** A created or rolled key. `secret` is shown this once. */
export interface ApiKeyWithSecret extends ApiKey {
  secret: string;
}

export interface NewApiKey {
  name: string;
  /** Within what the calling key itself holds. */
  grants: readonly ApiKeyGrant[];
  /** When the key stops working; never, when absent. */
  expiresAt?: TimestampInput;
}

/** At least one field. */
export type ApiKeyChanges = AtLeastOne<{
  name: string;
  grants: readonly ApiKeyGrant[];
}>;

export type PushPlatform = "android" | "ios" | "web";

/** An Application's push configuration: which service account sends, never its key. */
export interface PushConfig {
  projectId: string;
  clientEmail: string;
  enabled: boolean;
  /**
   * Whether notifications carry Message text and the names of Channels and
   * senders; without it they say only that there is a new Message.
   */
  includeContent: boolean;
  /** `operator:<id>` or `api_key:<id>`. */
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
  /** When Firebase last accepted a push, to within a minute. */
  lastSentAt: string | null;
  /** Why the last failed push failed; null once a later one is accepted. */
  lastError: string | null;
  lastErrorAt: string | null;
}

export interface PushStatus {
  /** Null until credentials are saved. */
  config: PushConfig | null;
  /** The registered devices of the Application's Users. */
  devices: number;
}

/** At least one field; absent ones are kept. */
export type PushChanges = AtLeastOne<{
  /**
   * The text of the service account key file that Firebase downloads.
   * Required to configure push for the first time.
   */
  serviceAccount: string;
  /** Default true. */
  enabled: boolean;
  /** Default false; true needs `messages.read` as well as `push.manage`. */
  includeContent: boolean;
}>;

/** One entry for each device of the User, newest first. */
export interface PushTestResult {
  devices: {
    platform: PushPlatform;
    /** Null when Firebase accepted the notification. */
    error: string | null;
  }[];
}

/** What a webhook endpoint can subscribe to (docs/webhooks.md lists each payload). */
export type WebhookEventType =
  | "message.new"
  | "message.updated"
  | "message.deleted"
  | "card.actioned"
  | "participant.joined"
  | "participant.left";

/** A webhook endpoint as the Admin API shows it: never its signing secret. */
export interface Webhook {
  id: string;
  url: string;
  description: string;
  events: WebhookEventType[];
  enabled: boolean;
  /**
   * Whether events carry Message content, custom metadata and attachment
   * names; without it they carry ids and routing fields only.
   */
  includeContent: boolean;
  /** `operator:<id>` or `api_key:<id>`. */
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  secretRolledAt: string;
}

/** A created endpoint or a rolled secret. `secret` is shown this once. */
export interface WebhookWithSecret extends Webhook {
  secret: string;
}

export interface NewWebhook {
  /** https in production; a non-public destination is refused. */
  url: string;
  /** At least one, each once. */
  events: readonly WebhookEventType[];
  description?: string;
  /** Default true. */
  enabled?: boolean;
  /** Default false; true needs `messages.read` as well as `webhooks.manage`. */
  includeContent?: boolean;
}

/** At least one field; absent ones are kept. */
export type WebhookChanges = AtLeastOne<{
  url: string;
  events: readonly WebhookEventType[];
  description: string;
  enabled: boolean;
  includeContent: boolean;
}>;

/**
 * `pending` until it is delivered or given up on (`dead`; `lastError` is
 * `expired` for one that waited past the retention period).
 */
export type WebhookDeliveryStatus = "pending" | "delivered" | "dead";

/** One event's delivery to one endpoint: its state, never the event's data. */
export interface WebhookDelivery {
  id: number;
  /** Shared by the event's deliveries to every endpoint and by its retries. */
  eventId: string;
  eventType: string;
  channelId: string | null;
  status: WebhookDeliveryStatus;
  attempts: number;
  eventAt: string;
  /** When a pending delivery is due; null once it is delivered or dead. */
  nextAttemptAt: string | null;
  lastAttemptAt: string | null;
  /** The last response's HTTP status, when there was a response. */
  responseStatus: number | null;
  /** Why the last attempt failed, as a class such as `timeout` or `http_status`. */
  lastError: string | null;
  deliveredAt: string | null;
}
