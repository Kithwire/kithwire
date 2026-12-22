import { readFileSync } from "node:fs";
import Ajv from "ajv";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  decodeServerFrame,
  FrameDecodeError,
} from "../protocol/decode-server-frame";
import { serverFrameSchemas } from "../protocol/server-frame-schemas";
import { fuzzParameters, fuzzTimeout } from "../testing";

interface CorpusEntry {
  name: string;
  raw: string;
  expect: "accept" | "reject";
  reason?: string;
  frameType?: string;
}

const corpus = JSON.parse(
  readFileSync(
    new URL("../../conformance/fuzz-corpus.json", import.meta.url),
    "utf8",
  ),
) as { entries: CorpusEntry[] };

const ajv = new Ajv({ strict: false });
const validators = new Map(
  Object.entries(serverFrameSchemas()).map(([type, schema]) => [
    type,
    ajv.compile(schema),
  ]),
);
/** The generated schemas' verdict on a parsed value. */
function schemaAccepts(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const validate = validators.get(String((value as { type?: unknown }).type));
  return validate?.(value) ?? false;
}
// The corpus writes its lone surrogates as JSON escapes; paired ones are literal.
const SURROGATE_ESCAPE = /\\u[dD][89a-fA-F]/;

describe("the native fuzz corpus", () => {
  it.each(corpus.entries.map((entry) => [entry.name, entry] as const))(
    "%s",
    (_, entry) => {
      const decoded = decodeServerFrame(entry.raw);
      if (entry.expect === "accept") {
        expect(decoded).not.toBeInstanceOf(FrameDecodeError);
        expect((decoded as { type: string }).type).toBe(entry.frameType);
      } else {
        expect(decoded).toBeInstanceOf(FrameDecodeError);
        expect(decoded).toMatchObject({ reason: entry.reason });
      }
    },
  );
});

describe("the generated server frame schemas", () => {
  it("agree with the decoder on every corpus frame JSON Schema can judge", () => {
    for (const entry of corpus.entries) {
      // JSON Schema cannot see lone surrogates; the decoder refuses them.
      if (SURROGATE_ESCAPE.test(entry.raw)) continue;
      let value: unknown;
      try {
        value = JSON.parse(entry.raw);
      } catch {
        value = undefined;
      }
      expect(schemaAccepts(value), entry.name).toBe(entry.expect === "accept");
    }
  });

  it(
    "agree with the decoder on arbitrary JSON",
    () => {
      const frameLike = fc.record(
        {
          type: fc.constantFrom(...validators.keys(), "unknown"),
          id: fc.oneof(fc.integer(), fc.string()),
          channel_id: fc.string(),
          content: fc.oneof(fc.string(), fc.constant(null)),
          code: fc.constantFrom(4000, 4090, 1),
          capabilities: fc.array(fc.constantFrom("message.send", "nope")),
        },
        { requiredKeys: ["type"] },
      );
      fc.assert(
        fc.property(fc.oneof(frameLike, fc.jsonValue()), (value) => {
          const decoded = decodeServerFrame(JSON.stringify(value));
          expect(schemaAccepts(value)).toBe(
            !(decoded instanceof FrameDecodeError),
          );
        }),
        fuzzParameters(500),
      );
    },
    fuzzTimeout(),
  );
});
