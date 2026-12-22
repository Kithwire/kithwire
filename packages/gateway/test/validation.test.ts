import { it as effectIt } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import {
  frameSchemas,
  parseStreamActivity,
  hasReservedMetadataKey,
  validFrame,
  exceedsJsonCap,
} from "../src/validation/schemas";
import { decodeFrame } from "../src/ws/frame-decoder";
import { errorFrame } from "../src/ws/protocol-errors";

const channel = "aaaaaaaa-0000-4000-8000-000000000001";
const base = { channel_id: channel, ref: "check" };
const validFrames: Array<Record<string, unknown>> = [
  {
    ...base,
    type: "message.send",
    msg_type: "custom",
    client_msg_id: channel,
    custom_type: "card",
    content: "hello",
    metadata: {},
  },
  { ...base, type: "message.update", message_id: 1, content: "edit" },
  { ...base, type: "message.delete", message_id: 1 },
  { ...base, type: "typing.start" },
  { ...base, type: "typing.stop" },
  {
    ...base,
    type: "stream.update",
    stream_id: channel,
    kind: "reasoning",
    text: "x".repeat(8000),
  },
  { ...base, type: "stream.end", stream_id: channel, status: "failed" },
  {
    ...base,
    type: "card.action",
    message_id: 1,
    action: "vote",
    data: { choice: "yes" },
  },
  { ...base, type: "read.update", last_read_msg_id: 1 },
  { type: "sync.request", channels: [{ channel_id: channel, last_msg_id: 0 }] },
];

describe("WebSocket validation", () => {
  effectIt.effect.each(validFrames)(
    "accepts $type and refuses a malformed shape with 4000 and its ref",
    (frame) =>
      Effect.gen(function* () {
        expect(validFrame(frame)).toBe(true);
        expect(yield* decodeFrame(JSON.stringify(frame))).toEqual(frame);

        const malformed = { ...frame, channel_id: 7, ref: "invalid-ref" };
        const refusal = yield* decodeFrame(JSON.stringify(malformed)).pipe(
          Effect.flip,
        );
        expect(errorFrame(refusal)).toMatchObject({
          type: "error",
          code: 4000,
          ref: "invalid-ref",
        });
      }),
  );
  const stream = `"type":"stream.update","ref":"lone","channel_id":"${channel}","stream_id":"${channel}","kind":"text"`;
  const send = `"type":"message.send","ref":"lone","channel_id":"${channel}","client_msg_id":"${channel}"`;
  effectIt.effect.each([
    { where: "a stream text", raw: `{${stream},"text":"\\ud800"}` },
    {
      where: "a metadata value",
      raw: `{${send},"metadata":{"note":"a\\udc00b"}}`,
    },
    { where: "a metadata key", raw: `{${send},"metadata":{"\\udbff":1}}` },
  ])("refuses a lone surrogate in $where with 4000 and its ref", ({ raw }) =>
    Effect.gen(function* () {
      const refusal = yield* decodeFrame(raw).pipe(Effect.flip);
      expect(errorFrame(refusal)).toMatchObject({ code: 4000, ref: "lone" });
    }),
  );
  effectIt.effect("accepts a surrogate pair (an emoji) escaped in JSON", () =>
    Effect.gen(function* () {
      const frame = yield* decodeFrame(
        `{"type":"typing.start","ref":"\\ud83d\\ude00","channel_id":"${channel}"}`,
      );
      expect(frame).toMatchObject({ ref: "\u{1F600}" });
    }),
  );
  effectIt.effect("refuses text that is not JSON with 4000 and no ref", () =>
    Effect.gen(function* () {
      const refusal = yield* decodeFrame("{not json").pipe(Effect.flip);
      expect(errorFrame(refusal)).toEqual({
        type: "error",
        code: 4000,
        message: "Invalid JSON",
      });
    }),
  );
  it.each([
    null,
    [],
    1,
    { type: "unknown", ref: "x" },
    { type: "toString" },
    { ...validFrames[0], msg_type: "system" },
    { ...validFrames[0], custom_type: "x".repeat(65) },
    { ...validFrames[5], text: "x".repeat(8001) },
    { ...validFrames[5], kind: "delta" },
    { ...validFrames[5], stream_id: "not-a-uuid" },
    { ...validFrames[6], status: "done" },
    { ...validFrames[7], ref: undefined },
    { ...validFrames[7], action: "x".repeat(65) },
    { ...validFrames[7], action: "" },
    { ...validFrames[7], data: "yes" },
    { ...validFrames[7], data: undefined },
    { ...validFrames[7], message_id: "0" },
  ])("rejects invalid input %j", (frame) => {
    expect(validFrame(frame)).toBe(false);
  });
  it("measures the 10KB cap in UTF-8 bytes, not string length", () => {
    const card = validFrames[7]!;
    // 5000 CJK characters are 5011 UTF-16 code units but 15011 bytes.
    const multibyte = "界".repeat(5000);
    expect(JSON.stringify({ text: multibyte }).length).toBeLessThan(10240);
    expect(validFrame({ ...card, data: { text: multibyte } })).toBe(false);
    expect(
      validFrame({ ...validFrames[0], metadata: { text: multibyte } }),
    ).toBe(false);
    expect(exceedsJsonCap({ text: multibyte })).toBe(true);
    expect(exceedsJsonCap({ text: "界".repeat(3000) })).toBe(false);
    expect(exceedsJsonCap(undefined)).toBe(false);
  });
  it("caps card.action data at 10KB like message metadata", () => {
    const card = validFrames[7]!;
    expect(validFrame({ ...card, data: { blob: "x".repeat(10000) } })).toBe(
      true,
    );
    expect(validFrame({ ...card, data: { blob: "x".repeat(10240) } })).toBe(
      false,
    );
    expect(
      validFrame({ ...validFrames[0], metadata: { blob: "x".repeat(10240) } }),
    ).toBe(false);
  });
  it("accepts a decimal-string message_id on card.action", () => {
    expect(validFrame({ ...validFrames[7], message_id: "42" })).toBe(true);
  });
  it("accepts stream frames without a ref", () => {
    const { ref: _ref, ...update } = validFrames[5]!;
    expect(validFrame(update)).toBe(true);
  });
  it("covers every supported frame type", () => {
    expect(validFrames.map((f) => f.type).sort()).toEqual(
      Object.keys(frameSchemas).sort(),
    );
  });
});

describe("reserved metadata keys", () => {
  it.each([
    { _actions: [] },
    { _actions: null },
    { other: 1, _actions: [{ action: "x" }] },
  ])("flags %j", (metadata) => {
    expect(hasReservedMetadataKey(metadata)).toBe(true);
  });
  it.each([undefined, null, {}, { actions: [] }, [], "_actions", 7])(
    "ignores %j",
    (metadata) => {
      expect(hasReservedMetadataKey(metadata)).toBe(false);
    },
  );
});

describe("stream activity", () => {
  const item = { id: "1", label: "Read file", status: "running" };
  it("parses a bounded array of activity items", () => {
    const items = Array.from({ length: 20 }, (_, i) => ({
      ...item,
      id: String(i),
      tool_call_id: `call_${i}`,
    }));
    expect(parseStreamActivity(JSON.stringify(items))).toHaveLength(20);
    expect(parseStreamActivity("[]")).toEqual([]);
  });
  it.each([
    "not json",
    JSON.stringify(item),
    JSON.stringify(Array.from({ length: 21 }, () => item)),
    JSON.stringify([{ ...item, status: "paused" }]),
    JSON.stringify([{ id: "1", status: "done" }]),
    JSON.stringify([{ ...item, id: 7 }]),
    JSON.stringify([{ ...item, extra: true }]),
  ])("rejects %s", (text) => {
    expect(parseStreamActivity(text)).toBeNull();
  });
});
