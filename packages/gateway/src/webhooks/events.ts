// Webhook events and their wire form (docs/webhooks.md).

// sql/017 checks webhook_endpoints.events against this same list.
export const WEBHOOK_EVENT_TYPES = [
  "message.new",
  "message.updated",
  "message.deleted",
  "card.actioned",
  "participant.joined",
  "participant.left",
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

const KNOWN: ReadonlySet<string> = new Set(WEBHOOK_EVENT_TYPES);
export const isWebhookEventType = (type: string): type is WebhookEventType =>
  KNOWN.has(type);

// What every receiver gets of a Message: enough to route, never its body.
const MESSAGE_ROUTING = [
  "id",
  "channel_id",
  "sender_id",
  "type",
  "custom_type",
  "parent_id",
  "client_msg_id",
] as const;
// Only for an endpoint with include_content.
const MESSAGE_CONTENT = ["content", "metadata", "attachments"] as const;

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Postgres prints timestamptz with microseconds and an offset; the wire
// carries the ISO form the REST API uses.
const timestamp = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
};

const pick = (source: Json, keys: ReadonlyArray<string>): Json =>
  Object.fromEntries(
    keys.filter((key) => key in source).map((key) => [key, source[key]]),
  );

const message = (stored: unknown, includeContent: boolean): Json => {
  const source = isRecord(stored) ? stored : {};
  return {
    ...pick(source, MESSAGE_ROUTING),
    created_at: timestamp(source["created_at"]),
    updated_at: timestamp(source["updated_at"]),
    ...(includeContent ? pick(source, MESSAGE_CONTENT) : {}),
  };
};

const channel = (stored: Json): Json =>
  pick(stored, ["channel_id", "channel_type"]);

export interface RenderOptions {
  // The endpoint's include_content as it is now: turning it off also holds
  // back content recorded while it was on.
  readonly includeContent: boolean;
  // message.new only: the Channel's members with no open socket on the
  // delivering gateway, the sender excluded.
  readonly offlineUserIds?: ReadonlyArray<string> | undefined;
}

// The event's `data` as sent, built from an allowlist over what was recorded:
// a key the list does not name never leaves, whatever the row holds.
export const renderEventData = (
  type: WebhookEventType,
  stored: Json,
  { includeContent, offlineUserIds }: RenderOptions,
): Json => {
  switch (type) {
    case "message.new":
      return {
        ...channel(stored),
        message: message(stored["message"], includeContent),
        offline_user_ids: offlineUserIds ?? [],
      };
    case "message.updated":
      return {
        ...channel(stored),
        message: message(stored["message"], includeContent),
      };
    case "message.deleted":
      return { ...channel(stored), message: message(stored["message"], false) };
    case "card.actioned":
      return {
        ...channel(stored),
        message: message(stored["message"], includeContent),
        ...pick(stored, ["user_id", "sequence"]),
        at: timestamp(stored["at"]),
        ...(includeContent ? pick(stored, ["action", "data"]) : {}),
      };
    case "participant.joined":
      return {
        ...channel(stored),
        ...pick(stored, ["user_id", "role"]),
        joined_at: timestamp(stored["joined_at"]),
      };
    case "participant.left":
      return { ...channel(stored), ...pick(stored, ["user_id"]) };
  }
};

export interface WebhookEvent {
  readonly id: string;
  readonly type: WebhookEventType;
  readonly applicationId: string;
  readonly createdAt: Date;
  readonly data: Json;
}

// The request body: one JSON object, snake_case, the same bytes that are
// signed.
export const encodeEvent = (event: WebhookEvent): string =>
  JSON.stringify({
    id: event.id,
    type: event.type,
    application_id: event.applicationId,
    created_at: event.createdAt.toISOString(),
    data: event.data,
  });
