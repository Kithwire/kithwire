import { Effect } from "effect";
import type {
  Connection,
  SESSION_EXPIRED,
  SESSION_REVOKED,
} from "./connection";

// Where a socket's session was found to have ended. Every 4001 a client sees
// is logged with one, so that a 4001 under load can be traced to its cause.
export type SessionCloseSite =
  // Present credentials refused when the socket opened.
  | "upgrade"
  // The session's expiry passed while the socket was open.
  | "expiry"
  // A kithwire_auth notification named the session or its user.
  | "revocation"
  // The session sweep (every minute, and after missed notifications).
  | "sweep"
  // A capability refresh read the session as inactive.
  | "capability_refresh"
  // A broadcast's delivery authorization read the session as inactive.
  | "delivery"
  // A frame's authorization read the session as inactive: the gateway answers
  // error 4001, on which the SDKs close the socket with 4001.
  | "frame";

export type SessionClose = typeof SESSION_REVOKED | typeof SESSION_EXPIRED;

export const logSessionClose = (site: SessionCloseSite, close: SessionClose) =>
  Effect.logInfo("WebSocket session closed").pipe(
    Effect.annotateLogs({
      closeCode: close.code,
      closeReason: close.reason,
      closeSite: site,
    }),
  );

// Logs the close with the connection it ends, from whichever fiber closes it.
export const closeSession = (
  connection: Connection,
  close: SessionClose,
  site: SessionCloseSite,
) =>
  logSessionClose(site, close).pipe(
    Effect.annotateLogs({
      connId: connection.id,
      userId: connection.userId,
      applicationId: connection.principal.applicationId,
    }),
    Effect.andThen(connection.close(close.code, close.reason)),
  );
