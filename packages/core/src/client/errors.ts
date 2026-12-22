// Every failure the client reports is one of these (or AuthError), so callers
// can tell them apart by class instead of by message text.

/** The gateway refused a frame; `code` is one of ErrorCodes (protocol/errors.ts). */
export class ProtocolError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly ref?: string,
  ) {
    super(message);
    this.name = "ProtocolError";
  }
}

function describeValue(value: unknown): string {
  try {
    return String(JSON.stringify(value));
  } catch {
    return String(value);
  }
}

/** A gateway response or frame carried a value the gateway never sends. */
export class InvalidPayloadError extends Error {
  constructor(
    readonly field: string,
    readonly value: unknown,
  ) {
    super(`Invalid ${field}: ${describeValue(value)}`);
    this.name = "InvalidPayloadError";
  }
}

/** The connection ended before the gateway acknowledged the send. */
export class ConnectionClosedError extends Error {
  constructor(
    message = "Connection closed before server acknowledged message",
  ) {
    super(message);
    this.name = "ConnectionClosedError";
  }
}

/** The client is not connected, and this operation is never queued. */
export class NotConnectedError extends Error {
  constructor() {
    super("Not connected");
    this.name = "NotConnectedError";
  }
}

/** No acknowledgement (or connection.established) arrived in time. */
export class TimeoutError extends Error {
  constructor(
    readonly operation: "message" | "card" | "connect",
    message: string,
  ) {
    super(message);
    this.name = "TimeoutError";
  }
}

/** A disconnect, reconnect or other user's session overtook the request. */
export class RequestSupersededError extends Error {
  constructor() {
    super("Request superseded");
    this.name = "RequestSupersededError";
  }
}

/** The caller aborted the request. */
export class RequestCancelledError extends Error {
  constructor() {
    super("Request cancelled");
    this.name = "RequestCancelledError";
  }
}

/** A queued send outlived the cache's stale threshold and was not sent. */
export class SendExpiredError extends Error {
  constructor() {
    super("Queued message expired before it could be sent");
    this.name = "SendExpiredError";
  }
}

/**
 * Stored sends of the identity that no run could send (beyond the gateway's
 * limits, or unreadable) were removed when the queue opened; the rest are
 * sent. A diagnostic: nothing failed for the caller.
 */
export class StoredSendsDiscardedError extends Error {
  constructor(readonly count: number) {
    super(`Discarded ${count} unreadable offline queue entries`);
    this.name = "StoredSendsDiscardedError";
  }
}

/**
 * The gateway refused a member: the channel already has `maxMembers` active
 * members (the gateway's `CHANNEL_MAX_MEMBERS`), or a new channel listed more.
 */
export class ChannelFullError extends Error {
  constructor(
    readonly maxMembers: number,
    message: string,
  ) {
    super(message);
    this.name = "ChannelFullError";
  }
}
