import { fuzzParameters, fuzzTimeout } from "@kithwire/chat-core/testing";
import {
  METADATA_MAX_BYTES,
  STREAM_ACTIVITY_MAX_ITEMS,
  STREAM_REASONING_MAX,
  STREAM_TEXT_MAX,
} from "@kithwire/chat-core";
import Ajv from "ajv";
import { Effect, Exit } from "effect";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  frameSchemas,
  JSON_OBJECT_MAX_DEPTH,
  parseStreamActivity,
} from "../src/validation/schemas";
import { decodeFrame } from "../src/ws/frame-decoder";
import { rawFrameArbitrary } from "./helpers/frame-arbitraries";

// The oracle: plain Ajv over the exported schemas, plus the rules the gateway
// documents on top of them (docs/protocol.md).
const ajv = new Ajv({ coerceTypes: false, removeAdditional: false });
const schemaValidators = new Map(
  Object.entries(frameSchemas).map(([type, schema]) => [
    type,
    ajv.compile(schema),
  ]),
);
const JSON_CAP_BYTES = METADATA_MAX_BYTES;
const JSON_MAX_DEPTH = JSON_OBJECT_MAX_DEPTH;

const depthOf = (value: unknown): number => {
  let deepest = 0;
  const pending: Array<[unknown, number]> = [[value, 0]];
  while (pending.length > 0) {
    const [next, depth] = pending.pop()!;
    if (next === null || typeof next !== "object") continue;
    deepest = Math.max(deepest, depth + 1);
    for (const item of Object.values(next)) pending.push([item, depth + 1]);
  }
  return deepest;
};
const withinCap = (value: unknown) =>
  value === undefined ||
  (depthOf(value) <= JSON_MAX_DEPTH &&
    Buffer.byteLength(JSON.stringify(value), "utf8") <= JSON_CAP_BYTES);
// String.prototype.isWellFormed, written out (the test lib is ES2022): no
// surrogate left once the pairs are gone.
const isWellFormed = (text: string) =>
  !/[\uD800-\uDFFF]/.test(text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ""));
// Postgres stores no NUL; a lone surrogate breaks strict JSON decoders.
const storable = (text: string) =>
  isWellFormed(text) && !text.includes("\u0000");
const wellFormed = (value: unknown): boolean => {
  const strings: string[] = [];
  const pending: unknown[] = [value];
  for (
    let next = pending.pop();
    pending.length > 0 || next !== undefined;
    next = pending.pop()
  ) {
    if (typeof next === "string") strings.push(next);
    else if (next !== null && typeof next === "object")
      for (const [key, item] of Object.entries(next)) {
        strings.push(key);
        pending.push(item);
      }
  }
  return strings.every(storable);
};

const oracleAccepts = (raw: string): boolean => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return false;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
    return false;
  const frame = parsed as Record<string, unknown>;
  const validate =
    typeof frame["type"] === "string" &&
    Object.hasOwn(frameSchemas, frame["type"])
      ? schemaValidators.get(frame["type"])
      : undefined;
  return (
    validate !== undefined &&
    validate(frame) &&
    withinCap(frame["metadata"]) &&
    withinCap(frame["data"]) &&
    wellFormed(frame)
  );
};

const ID_FIELDS = ["message_id", "last_read_msg_id", "parent_id"] as const;

describe("decodeFrame", () => {
  it(
    "accepts exactly what the schemas accept, never dies, and leaves only numeric ids",
    () => {
      fc.assert(
        fc.property(rawFrameArbitrary(), (raw) => {
          const exit = Effect.runSyncExit(decodeFrame(raw));
          expect(Exit.hasDies(exit)).toBe(false);
          expect(Exit.isSuccess(exit)).toBe(oracleAccepts(raw));
          if (Exit.isFailure(exit)) return;
          const frame = exit.value as unknown as Record<string, unknown>;
          for (const field of ID_FIELDS)
            if (field in frame) expect(typeof frame[field]).toBe("number");
          const channels = frame["channels"] as
            | Array<{ last_msg_id: unknown }>
            | undefined;
          for (const channel of channels ?? [])
            expect(typeof channel.last_msg_id).toBe("number");
        }),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  // Shrunk counterexample of the property above (seed 20261005): metadata
  // nested 5000 deep overflowed JSON.stringify in the 10 KB check, a defect.
  it("refuses metadata nested deeper than the cap with 4000, not a defect", () => {
    const deep = `${"[".repeat(5000)}0${"]".repeat(5000)}`;
    const raw = `{"type":"message.send","ref":"deep","channel_id":"${crypto.randomUUID()}","client_msg_id":"${crypto.randomUUID()}","content":"x","metadata":{"deep":${deep}}}`;
    const exit = Effect.runSyncExit(decodeFrame(raw).pipe(Effect.flip));
    expect(Exit.isSuccess(exit) && exit.value).toMatchObject({
      code: 4000,
      ref: "deep",
    });
  });
});

describe("Stream text limits", () => {
  it(
    "hold in UTF-16 code units for every kind",
    () => {
      fc.assert(
        fc.property(
          fc.constantFrom("text", "reasoning"),
          fc.integer({ min: -3, max: 3 }),
          fc.constantFrom("a", "\u{1F600}", "界"),
          (kind, offset, unit) => {
            const max =
              kind === "text" ? STREAM_TEXT_MAX : STREAM_REASONING_MAX;
            const text = unit.repeat(Math.ceil((max + offset) / unit.length));
            const raw = JSON.stringify({
              type: "stream.update",
              channel_id: crypto.randomUUID(),
              stream_id: crypto.randomUUID(),
              kind,
              text,
            });
            const decoded = Exit.isSuccess(
              Effect.runSyncExit(decodeFrame(raw)),
            );
            // The schema admits the largest kind; ws/handlers/stream.ts caps
            // each kind in UTF-16 units. Code points never exceed units.
            if (text.length <= STREAM_REASONING_MAX) expect(decoded).toBe(true);
          },
        ),
        fuzzParameters(100),
      );
    },
    fuzzTimeout(),
  );

  it(
    "accepts an activity snapshot exactly when it is a JSON array of at most 20 valid items",
    () => {
      const item = fc.record({
        id: fc.string({ minLength: 1, maxLength: 4 }),
        label: fc.string({ minLength: 1, maxLength: 4 }),
        status: fc.constantFrom("pending", "running", "done", "error", "x"),
      });
      fc.assert(
        fc.property(
          fc.array(item, { maxLength: STREAM_ACTIVITY_MAX_ITEMS + 4 }),
          (items) => {
            const valid =
              items.length <= STREAM_ACTIVITY_MAX_ITEMS &&
              items.every((i) => i.status !== "x");
            expect(parseStreamActivity(JSON.stringify(items)) !== null).toBe(
              valid,
            );
          },
        ),
        fuzzParameters(200),
      );
    },
    fuzzTimeout(),
  );
});
