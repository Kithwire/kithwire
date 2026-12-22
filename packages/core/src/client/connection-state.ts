import type { ConnectionState } from "../transport/types";

/**
 * What can happen to a transport: `connect` opens a socket (a retry while
 * reconnecting stays reconnecting), `open` completes it, `drop` is a socket
 * closing that the transport will retry, `refresh` a 4001 it retries once
 * with a new token, `authRejected` a refusal it will not retry, and
 * `disconnect` the client closing on purpose.
 */
export const CONNECTION_EVENTS = [
  "connect",
  "open",
  "drop",
  "refresh",
  "authRejected",
  "disconnect",
] as const;
export type ConnectionEvent = (typeof CONNECTION_EVENTS)[number];

const ending = {
  authRejected: "unauthorized",
  disconnect: "disconnected",
} as const;
const retrying = { drop: "reconnecting", refresh: "reconnecting" } as const;

const transitions: Record<
  ConnectionState,
  Partial<Record<ConnectionEvent, ConnectionState>>
> = {
  disconnected: { connect: "connecting" },
  unauthorized: { connect: "connecting", disconnect: "disconnected" },
  connecting: {
    connect: "connecting",
    open: "connected",
    ...retrying,
    ...ending,
  },
  connected: { connect: "connecting", ...retrying, ...ending },
  reconnecting: {
    connect: "reconnecting",
    open: "connected",
    ...retrying,
    ...ending,
  },
};

export function nextConnectionState(
  current: ConnectionState,
  event: ConnectionEvent,
): ConnectionState {
  const row = transitions[current];
  // The table is a plain object: an inherited key such as "constructor" is no event.
  return Object.prototype.hasOwnProperty.call(row, event)
    ? (row[event] ?? current)
    : current;
}
