import { createHash } from "node:crypto";
import {
  verifyWebhookSignature,
  WEBHOOK_SIGNATURE_HEADER,
} from "@kithwire/server/webhooks";

/**
 * An Agent backend that runs on webhooks alone: no WebSocket, any number of
 * replicas. It verifies each delivery, reads a new Message over REST as the
 * Agent (the endpoint needs no `include_content`), and answers over REST.
 *
 * The answer's `client_msg_id` is derived from the event id, so a delivery
 * Kithwire retries, to this replica or another, answers the same Message: the
 * gateway refuses the second with 409 and nothing is said twice.
 */
export interface WebhookAgentOptions {
  /** The endpoint's signing secret. */
  secret: string;
  /** REST base URL of the gateway. */
  gatewayUrl: string;
  /** The Agent's Kithwire User id. */
  agentUserId: string;
  /** A Kithwire Session of the Agent (issued through the Admin API). */
  session: () => Promise<string>;
  /** What the Agent says to a Message's content. */
  answer: (content: string) => string | Promise<string>;
  fetch?: typeof fetch;
  /** Milliseconds since the epoch, for the signature's age. */
  now?: () => number;
}

export interface WebhookAnswer {
  status: number;
  /** One line for the operator: what was done with the delivery. */
  outcome: string;
}

type Headers = Record<string, string | string[] | undefined>;

interface NewMessage {
  eventId: string;
  channelId: string;
  messageId: number;
  senderId: string;
}

export function createWebhookAgent(options: WebhookAgentOptions) {
  const send = options.fetch ?? fetch;
  const rest = async (method: string, path: string, body?: unknown) =>
    send(new URL(path, options.gatewayUrl), {
      method,
      headers: {
        Authorization: `Bearer ${await options.session()}`,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  /** The Message's content as the Agent may read it; `null` when it may not. */
  const read = async (event: NewMessage): Promise<string | null> => {
    const channel = encodeURIComponent(event.channelId);
    const response = await rest(
      "GET",
      `/channels/${channel}/messages?after=${event.messageId - 1}&limit=1`,
    );
    // Not the Agent's Channel: the endpoint hears the whole Application.
    if (response.status === 403 || response.status === 404) return null;
    if (!response.ok) throw new Error(`reading answered ${response.status}`);
    const page = (await response.json()) as {
      messages?: Array<{ id?: unknown; content?: unknown }>;
    };
    const message = page.messages?.find((m) => m.id === event.messageId);
    return typeof message?.content === "string" ? message.content : null;
  };

  const reply = async (event: NewMessage, content: string) => {
    const channel = encodeURIComponent(event.channelId);
    const response = await rest("POST", `/channels/${channel}/messages`, {
      client_msg_id: answerId(event.eventId),
      type: "text",
      content,
    });
    // 409: this event was already answered, here or on another replica.
    if (!response.ok && response.status !== 409)
      throw new Error(`answering answered ${response.status}`);
    return response.status === 409 ? "already answered" : "answered";
  };

  return async (headers: Headers, body: string): Promise<WebhookAnswer> => {
    const header = headers[WEBHOOK_SIGNATURE_HEADER];
    const signed = await verifyWebhookSignature({
      secret: options.secret,
      header: Array.isArray(header) ? header[0] : header,
      body,
      ...(options.now ? { now: options.now() } : {}),
    });
    if (!signed) return { status: 401, outcome: "refused: bad signature" };
    const event = newMessage(body);
    if (event === null) return { status: 204, outcome: "ignored" };
    if (event.senderId === options.agentUserId)
      return { status: 204, outcome: "ignored: the Agent's own Message" };
    try {
      const content = await read(event);
      if (content === null || content === "")
        return { status: 204, outcome: "ignored: nothing the Agent can read" };
      const outcome = await reply(event, await options.answer(content));
      return { status: 204, outcome: `${outcome} message ${event.messageId}` };
    } catch (error) {
      // Any 5xx makes Kithwire retry with the same event id.
      return { status: 500, outcome: `failed: ${(error as Error).message}` };
    }
  };
}

/** A stable UUID for the answer to one event. */
export function answerId(eventId: string): string {
  const hex = createHash("sha256").update(`answer:${eventId}`).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

function newMessage(body: string): NewMessage | null {
  let event: unknown;
  try {
    event = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isRecord(event) || event["type"] !== "message.new") return null;
  const data = event["data"];
  const message = isRecord(data) ? data["message"] : undefined;
  if (!isRecord(data) || !isRecord(message)) return null;
  const { id: eventId } = event;
  const { channel_id: channelId } = data;
  const { id: messageId, sender_id: senderId } = message;
  if (
    typeof eventId !== "string" ||
    typeof channelId !== "string" ||
    typeof messageId !== "number" ||
    typeof senderId !== "string"
  )
    return null;
  return { eventId, channelId, messageId, senderId };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
