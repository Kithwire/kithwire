import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  decodeServerFrame,
  FrameDecodeError,
  SERVER_FRAME_TYPES,
} from "../protocol/decode-server-frame";
import type { ServerFrame } from "../protocol/frames";
import { CLIENT_ACTIONS } from "../protocol/client-actions";
import { fuzzParameters, fuzzTimeout } from "../testing";

// An oracle written from protocol/frames.ts, independent of the decoder's
// own shape table: what each server frame carries, and what kind of value.
type Kind =
  | "string"
  | "boolean"
  | "integer"
  | "id"
  | "object"
  | "actions"
  | readonly (string | number)[]
  | { items: FrameSpec };
interface FrameSpec {
  required: Record<string, Kind>;
  optional?: Record<string, Kind>;
}

const MESSAGE_TYPES = ["text", "file", "system", "custom"] as const;
const attachment: FrameSpec = {
  required: {
    storage_key: "string",
    file_name: "string",
    mime_type: "string",
    file_size: "integer",
  },
  optional: { id: "id", url: "string", thumbnail_key: "string" },
};
const messageExtras = {
  custom_type: "string",
  parent_id: "id",
  sender: "object",
  attachments: { items: attachment },
} as const;
const row = {
  id: "id",
  channel_id: "string",
  sender_id: "string",
  content: "string",
  metadata: "object",
  client_msg_id: "string",
  created_at: "string",
} as const;
const user = { channel_id: "string", user_id: "string" } as const;
const participant = {
  ...user,
  role: "string",
  joined_at: "string",
  metadata: "object",
} as const;
const stream = {
  channel_id: "string",
  stream_id: "string",
  sender_id: "string",
} as const;

const SPECS: Record<ServerFrame["type"], FrameSpec> = {
  "connection.established": {
    required: { user_id: "string", connected_at: "string" },
  },
  "connection.closing": { required: { reason: "string" } },
  "message.ack": {
    required: {
      ref: "string",
      id: "id",
      channel_id: "string",
      client_msg_id: "string",
      created_at: "string",
    },
  },
  "message.new": {
    required: { ...row, msg_type: MESSAGE_TYPES },
    optional: messageExtras,
  },
  "message.updated": {
    required: {
      id: "id",
      channel_id: "string",
      content: "string",
      metadata: "object",
      updated_at: "string",
    },
  },
  "message.deleted": { required: { id: "id", channel_id: "string" } },
  "typing.update": { required: { ...user, is_typing: "boolean" } },
  "stream.updated": {
    required: {
      ...stream,
      kind: ["text", "reasoning", "activity"],
      text: "string",
    },
  },
  "stream.ended": { required: { ...stream, status: ["cancelled", "failed"] } },
  "card.actioned": {
    required: {
      ...user,
      message_id: "id",
      action: "string",
      data: "object",
      at: "string",
    },
  },
  "card.ack": { required: { ref: "string", message_id: "id" } },
  "presence.update": {
    required: { user_id: "string", status: ["online", "offline"] },
  },
  "read.updated": { required: { ...user, last_read_msg_id: "id" } },
  "sync.response": {
    required: {
      channel_id: "string",
      messages: {
        items: {
          required: { ...row, type: MESSAGE_TYPES },
          optional: {
            ...messageExtras,
            updated_at: "string",
            is_deleted: "boolean",
          },
        },
      },
      has_more: "boolean",
    },
  },
  "participant.joined": { required: participant },
  "participant.left": { required: user },
  "participant.updated": { required: participant },
  error: {
    required: {
      code: [4000, 4001, 4003, 4004, 4029, 4090, 5000],
      message: "string",
    },
    optional: { ref: "string", id: "id", created_at: "string" },
  },
  "channel.capabilities": {
    required: { channel_id: "string", capabilities: "actions" },
  },
};

const json = fc.jsonValue({ maxDepth: 2 });
const object = fc.dictionary(fc.string({ maxLength: 6 }), json, {
  maxKeys: 4,
});

function valid(kind: Kind): fc.Arbitrary<unknown> {
  if (typeof kind === "object" && "items" in kind)
    return fc.array(frameOf(kind.items), { maxLength: 3 });
  if (typeof kind !== "string") return fc.constantFrom(...kind);
  return {
    string: fc.string({ maxLength: 12 }),
    boolean: fc.boolean(),
    integer: fc.integer(),
    id: fc.oneof(
      fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
      fc.integer({ min: 1, max: 999_999_999_999_999 }).map(String),
    ),
    object,
    actions: fc.array(fc.constantFrom(...CLIENT_ACTIONS), { maxLength: 3 }),
  }[kind];
}

/** Values no field of this kind may hold. */
function invalid(kind: Kind): fc.Arbitrary<unknown> {
  const notString = fc.oneof(
    fc.integer(),
    fc.boolean(),
    fc.constant(null),
    object,
  );
  if (typeof kind === "object" && "items" in kind)
    return fc.oneof(object, fc.constant([null]), fc.constant([1]));
  if (typeof kind !== "string")
    return fc
      .oneof(notString, fc.string())
      .filter((value) => !kind.includes(value as string | number));
  return {
    string: notString,
    boolean: fc.oneof(fc.integer(), fc.string(), fc.constant(null)),
    integer: fc.oneof(
      fc.double({ noInteger: true }),
      fc.string(),
      fc.constant(null),
    ),
    id: fc.oneof(
      fc.constantFrom(0, -1, 1.5, "0", "007", "1e3", "0x10", "", null, true),
      fc.integer({ min: 2 ** 53, max: 2 ** 60 }),
    ),
    object: fc.oneof(fc.constant(null), fc.array(json), fc.string()),
    actions: fc.oneof(
      fc.constant([1]),
      fc.constant(["channel.admin"]),
      fc.string(),
      object,
    ),
  }[kind];
}

function frameOf(spec: FrameSpec): fc.Arbitrary<Record<string, unknown>> {
  const required = Object.fromEntries(
    Object.entries(spec.required).map(([name, kind]) => [name, valid(kind)]),
  );
  const optional = Object.fromEntries(
    Object.entries(spec.optional ?? {}).map(([name, kind]) => [
      name,
      fc.oneof(valid(kind), fc.constant(null)),
    ]),
  );
  return fc.record(
    { ...required, ...optional },
    { requiredKeys: Object.keys(required) },
  );
}

const validFrame = fc
  .constantFrom(...SERVER_FRAME_TYPES)
  .chain((type) => frameOf(SPECS[type]).map((fields) => ({ ...fields, type })));

const decode = (frame: unknown) => decodeServerFrame(JSON.stringify(frame));

describe("decodeServerFrame properties", () => {
  it(
    "never throws, whatever the socket delivers",
    () => {
      fc.assert(
        fc.property(
          fc.oneof(
            fc.string(),
            fc.jsonValue().map((value) => JSON.stringify(value)),
            validFrame.map((frame) => JSON.stringify(frame)),
            fc.anything(),
          ),
          (raw) => {
            const decoded = decodeServerFrame(raw);
            if (!(decoded instanceof FrameDecodeError))
              expect(SERVER_FRAME_TYPES).toContain(decoded.type);
          },
        ),
        fuzzParameters(500),
      );
    },
    fuzzTimeout(),
  );

  it(
    "accepts every frame the protocol allows, with extra fields",
    () => {
      fc.assert(
        fc.property(validFrame, object, (frame, extra) => {
          const withExtra = { ...extra, ...frame };
          expect(decode(withExtra)).toEqual(
            JSON.parse(JSON.stringify(withExtra)),
          );
        }),
        fuzzParameters(500),
      );
    },
    fuzzTimeout(),
  );

  it(
    "refuses a frame missing a required field or holding a wrong value in one",
    () => {
      const broken = fc.constantFrom(...SERVER_FRAME_TYPES).chain((type) => {
        const spec = SPECS[type];
        const names = Object.keys(spec.required);
        return fc
          .tuple(
            frameOf(spec),
            fc
              .constantFrom(...names)
              .chain((name) =>
                fc.tuple(
                  fc.constant(name),
                  fc.option(invalid(spec.required[name]!), { nil: undefined }),
                ),
              ),
          )
          .map(([fields, [name, value]]) => {
            const frame: Record<string, unknown> = { ...fields, type };
            if (value === undefined) delete frame[name];
            else frame[name] = value;
            return { frame, type, name };
          });
      });
      fc.assert(
        fc.property(broken, ({ frame, type, name }) => {
          const decoded = decode(frame);
          expect(decoded).toBeInstanceOf(FrameDecodeError);
          expect(decoded).toMatchObject({
            reason: "malformed",
            frameType: type,
          });
          expect((decoded as FrameDecodeError).message).toContain(name);
        }),
        fuzzParameters(500),
      );
    },
    fuzzTimeout(),
  );

  it(
    "reports any other type as unknown, prototype keys included",
    () => {
      fc.assert(
        fc.property(
          fc
            .oneof(
              fc.string(),
              fc.constantFrom(
                "constructor",
                "__proto__",
                "toString",
                "hasOwnProperty",
              ),
            )
            .filter((type) => !(SERVER_FRAME_TYPES as string[]).includes(type)),
          (type) => {
            expect(decode({ type })).toMatchObject({ reason: "unknown_type" });
          },
        ),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );
});
