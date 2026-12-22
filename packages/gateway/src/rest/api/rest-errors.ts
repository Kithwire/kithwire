import { Schema } from "effect";

// What a REST handler tells a client when it refuses a request. Every class
// encodes to the body clients have always received, `{ "error": "<message>" }`;
// rest/server/error-responses.ts maps the failures HttpApi raises itself to the
// same shape.
const Reply = { error: Schema.String };

export class BadRequest extends Schema.Error<BadRequest>("BadRequest")(Reply, {
  httpApiStatus: 400,
}) {}

export class Unauthorized extends Schema.Error<Unauthorized>("Unauthorized")(
  Reply,
  { httpApiStatus: 401 },
) {}

export class Forbidden extends Schema.Error<Forbidden>("Forbidden")(Reply, {
  httpApiStatus: 403,
}) {}

export class NotFound extends Schema.Error<NotFound>("NotFound")(Reply, {
  httpApiStatus: 404,
}) {}

export class TooManyRequests extends Schema.Error<TooManyRequests>(
  "TooManyRequests",
)(Reply, { httpApiStatus: 429 }) {}

// The gateway gave up on a request it would otherwise serve, to protect the
// rest of its work (a search over its statement timeout, db/messages.ts) or
// because storage could not confirm a file message's upload
// (rest/server/upload-confirmation.ts): not the client's fault, so not 4xx,
// and not a defect, so not 500. The client may retry later or narrow the
// request.
export class ServiceUnavailable extends Schema.Error<ServiceUnavailable>(
  "ServiceUnavailable",
)(Reply, { httpApiStatus: 503 }) {}

// What GET /ready checks: Postgres through the write pool, through the
// read-only pool, and the LISTEN sessions fan-out arrives on.
export const READINESS_DEPENDENCIES = [
  "database_write",
  "database_read",
  "listener",
] as const;
export type ReadinessDependency = (typeof READINESS_DEPENDENCIES)[number];

// GET /ready while the gateway cannot do its work: `failing` names every
// dependency that did not answer, so a probe's log says which.
export class NotReady extends Schema.Error<NotReady>("NotReady")(
  {
    error: Schema.String,
    failing: Schema.Array(Schema.Literals(READINESS_DEPENDENCIES)),
  },
  { httpApiStatus: 503 },
) {}

// A retried send: the stored message's id and created_at acknowledge it, as the
// WebSocket's 4090 does (ws/handlers/message-send.ts).
export class DuplicateMessage extends Schema.Error<DuplicateMessage>(
  "DuplicateMessage",
)(
  { error: Schema.String, id: Schema.Int, created_at: Schema.String },
  { httpApiStatus: 409 },
) {}

// Adding a member to a channel at CHANNEL_MAX_MEMBERS, or creating one with
// more. 400 like the other refused participants: 409 is the retried send that
// native SDKs read as 4090. `max_members` tells it apart from other 400s.
export class ChannelFull extends Schema.Error<ChannelFull>("ChannelFull")(
  { error: Schema.String, max_members: Schema.Int },
  { httpApiStatus: 400 },
) {}

// The request names something another resource already holds, such as the
// name of an unrevoked API key of the same Application, or something whose
// state does not allow it: an upload that is expired, already attached to a
// message or not stored yet.
export class Conflict extends Schema.Error<Conflict>("Conflict")(Reply, {
  httpApiStatus: 409,
}) {}
