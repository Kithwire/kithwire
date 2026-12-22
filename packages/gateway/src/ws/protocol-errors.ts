import {
  type ClientFrame,
  ErrorCodes,
  type ErrorFrame,
} from "@kithwire/chat-core";
import { Schema } from "effect";
import type { AuthDenied } from "../auth/session-auth";

// What a handler tells a client when it refuses a frame. Every class carries
// its wire code from core's ErrorCodes; errorFrame is the only place they
// become frames.
const Reply = { ref: Schema.optional(Schema.String), message: Schema.String };

export class AuthenticationFailed extends Schema.TaggedError<AuthenticationFailed>()(
  "AuthenticationFailed",
  Reply,
) {
  readonly code = ErrorCodes.AUTH_FAILED;
}

export class BadRequest extends Schema.TaggedError<BadRequest>()(
  "BadRequest",
  Reply,
) {
  readonly code = ErrorCodes.BAD_REQUEST;
}

export class NotParticipant extends Schema.TaggedError<NotParticipant>()(
  "NotParticipant",
  Reply,
) {
  readonly code = ErrorCodes.NOT_PARTICIPANT;
}

// Any resource the session cannot see: channel, message or card. Code 4004
// (CHANNEL_NOT_FOUND) is core's one not-found code.
export class NotFound extends Schema.TaggedError<NotFound>()(
  "NotFound",
  Reply,
) {
  readonly code = ErrorCodes.CHANNEL_NOT_FOUND;
}

export class RateLimited extends Schema.TaggedError<RateLimited>()(
  "RateLimited",
  Reply,
) {
  readonly code = ErrorCodes.RATE_LIMIT_EXCEEDED;
}

export const MESSAGE_NOT_FOUND = "Message not found";

// The reply carries the stored message, so the sender can settle its pending one.
export class DuplicateMessage extends Schema.TaggedError<DuplicateMessage>()(
  "DuplicateMessage",
  { ...Reply, id: Schema.Number, createdAt: Schema.String },
) {
  readonly code = ErrorCodes.DUPLICATE_MESSAGE;
}

export type ProtocolError =
  | AuthenticationFailed
  | BadRequest
  | NotParticipant
  | NotFound
  | RateLimited
  | DuplicateMessage;

// The reference a reply to the frame echoes; frames core declares without one
// may still carry it (validation/schemas.ts).
export const refOf = (frame: ClientFrame): string | undefined =>
  "ref" in frame && typeof frame.ref === "string" ? frame.ref : undefined;

// An authorization refusal as the client sees it.
export const fromAuthDenied = (
  error: AuthDenied,
  ref: string | undefined,
): ProtocolError => {
  switch (error.status) {
    case 401:
      return new AuthenticationFailed({ ref, message: error.reason });
    case 404:
      return new NotFound({ ref, message: error.reason });
    case 403:
      return new NotParticipant({ ref, message: error.reason });
  }
};

export const errorFrame = (error: ProtocolError): ErrorFrame => {
  const frame: ErrorFrame = {
    type: "error",
    ref: error.ref,
    code: error.code,
    message: error.message,
  };
  return error._tag === "DuplicateMessage"
    ? { ...frame, id: error.id, created_at: error.createdAt }
    : frame;
};

export const internalErrorFrame = (ref?: string): ErrorFrame => ({
  type: "error",
  ref,
  code: ErrorCodes.INTERNAL_ERROR,
  message: "Internal server error",
});
