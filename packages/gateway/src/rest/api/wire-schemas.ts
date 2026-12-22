import { MESSAGE_CONTENT_MAX } from "@kithwire/chat-core";
import { Schema } from "effect";
import {
  CHANNEL_TYPE_MAX,
  CURSOR_PATTERN,
  CUSTOM_TYPE_MAX,
  DEFAULT_TEXT_MAX,
  FILE_NAME_MAX,
  MESSAGE_ATTACHMENTS_MAX,
  MIME_TYPE_MAX,
  PARTICIPANT_ROLE_MAX,
  STORAGE_KEY_MAX,
  isStorableText,
  UUID_PATTERN,
  WIRE_ID_PATTERN,
} from "../../validation/schemas";

// Text Postgres can store and clients can parse (validation/schemas.ts).
const storable = Schema.makeFilter(
  (value: unknown) =>
    isStorableText(value) ||
    "must be well-formed UTF-16 without NUL characters",
);

// The REST counterpart of the JSON schemas in validation/schemas.ts: the same
// limits and patterns, read from the same constants.

// Lengths count code points, as Ajv does for the frame schemas.
export const text = (maxLength = DEFAULT_TEXT_MAX) =>
  Schema.String.check(
    Schema.isMinCodePoints(1),
    Schema.isMaxCodePoints(maxLength),
    storable,
  );

// The "u" flag is what lets OpenApi.fromApi export the pattern
// (Schema.isPattern); without it openapi.json allows any string.
const matching = (pattern: string) =>
  Schema.String.check(Schema.isPattern(new RegExp(pattern, "u")));

export const Uuid = matching(UUID_PATTERN);

const positiveInt = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
);

// Clients may send BIGINT identifiers as numbers or as decimal strings; a
// handler reads one with wireId.
export const WireId = Schema.Union([positiveInt, matching(WIRE_ID_PATTERN)]);
export const WireIdText = matching(WIRE_ID_PATTERN);
export const CursorText = matching(CURSOR_PATTERN);
export const FileSize = positiveInt;

export const Metadata = Schema.Record(Schema.String, Schema.Unknown).check(
  storable,
);
export const MessageType = Schema.Literals(["text", "file", "custom"]);

// UTF-16 units, as the WebSocket's check (ws/handlers/message-send.ts).
export const Content = Schema.String.check(
  Schema.isMaxLength(MESSAGE_CONTENT_MAX),
  storable,
);
export const ChannelType = text(CHANNEL_TYPE_MAX);
export const ParticipantRole = text(PARTICIPANT_ROLE_MAX);
export const CustomType = text(CUSTOM_TYPE_MAX);

// A file a message attaches: the upload POST /channels/:id/uploads reserved,
// named by its storage_key, and the name it is shown under. The stored size
// and type are the reservation's, never the message's: a `file_size` that is
// sent must equal the reserved size, and `mime_type` is not stored.
const AttachmentUpload = Schema.Struct({
  storage_key: text(STORAGE_KEY_MAX),
  file_name: text(FILE_NAME_MAX),
  mime_type: Schema.optionalKey(text(MIME_TYPE_MAX)),
  file_size: Schema.optionalKey(FileSize),
});

export const MessageAttachments = Schema.Array(AttachmentUpload).check(
  Schema.isMaxLength(MESSAGE_ATTACHMENTS_MAX),
);

// An endpoint that takes no query parameters still declares the query, so that
// HttpApi decodes the query string and refuses any parameter in it. (An empty
// Struct alone accepts anything: it has no keys to be excess.)
export const NO_QUERY = Schema.Struct({}).check(Schema.isMaxProperties(0));
