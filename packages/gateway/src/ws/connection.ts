import { identityKey, type SessionPrincipal } from "../auth/policy";
import type { ServerFrame } from "@kithwire/chat-core";
import type { Effect } from "effect";

// A frame and its wire text. A broadcast encodes its frame once and hands the
// same EncodedFrame to every recipient (ws/broadcast-delivery.ts).
export interface EncodedFrame {
  readonly frame: ServerFrame;
  readonly text: string;
}

// What the transport hands to the gateway for each socket. Nothing past this
// interface knows how frames travel: every operation is safe to call on a
// socket that is already closing, and none fails.
export interface Connection {
  readonly id: string;
  // principal.userId, the name every log line and frame uses.
  readonly userId: string;
  readonly principal: SessionPrincipal;
  send(frame: ServerFrame): Effect.Effect<void>;
  sendEncoded(frame: EncodedFrame): Effect.Effect<void>;
  close(code: number, reason: string): Effect.Effect<void>;
}

export const SHUTDOWN_REASON = "Server shutting down";

// How a socket whose session ended is closed, so the client refreshes it.
export const SESSION_REVOKED = {
  code: 4001,
  reason: "session_revoked",
} as const;
export const SESSION_EXPIRED = {
  code: 4001,
  reason: "session_expired",
} as const;

// The only place a frame becomes wire text.
export const encodeFrame = (frame: ServerFrame): EncodedFrame => ({
  frame,
  text: JSON.stringify(frame),
});

// A user of one application: users are scoped by application everywhere.
export type UserIdentity = Pick<SessionPrincipal, "applicationId" | "userId">;

export const connectionKey = ({ principal }: Connection) =>
  identityKey(principal.applicationId, principal.userId);
