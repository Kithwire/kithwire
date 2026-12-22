import {
  MESSAGE_CONTENT_MAX,
  STREAM_ACTIVITY_MAX_ITEMS,
  STREAM_REASONING_MAX,
  SYNC_BATCH_MAX,
} from "@kithwire/chat-core";
import fc from "fast-check";

type Frame = Record<string, unknown>;

// The ids a generated frame may name: the channels and messages of a test's
// world, plus whatever else fast-check makes up.
export interface FrameWorld {
  readonly channelIds: ReadonlyArray<string>;
  readonly messageIds: ReadonlyArray<number>;
  // Custom Cards, which card.action names and nothing deletes.
  readonly cardIds?: ReadonlyArray<number>;
}

const NO_WORLD: FrameWorld = { channelIds: [], messageIds: [] };

const uuid = fc.uuid({ version: 4 });
const fromWorld = <A>(known: ReadonlyArray<A>, other: fc.Arbitrary<A>) =>
  known.length === 0
    ? other
    : fc.oneof({ weight: 9, arbitrary: fc.constantFrom(...known) }, other);

const ref = fc.string({ minLength: 1, maxLength: 16 });
const shortText = (max: number) => fc.string({ minLength: 1, maxLength: max });
const wireId = (known: ReadonlyArray<number>) =>
  fromWorld(
    known,
    fc.oneof(
      fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
      fc.integer({ min: 1, max: 999_999 }).map(String),
    ),
  );
const json = fc.jsonValue({ maxDepth: 3 });
const jsonObject = fc.dictionary(fc.string({ maxLength: 8 }), json, {
  maxKeys: 4,
});
const activityItems = fc.array(
  fc.record(
    {
      id: shortText(16),
      label: shortText(32),
      status: fc.constantFrom("pending", "running", "done", "error"),
      tool_call_id: shortText(16),
    },
    { requiredKeys: ["id", "label", "status"] },
  ),
  { maxLength: STREAM_ACTIVITY_MAX_ITEMS },
);

// Every client frame type, valid against frameSchemas, naming the world's ids.
export const validFrameArbitrary = (
  world: FrameWorld = NO_WORLD,
): fc.Arbitrary<Frame> => {
  const channel = fromWorld(world.channelIds, uuid);
  const message = wireId(world.messageIds);
  const card = wireId(world.cardIds ?? world.messageIds);
  const cursor = fc.record({
    channel_id: channel,
    last_msg_id: fc.oneof(fc.constant(0), message, fc.constant("0")),
  });
  return fc.oneof(
    fc.record(
      {
        type: fc.constant("message.send"),
        ref,
        channel_id: channel,
        client_msg_id: uuid,
        content: fc.string({ minLength: 1, maxLength: 40 }),
        msg_type: fc.constantFrom("text", "custom"),
        custom_type: shortText(16),
        metadata: jsonObject,
      },
      { requiredKeys: ["type", "ref", "channel_id", "client_msg_id"] },
    ),
    fc.record(
      {
        type: fc.constant("message.update"),
        ref,
        channel_id: channel,
        message_id: message,
        content: fc.string({ maxLength: 40 }),
        metadata: jsonObject,
      },
      { requiredKeys: ["type", "ref", "channel_id", "message_id"] },
    ),
    fc.record({
      type: fc.constant("message.delete"),
      ref,
      channel_id: channel,
      message_id: message,
    }),
    fc.record(
      {
        type: fc.constantFrom("typing.start", "typing.stop"),
        ref,
        channel_id: channel,
      },
      { requiredKeys: ["type", "channel_id"] },
    ),
    fc.oneof(
      fc.record({
        type: fc.constant("stream.update"),
        channel_id: channel,
        stream_id: uuid,
        kind: fc.constantFrom("text", "reasoning"),
        text: fc.string({ maxLength: 60 }),
      }),
      fc.record({
        type: fc.constant("stream.update"),
        channel_id: channel,
        stream_id: uuid,
        kind: fc.constant("activity"),
        text: activityItems.map((items) => JSON.stringify(items)),
      }),
    ),
    fc.record({
      type: fc.constant("stream.end"),
      channel_id: channel,
      stream_id: uuid,
      status: fc.constantFrom("cancelled", "failed"),
    }),
    fc.record({
      type: fc.constant("card.action"),
      ref,
      channel_id: channel,
      message_id: card,
      action: shortText(16),
      data: jsonObject,
    }),
    fc.record({
      type: fc.constant("read.update"),
      channel_id: channel,
      last_read_msg_id: message,
    }),
    fc.record(
      {
        type: fc.constant("sync.request"),
        ref,
        channels: fc.oneof(
          { weight: 9, arbitrary: fc.array(cursor, { maxLength: 4 }) },
          // One over the batch limit (validation/schemas.ts).
          fc.array(cursor, {
            minLength: SYNC_BATCH_MAX + 1,
            maxLength: SYNC_BATCH_MAX + 1,
          }),
        ),
      },
      { requiredKeys: ["type", "channels"] },
    ),
  );
};

// Values a field may be replaced with: wrong types, edge ids, hostile text.
const hostileValue: fc.Arbitrary<unknown> = fc.oneof(
  json,
  fc.constantFrom(
    0,
    -1,
    2 ** 53,
    Number.MAX_SAFE_INTEGER,
    "0",
    "0x10",
    "1e3",
    "9007199254740993",
    "",
    "\ud800",
    "a\udc00b",
    "\u0000",
    "\u{1F600}",
    "x".repeat(MESSAGE_CONTENT_MAX + 1),
    "y".repeat(STREAM_REASONING_MAX + 1),
    null,
    [],
    {},
    { __proto__: null },
  ),
  fc.uuid(),
);

const keyOf = (frame: Frame) =>
  fc.constantFrom(...Object.keys(frame), "__proto__", "constructor", "extra");

// A valid frame with one thing wrong with it, or nothing.
export const mutatedFrameArbitrary = (
  world: FrameWorld = NO_WORLD,
): fc.Arbitrary<Frame> =>
  validFrameArbitrary(world).chain((frame) =>
    fc.oneof(
      { weight: 5, arbitrary: fc.constant(frame) },
      keyOf(frame).map((key) => {
        const { [key]: _, ...rest } = frame;
        return rest;
      }),
      fc
        .tuple(keyOf(frame), hostileValue)
        .map(([key, value]) => ({ ...frame, [key]: value })),
      uuid.map((foreign) => ({ ...frame, channel_id: foreign })),
      fc
        .constantFrom("__proto__", "constructor", "toString", "")
        .map((type) => ({ ...frame, type })),
      fc
        .integer({ min: 1, max: 40 })
        .map((depth) => ({ ...frame, metadata: deeplyNested(depth) })),
    ),
  );

const deeplyNested = (depth: number): unknown => {
  let value: unknown = 0;
  for (let i = 0; i < depth; i++) value = [value];
  return value;
};

// Socket text a client may send: frames, and text that is no frame at all.
export const rawFrameArbitrary = (
  world: FrameWorld = NO_WORLD,
): fc.Arbitrary<string> =>
  fc.oneof(
    { weight: 8, arbitrary: mutatedFrameArbitrary(world).map(serialize) },
    // A key twice: JSON.parse keeps the last.
    mutatedFrameArbitrary(world).map((frame) =>
      serialize(frame).replace(/^\{/, '{"type":"message.send",'),
    ),
    // Nesting too deep for a recursive JSON.stringify, written as text.
    fc
      .tuple(validFrameArbitrary(world), fc.integer({ min: 1000, max: 9000 }))
      .map(([frame, depth]) =>
        serialize({ ...frame, metadata: { deep: 0 } }).replace(
          '"deep":0',
          `"deep":${"[".repeat(depth)}0${"]".repeat(depth)}`,
        ),
      ),
    fc.string({ maxLength: 40 }),
    json.map((value) => JSON.stringify(value)),
    fc.constantFrom("", "null", "[]", "{", '{"type":', "\u0000"),
  );

// JSON.stringify, which writes an own `__proto__` key as JSON.parse reads it.
const serialize = (frame: Frame): string => JSON.stringify(frame);
