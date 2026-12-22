import type { ChatClient, Message } from "@kithwire/chat-core";
import {
  verifyWebhookSignature,
  WEBHOOK_SIGNATURE_HEADER,
} from "@kithwire/server/webhooks";
import { AGENT_INPUT_CUSTOM_TYPE } from "./agent-input-card";
import { authFor, toEveContent } from "./kithwire-to-eve";
import type {
  EveInputResponse,
  EveRouteFactory,
  EveSource,
  KithwireWebhookConfig,
  WebhookClaims,
} from "./types";

export const WEBHOOK_PATH = "/kithwire/webhook";

/** The two events an Agent acts on; every other type is acknowledged and dropped. */
type AgentEvent =
  | { type: "message.new"; channelId: string; messageId: number; by: string }
  | {
      type: "card.actioned";
      channelId: string;
      messageId: number;
      by: string;
      cardSender: string;
      customType: string | null;
      sequence: number;
    };

interface Envelope {
  id: string;
  event: AgentEvent | null;
}

/** How long a delivery may hold an event before another may take it over. */
export const CLAIM_LEASE_MS = 60_000;
/** What a duplicate of an event still being handled is told to wait. */
export const PROCESSING_RETRY_AFTER_SECONDS = 10;

export interface MemoryClaimsOptions {
  /**
   * Event ids remembered, default 10,000. Completed ids are forgotten first,
   * oldest first, then claims whose lease has passed; a claim still being
   * handled is never forgotten, so the store can briefly hold more.
   */
  capacity?: number;
  /** Default {@link CLAIM_LEASE_MS}. */
  leaseMs?: number;
  /** Milliseconds since the epoch. Default `Date.now`. */
  now?: () => number;
}

interface HeldClaim {
  readonly token: string;
  // When the delivery handling the event loses its hold.
  readonly until: number;
}

/**
 * Claims held in this process: enough for one replica. Several replicas need
 * one shared store (see {@link WebhookClaims}), or each would run its own
 * turn for a delivery Kithwire retried to another replica.
 */
export function createMemoryClaims({
  capacity = 10_000,
  leaseMs = CLAIM_LEASE_MS,
  now = Date.now,
}: MemoryClaimsOptions = {}): WebhookClaims {
  // Each Map iterates in insertion order: its first key is its oldest.
  const done = new Set<string>();
  const held = new Map<string, HeldClaim>();
  // The oldest completed id, else the oldest lapsed claim; false when
  // every entry is a claim still being handled.
  const forgetOldest = () => {
    for (const id of done) {
      done.delete(id);
      return true;
    }
    const at = now();
    for (const [id, claim] of held)
      if (claim.until <= at) {
        held.delete(id);
        return true;
      }
    return false;
  };
  // Back to the capacity as far as entries can be forgotten: claims taken in
  // a burst count until they complete, and their completions are trimmed.
  const trim = () => {
    while (done.size + held.size > capacity && forgetOldest()) {}
  };
  const isCurrent = (eventId: string, token: string) =>
    held.get(eventId)?.token === token;
  return {
    async claim(eventId) {
      if (done.has(eventId)) return { status: "done" };
      const current = held.get(eventId);
      if (current !== undefined && current.until > now())
        return { status: "processing" };
      const token = crypto.randomUUID();
      held.delete(eventId);
      held.set(eventId, { token, until: now() + leaseMs });
      trim();
      return { status: "claimed", token };
    },
    async complete(eventId, token) {
      if (!isCurrent(eventId, token)) return;
      held.delete(eventId);
      done.add(eventId);
      trim();
    },
    async release(eventId, token) {
      if (isCurrent(eventId, token)) held.delete(eventId);
    },
  };
}

/**
 * Kithwire → Eve over a signed webhook (docs/webhooks.md) instead of the socket:
 * any replica can take a delivery, and the event id decides which one runs
 * the turn. The endpoint needs `message.new` and `card.actioned` and no
 * `include_content`: the event says which Message, and the Agent reads it
 * over REST with its own membership, which also yields attachment URLs.
 */
export function webhookRoute<TRoute>(
  POST: EveRouteFactory<TRoute>,
  client: ChatClient,
  agentUserId: string,
  config: KithwireWebhookConfig,
  ensureConnected: () => Promise<void>,
): TRoute {
  const claims = config.claims ?? createMemoryClaims();
  return POST(WEBHOOK_PATH, async (request, { from }) => {
    // Verified over the bytes as they arrived, before any parsing.
    const body = await request.text();
    const signed = await verifyWebhookSignature({
      secret: config.secret,
      header: request.headers.get(WEBHOOK_SIGNATURE_HEADER),
      body,
      ...(config.toleranceSeconds === undefined
        ? {}
        : { toleranceSeconds: config.toleranceSeconds }),
    });
    if (!signed)
      return Response.json({ error: "Invalid signature" }, { status: 401 });

    let envelope: Envelope;
    try {
      envelope = parseEnvelope(JSON.parse(body));
    } catch (error) {
      return Response.json(
        { error: (error as Error).message },
        { status: 400 },
      );
    }
    const { id, event } = envelope;
    if (event === null || event.by === agentUserId) return done();
    return once(claims, id, async () => {
      await ensureConnected();
      await deliver(client, agentUserId, event, from(event.channelId));
    });
  });
}

/**
 * Runs `turn` for the event unless a delivery of it already did, and answers
 * Kithwire. Kithwire delivers at least once: a retry, to this replica or another,
 * carries the same event id. Only a turn that ran is acknowledged: while
 * another delivery is still handling the event it may yet fail, and a 2xx
 * here would end Kithwire's retries with nobody having run the turn.
 */
async function once(
  claims: WebhookClaims,
  eventId: string,
  turn: () => Promise<void>,
): Promise<Response> {
  const claim = await claims.claim(eventId);
  if (claim.status === "done") return done();
  if (claim.status === "processing") return stillProcessing();
  try {
    await turn();
  } catch (error) {
    // Not handled: give the claim back and let Kithwire retry.
    await claims.release(eventId, claim.token);
    console.error("[kithwire-eve] handling a webhook event failed:", error);
    return Response.json({ error: "Not handled" }, { status: 500 });
  }
  try {
    await claims.complete(eventId, claim.token);
  } catch (error) {
    // The turn ran: acknowledged all the same. Until the claim's lease ends
    // a duplicate is told to wait; after it, one would run again.
    console.error(
      "[kithwire-eve] recording a handled webhook event failed:",
      error,
    );
  }
  return done();
}

const done = () => new Response(null, { status: 204 });

// Not a 2xx, so Kithwire keeps the delivery and retries on its own schedule.
const stillProcessing = () =>
  Response.json(
    { error: "The event is still being handled" },
    {
      status: 409,
      headers: { "retry-after": String(PROCESSING_RETRY_AFTER_SECONDS) },
    },
  );

async function deliver(
  client: ChatClient,
  agentUserId: string,
  event: AgentEvent,
  source: EveSource,
): Promise<void> {
  if (event.type === "message.new") {
    const message = await readAsAgent(client, event.channelId, event.messageId);
    const content = message ? toEveContent(message) : null;
    if (content === null) return;
    await source.send(content, { auth: authFor(event.by, event.channelId) });
    return;
  }
  // Only the first answer to one of this Agent's Agent Input cards counts;
  // the card records later ones but Eve has moved on.
  if (
    event.cardSender !== agentUserId ||
    event.customType !== AGENT_INPUT_CUSTOM_TYPE ||
    event.sequence !== 1
  )
    return;
  const card = await readAsAgent(client, event.channelId, event.messageId);
  const response = card ? answerOn(card) : null;
  if (response === null) return;
  await source.respond([response], {
    auth: authFor(event.by, event.channelId),
  });
}

/**
 * The Message as the Agent may read it, or `null` when it may not (the
 * endpoint receives every Channel of the Application, the Agent's or not) or
 * when it is gone.
 */
async function readAsAgent(
  client: ChatClient,
  channelId: string,
  messageId: number,
): Promise<Message | null> {
  try {
    const page = await client.getMessages(channelId, {
      after: messageId - 1,
      limit: 1,
    });
    return page.messages.find((message) => message.id === messageId) ?? null;
  } catch (error) {
    if (isRefusal(error)) return null;
    throw error;
  }
}

const isRefusal = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "status" in error &&
  (error.status === 403 || error.status === 404);

/** The card's first recorded Card Action as Eve's answer to its request. */
function answerOn(card: Message): EveInputResponse | null {
  const requestId = card.metadata["request_id"];
  const actions = card.metadata["_actions"];
  const first: unknown = Array.isArray(actions) ? actions[0] : undefined;
  if (typeof requestId !== "string" || !isRecord(first)) return null;
  const data = isRecord(first["data"]) ? first["data"] : {};
  const text = data["text"];
  if (typeof text === "string" && text !== "") return { requestId, text };
  const action = first["action"];
  return typeof action === "string" ? { requestId, optionId: action } : null;
}

/** Reads what the Agent needs of an envelope; throws on one Kithwire never sends. */
export function parseEnvelope(raw: unknown): Envelope {
  if (!isRecord(raw)) throw new Error("body must be an object");
  const { id, type, data } = raw;
  if (typeof id !== "string" || id === "")
    throw new Error("id must be a non-empty string");
  if (typeof type !== "string") throw new Error("type must be a string");
  if (type !== "message.new" && type !== "card.actioned")
    return { id, event: null };
  if (!isRecord(data) || !isRecord(data["message"]))
    throw new Error("data.message must be an object");
  const message = data["message"];
  const channelId = text(data["channel_id"], "data.channel_id");
  const messageId = positive(message["id"], "data.message.id");
  const cardSender = text(message["sender_id"], "data.message.sender_id");
  if (type === "message.new")
    return {
      id,
      event: { type, channelId, messageId, by: cardSender },
    };
  const customType = message["custom_type"];
  return {
    id,
    event: {
      type,
      channelId,
      messageId,
      by: text(data["user_id"], "data.user_id"),
      cardSender,
      customType: typeof customType === "string" ? customType : null,
      sequence: positive(data["sequence"], "data.sequence"),
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || value === "")
    throw new Error(`${name} must be a non-empty string`);
  return value;
}

function positive(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new Error(`${name} must be a positive integer`);
  return value;
}
