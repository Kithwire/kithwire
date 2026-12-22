// Response bodies as the gateway sends them, and the values the SDK returns for them.
import type {
  ApiKey,
  Application,
  AuditEvent,
  Channel,
  ChannelParticipant,
  Message,
  Participant,
  Session,
  User,
  Webhook,
  WebhookDelivery,
} from "../../types";

export const CHANNEL_ID = "0b5c1f0e-5d0a-4a52-9f43-2f6c6c7b8a90";
export const SESSION_ID = "7a1d7c64-0f0e-4a3b-8f5e-0d6a3c1b2e4f";
export const KEY_ID = "3c9e2b1a-4d5f-4e6a-9b7c-8d0e1f2a3b4c";
export const WEBHOOK_ID = "5e2f8a1b-7c3d-4b9e-a0f1-6d2c4b8e9a70";
const EVENT_ID = "9d4b2c6e-1a3f-4e5d-8b7c-0f2e4a6c8b1d";
const AT = "2026-12-01T10:00:00.000Z";
const LATER = "2026-12-02T10:00:00.000Z";

export const wireApplication = {
  id: "demo",
  name: "Demo",
  session_ttl_seconds: 3600,
  session_max_ttl_seconds: 86400,
  created_at: AT,
  updated_at: LATER,
};
export const application: Application = {
  id: "demo",
  name: "Demo",
  sessionTtlSeconds: 3600,
  sessionMaxTtlSeconds: 86400,
  createdAt: AT,
  updatedAt: LATER,
};

export const wireUser = {
  application_id: "demo",
  id: "alice",
  nickname: "Alice",
  profile_url: null,
  metadata: { plan: "pro" },
  status: "active",
  rate_limit_multiplier: 1,
  created_at: AT,
  updated_at: LATER,
};
export const user: User = {
  applicationId: "demo",
  id: "alice",
  nickname: "Alice",
  profileUrl: null,
  metadata: { plan: "pro" },
  status: "active",
  rateLimitMultiplier: 1,
  createdAt: AT,
  updatedAt: LATER,
};

export const wireSession = {
  id: SESSION_ID,
  application_id: "demo",
  user_id: "alice",
  issued_by: "api_key:k1",
  created_at: AT,
  expires_at: LATER,
  revoked_at: null,
};
export const session: Session = {
  id: SESSION_ID,
  applicationId: "demo",
  userId: "alice",
  issuedBy: "api_key:k1",
  createdAt: AT,
  expiresAt: LATER,
  revokedAt: null,
};

export const wireChannel = {
  id: CHANNEL_ID,
  type: "support",
  status: "active",
  metadata: { topic: "billing" },
  created_at: AT,
  updated_at: LATER,
  last_message_at: null,
};
export const channel: Channel = {
  id: CHANNEL_ID,
  type: "support",
  status: "active",
  metadata: { topic: "billing" },
  createdAt: AT,
  updatedAt: LATER,
  lastMessageAt: null,
};

export const wireChannelParticipant = {
  user_id: "alice",
  role: "customer",
  metadata: null,
  joined_at: AT,
  left_at: null,
};
export const channelParticipant: ChannelParticipant = {
  userId: "alice",
  role: "customer",
  metadata: null,
  joinedAt: AT,
  leftAt: null,
};
export const wireParticipant = { ...wireChannelParticipant, is_admin: true };
export const participant: Participant = {
  ...channelParticipant,
  isAdmin: true,
};

export const wireMessage = {
  id: 42,
  channel_id: CHANNEL_ID,
  sender_id: "alice",
  type: "file",
  content: null,
  metadata: null,
  custom_type: null,
  client_msg_id: "c-42",
  parent_id: 41,
  is_deleted: false,
  created_at: AT,
  updated_at: AT,
  attachments: [
    {
      id: 7,
      message_id: 42,
      storage_key: "demo/report.pdf",
      file_name: "report.pdf",
      mime_type: "application/pdf",
      file_size: 1024,
      thumbnail_key: null,
      created_at: AT,
    },
  ],
};
export const message: Message = {
  id: 42,
  channelId: CHANNEL_ID,
  senderId: "alice",
  type: "file",
  content: null,
  metadata: null,
  customType: null,
  clientMsgId: "c-42",
  parentId: 41,
  isDeleted: false,
  createdAt: AT,
  updatedAt: AT,
  attachments: [
    {
      id: 7,
      messageId: 42,
      storageKey: "demo/report.pdf",
      fileName: "report.pdf",
      mimeType: "application/pdf",
      fileSize: 1024,
      thumbnailKey: null,
      createdAt: AT,
    },
  ],
};

export const wireAuditEvent = {
  id: 9,
  at: AT,
  application_id: "demo",
  actor_type: "api_key",
  actor_id: KEY_ID,
  action: "messages.read",
  target: { channel_id: CHANNEL_ID },
  decision: "allow",
  request_id: "request-1",
};
export const auditEvent: AuditEvent = {
  id: 9,
  at: AT,
  applicationId: "demo",
  actorType: "api_key",
  actorId: KEY_ID,
  action: "messages.read",
  target: { channel_id: CHANNEL_ID },
  decision: "allow",
  requestId: "request-1",
};

export const wireApiKey = {
  id: KEY_ID,
  name: "backend",
  prefix: "kithwire_sk_abc",
  grants: ["users.write", "sessions.issue"],
  created_at: AT,
  created_by: null,
  expires_at: LATER,
  last_used_at: null,
  revoked_at: null,
};
export const apiKey: ApiKey = {
  id: KEY_ID,
  name: "backend",
  prefix: "kithwire_sk_abc",
  grants: ["users.write", "sessions.issue"],
  createdAt: AT,
  createdBy: null,
  expiresAt: LATER,
  lastUsedAt: null,
  revokedAt: null,
};

export const page = <Item>(items: Item[], next: string | null = null) => ({
  items,
  next_cursor: next,
});

export const wireWebhook = {
  id: WEBHOOK_ID,
  url: "https://hooks.test/kithwire",
  description: "Push",
  events: ["message.new", "participant.joined"],
  enabled: true,
  include_content: false,
  created_by: `api_key:${KEY_ID}`,
  created_at: AT,
  updated_at: LATER,
  secret_rolled_at: AT,
};
export const webhook: Webhook = {
  id: WEBHOOK_ID,
  url: "https://hooks.test/kithwire",
  description: "Push",
  events: ["message.new", "participant.joined"],
  enabled: true,
  includeContent: false,
  createdBy: `api_key:${KEY_ID}`,
  createdAt: AT,
  updatedAt: LATER,
  secretRolledAt: AT,
};

export const wireWebhookDelivery = {
  id: 42,
  event_id: EVENT_ID,
  event_type: "message.new",
  channel_id: CHANNEL_ID,
  status: "pending",
  attempts: 0,
  event_at: AT,
  next_attempt_at: LATER,
  last_attempt_at: null,
  response_status: null,
  last_error: null,
  delivered_at: null,
};
export const webhookDelivery: WebhookDelivery = {
  id: 42,
  eventId: EVENT_ID,
  eventType: "message.new",
  channelId: CHANNEL_ID,
  status: "pending",
  attempts: 0,
  eventAt: AT,
  nextAttemptAt: LATER,
  lastAttemptAt: null,
  responseStatus: null,
  lastError: null,
  deliveredAt: null,
};
