import {
  STREAM_ACTIVITY_MAX_ITEMS,
  STREAM_REASONING_MAX,
  STREAM_TEXT_MAX,
  type StreamEndFrame,
  type StreamUpdateFrame,
} from "@kithwire/chat-core";
import { Effect } from "effect";
import { Metrics } from "../../observability/metrics";
import { RateLimiters } from "../../rate-limit/rate-limiters";
import { parseStreamActivity } from "../../validation/schemas";
import type { Connection } from "../connection";
import { Connections } from "../connections";
import { BadRequest } from "../protocol-errors";
import { Streams } from "../streams";
import { requireWithinRateLimit } from "./guards";

// What is wrong with the text of a Stream snapshot, if anything.
const textViolation = (kind: StreamUpdateFrame["kind"], text: string) => {
  switch (kind) {
    case "text":
      return text.length > STREAM_TEXT_MAX
        ? `text exceeds ${STREAM_TEXT_MAX} characters`
        : undefined;
    case "reasoning":
      return text.length > STREAM_REASONING_MAX
        ? `reasoning exceeds ${STREAM_REASONING_MAX} characters`
        : undefined;
    case "activity":
      return parseStreamActivity(text)
        ? undefined
        : `activity must be a JSON array of at most ${STREAM_ACTIVITY_MAX_ITEMS} activity items`;
  }
};

// The dispatcher drops Stream frames of non-participants silently, like typing.
export const makeStreamHandlers = Effect.gen(function* () {
  const connections = yield* Connections;
  const streams = yield* Streams;
  const limits = yield* RateLimiters;
  const metrics = yield* Metrics;

  const update = Effect.fnUntraced(function* (
    connection: Connection,
    frame: StreamUpdateFrame,
  ) {
    const { channel_id: channelId, stream_id: streamId, ref } = frame;
    yield* requireWithinRateLimit(
      limits.streamFrame(connection.principal),
      ref,
    );
    const violation = textViolation(frame.kind, frame.text);
    if (violation) return yield* new BadRequest({ ref, message: violation });

    metrics.streamFrames.inc();
    yield* connections.broadcastToChannelExcept(channelId, connection.userId, {
      type: "stream.updated",
      channel_id: channelId,
      stream_id: streamId,
      kind: frame.kind,
      text: frame.text,
      sender_id: connection.userId,
    });
    yield* streams.keepAlive(connection.principal, channelId, streamId);
  });

  const end = Effect.fnUntraced(function* (
    connection: Connection,
    frame: StreamEndFrame,
  ) {
    const { channel_id: channelId, stream_id: streamId } = frame;
    yield* requireWithinRateLimit(
      limits.streamFrame(connection.principal),
      frame.ref,
    );
    metrics.streamFrames.inc();
    yield* streams.finish(
      connection.principal,
      channelId,
      streamId,
      frame.status,
    );
  });

  return { update, end };
});
