// Wire types of the Admin API (`/admin/v1`), snake_case as on the wire.
// Admin API wire types; where the contract names a
// resource without its fields, the fields follow the gateway's row schemas
// (db/identity-queries.ts, db/channels.ts, db/participants.ts,
// db/message-row.ts, db/attachments.ts, sql/006 sessions and audit_events).

import type { ClientAction } from "@kithwire/chat-core";
import type { AdminAction } from "../permissions";

export type JsonObject = Record<string, unknown>;

/** One page of a list: `next_cursor` is opaque and null on the last page. */
export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

export interface PageQuery {
  cursor?: string;
  limit?: number;
}

// --- Operators ---

export const OPERATOR_ROLES = ["viewer", "moderator", "manager"] as const;
export type OperatorRole = (typeof OPERATOR_ROLES)[number];

/** An Operator's role on one Application; `content_read` adds `messages.read`. */
export interface RoleGrant {
  application_id: string;
  role: OperatorRole;
  content_read: boolean;
}

export interface Me {
  id: string;
  email: string;
  name: string;
  is_owner: boolean;
  roles: RoleGrant[];
}

export interface Operator {
  id: string;
  email: string;
  name: string;
  is_owner: boolean;
  disabled_at: string | null;
  created_at: string;
  roles: RoleGrant[];
}

export interface NewOperator {
  email: string;
  name: string;
  roles: RoleGrant[];
}

export interface OperatorChanges {
  roles?: RoleGrant[];
  disabled?: boolean;
}

export interface SetPasswordLink {
  set_password_url: string;
}

export interface CreatedOperator extends SetPasswordLink {
  operator: Operator;
}

// --- Applications ---

export interface Application {
  id: string;
  name: string;
  session_ttl_seconds: number;
  session_max_ttl_seconds: number;
  created_at: string;
  updated_at: string;
}

export interface NewApplication {
  id: string;
  name: string;
}

export interface ApplicationChanges {
  name?: string;
  session_ttl_seconds?: number;
  session_max_ttl_seconds?: number;
}

export const POLICY_PRESETS = ["server_managed", "collaborative"] as const;
export type PolicyPreset = (typeof POLICY_PRESETS)[number];

export interface PolicyGrants {
  member?: ClientAction[];
  admin?: ClientAction[];
}

export interface Policy {
  preset: PolicyPreset;
  allow?: PolicyGrants;
  deny?: PolicyGrants;
}

// --- Webhooks ---

export const WEBHOOK_EVENT_TYPES = [
  "message.new",
  "message.updated",
  "message.deleted",
  "card.actioned",
  "participant.joined",
  "participant.left",
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

/** A webhook endpoint; its signing secret is never part of it. */
export interface Webhook {
  id: string;
  url: string;
  description: string;
  events: WebhookEventType[];
  enabled: boolean;
  /** Message bodies, custom metadata and attachment names are sent. */
  include_content: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  secret_rolled_at: string;
}

/** Answered once, when an endpoint is created or its secret rolled. */
export interface WebhookWithSecret extends Webhook {
  secret: string;
}

export interface NewWebhook {
  url: string;
  events: WebhookEventType[];
  description?: string;
  enabled?: boolean;
  include_content?: boolean;
}

export type WebhookChanges = Partial<NewWebhook>;

export type WebhookDeliveryStatus = "pending" | "delivered" | "dead";

/** One event's delivery to one endpoint: its state, never the event's data. */
export interface WebhookDelivery {
  id: number;
  event_id: string;
  event_type: string;
  channel_id: string | null;
  status: WebhookDeliveryStatus;
  attempts: number;
  event_at: string;
  next_attempt_at: string | null;
  last_attempt_at: string | null;
  response_status: number | null;
  last_error: string | null;
  delivered_at: string | null;
}

// --- Push ---

export type PushPlatform = "android" | "ios" | "web";

/** Which service account sends an Application's pushes; never its key. */
export interface PushConfig {
  project_id: string;
  client_email: string;
  enabled: boolean;
  /** Message text and the names of Channels and senders are sent. */
  include_content: boolean;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  last_sent_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
}

export interface PushStatus {
  /** Null until credentials are saved. */
  config: PushConfig | null;
  /** The registered devices of the Application's Users. */
  devices: number;
}

export interface PushChanges {
  /** The text of a service account key file. */
  service_account?: string;
  enabled?: boolean;
  include_content?: boolean;
}

export interface PushTestResult {
  /** Null `error` when Firebase accepted the notification. */
  devices: { platform: PushPlatform; error: string | null }[];
}

// --- API keys ---

/** An API key as the gateway shows it: never its secret or hash. */
export interface ApiKey {
  id: string;
  name: string;
  grants: AdminAction[];
  prefix: string;
  created_at: string;
  created_by: string | null;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
}

/** Create and roll answer the key with its secret, shown once. */
export interface ApiKeyWithSecret extends ApiKey {
  secret: string;
}

export interface NewApiKey {
  name: string;
  grants: AdminAction[];
  expires_at?: string;
}

export interface ApiKeyChanges {
  name?: string;
  grants?: AdminAction[];
}

// --- Users and Sessions ---

export type UserStatus = "active" | "disabled";

export interface User {
  application_id: string;
  id: string;
  nickname: string | null;
  profile_url: string | null;
  metadata: JsonObject;
  status: UserStatus;
  rate_limit_multiplier: number;
  created_at: string;
  updated_at: string;
}

export interface UserQuery extends PageQuery {
  q?: string;
  status?: UserStatus;
}

export interface UserProfile {
  nickname?: string;
  profile_url?: string;
  metadata?: JsonObject;
  rate_limit_multiplier?: number;
}

export interface Session {
  id: string;
  application_id: string;
  user_id: string;
  issued_by: string | null;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
}

export interface IssuedSession {
  token: string;
  session_id: string;
  expires_at: number;
}

// --- Channels and Participants ---

export const CHANNEL_STATUSES = ["active", "ended", "archived"] as const;
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];

export interface Channel {
  id: string;
  type: string;
  status: ChannelStatus;
  metadata: JsonObject | null;
  created_at: string;
  updated_at: string;
  last_message_at: string | null;
}

export type ChannelSort = "last_activity" | "created";

export interface ChannelQuery extends PageQuery {
  type?: string;
  status?: ChannelStatus;
  sort?: ChannelSort;
}

export interface NewParticipant {
  user_id: string;
  role: string;
  metadata?: JsonObject;
}

export interface NewChannel {
  type: string;
  metadata?: JsonObject;
  participants: NewParticipant[];
}

export interface ChannelChanges {
  status?: ChannelStatus;
  metadata?: JsonObject;
}

export interface Participant {
  user_id: string;
  role: string;
  metadata: JsonObject | null;
  is_admin: boolean;
  joined_at: string;
  left_at: string | null;
}

// --- Messages ---

export interface AttachmentBody {
  id: number | string;
  message_id: number | string;
  storage_key: string;
  file_name: string;
  mime_type: string;
  file_size: number | string;
  thumbnail_key: string | null;
  created_at: string;
}

export interface MessageBody {
  id: number | string;
  channel_id: string;
  sender_id: string;
  type: "text" | "file" | "system" | "custom";
  content: string | null;
  metadata: JsonObject | null;
  custom_type: string | null;
  client_msg_id: string;
  parent_id: number | string | null;
  is_deleted: boolean;
  created_at: string;
  updated_at: string;
  attachments: AttachmentBody[];
}

export interface MessagePage {
  messages: MessageBody[];
  has_more: boolean;
}

export interface MessageQuery {
  before?: string;
  after?: string;
  limit?: number;
}

export interface AttachmentUrl {
  url: string;
  expires_at: string;
}

// --- Audit ---

export const ACTOR_TYPES = ["operator", "api_key", "legacy_service"] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

export interface AuditEvent {
  id: number | string;
  at: string;
  application_id: string | null;
  actor_type: ActorType;
  actor_id: string | null;
  action: string;
  target: JsonObject;
  decision: "allow" | "deny";
  request_id: string | null;
}

export interface DeploymentAuditQuery extends PageQuery {
  actor_type?: ActorType;
  actor_id?: string;
  action?: string;
}

export interface AuditQuery extends DeploymentAuditQuery {
  content_reads?: boolean;
}

export interface Ok {
  ok: true;
}
