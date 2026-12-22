import type {
  ApiKey,
  Channel,
  MessageBody,
  Participant,
  User,
  Webhook,
  WebhookDelivery,
} from "@/api/types";

export const apiKey = (overrides: Partial<ApiKey> = {}): ApiKey => ({
  id: "key-1",
  name: "backend",
  grants: ["users.read", "channels.read"],
  prefix: "kithwire_sk_abc",
  created_at: "2026-10-01T10:00:00Z",
  created_by: "op-1",
  expires_at: null,
  last_used_at: null,
  revoked_at: null,
  ...overrides,
});

export const webhook = (overrides: Partial<Webhook> = {}): Webhook => ({
  id: "wh-1",
  url: "https://hooks.example.com/kithwire",
  description: "push relay",
  events: ["message.new"],
  enabled: true,
  include_content: false,
  created_by: "op-1",
  created_at: "2026-10-01T10:00:00Z",
  updated_at: "2026-10-01T10:00:00Z",
  secret_rolled_at: "2026-10-01T10:00:00Z",
  ...overrides,
});

export const webhookDelivery = (
  overrides: Partial<WebhookDelivery> = {},
): WebhookDelivery => ({
  id: 1,
  event_id: "7b0c7a52-6d0e-4a61-9d0c-2f1f8a3b9c11",
  event_type: "message.new",
  channel_id: "c-1",
  status: "delivered",
  attempts: 1,
  event_at: "2026-10-02T10:00:00Z",
  next_attempt_at: null,
  last_attempt_at: "2026-10-02T10:00:01Z",
  response_status: 204,
  last_error: null,
  delivered_at: "2026-10-02T10:00:01Z",
  ...overrides,
});

export const channel = (overrides: Partial<Channel> = {}): Channel => ({
  id: "c-1",
  type: "support",
  status: "active",
  metadata: { topic: "follow-up" },
  created_at: "2026-10-01T10:00:00Z",
  updated_at: "2026-10-01T10:00:00Z",
  last_message_at: "2026-10-02T10:00:00Z",
  ...overrides,
});

export const user = (overrides: Partial<User> = {}): User => ({
  application_id: "sure",
  id: "ann",
  nickname: "Ann",
  profile_url: null,
  metadata: {},
  status: "active",
  rate_limit_multiplier: 1,
  created_at: "2026-10-01T10:00:00Z",
  updated_at: "2026-10-01T10:00:00Z",
  ...overrides,
});

export const participant = (
  overrides: Partial<Participant> = {},
): Participant => ({
  user_id: "ann",
  role: "member",
  metadata: {},
  is_admin: false,
  joined_at: "2026-10-01T10:00:00Z",
  left_at: null,
  ...overrides,
});

export const message = (
  id: number,
  content: string,
  overrides: Partial<MessageBody> = {},
): MessageBody => ({
  id,
  channel_id: "c-1",
  sender_id: "ann",
  type: "text",
  content,
  metadata: {},
  custom_type: null,
  client_msg_id: `client-${id}`,
  parent_id: null,
  is_deleted: false,
  created_at: "2026-10-02T10:00:00Z",
  updated_at: "2026-10-02T10:00:00Z",
  attachments: [],
  ...overrides,
});
