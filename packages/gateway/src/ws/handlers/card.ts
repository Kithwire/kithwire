import type { CardActionFrame } from "@kithwire/chat-core";
import { DateTime, Effect, Option } from "effect";
import { MessageRepository } from "../../db/messages";
import { Metrics } from "../../observability/metrics";
import { RateLimiters } from "../../rate-limit/rate-limiters";
import type { Connection } from "../connection";
import { Connections } from "../connections";
import { NotFound } from "../protocol-errors";
import { requireWithinRateLimit } from "./guards";

// Missing, deleted, foreign-channel and non-custom targets all read as "no
// such card", so the reply leaks nothing about other channels.
const CARD_NOT_FOUND = "Card not found";

// Records a participant's response to a Custom Card under the card's reserved
// `metadata._actions` and fans it out. The atomic jsonb append fires the
// UPDATE trigger, so `message.updated` reaches members through the notifier;
// `card.actioned` is broadcast from here, including to the sender.
export const makeCardActionHandler = Effect.gen(function* () {
  const connections = yield* Connections;
  const messages = yield* MessageRepository;
  const limits = yield* RateLimiters;
  const metrics = yield* Metrics;

  return Effect.fn("CardHandler.action")(function* (
    connection: Connection,
    frame: CardActionFrame,
  ) {
    const { ref, channel_id: channelId, action, data } = frame;
    const messageId = frame.message_id;
    const notFound = new NotFound({ ref, message: CARD_NOT_FOUND });

    // Card Actions share the per-user message bucket (30/min).
    yield* requireWithinRateLimit(limits.cardAction(connection.principal), ref);

    const at = yield* Effect.map(DateTime.now, DateTime.formatIso);
    // Atomic UPDATE enforces id, channel_id, type = 'custom' and is_deleted = false.
    const updated = yield* messages.appendCardAction(messageId, channelId, {
      user_id: connection.userId,
      action,
      data,
      at,
    });
    if (Option.isNone(updated)) return yield* notFound;
    metrics.cardActions.inc();

    yield* connections.broadcastToChannel(channelId, {
      type: "card.actioned",
      channel_id: channelId,
      message_id: messageId,
      action,
      data,
      user_id: connection.userId,
      at,
    });
    yield* connection.send({ type: "card.ack", ref, message_id: messageId });
  });
});
