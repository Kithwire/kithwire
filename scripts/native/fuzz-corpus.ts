import fc from "fast-check";
import {
  decodeServerFrame,
  FrameDecodeError,
} from "../../packages/core/src/protocol/decode-server-frame";
import {
  type FieldRule,
  isShape,
  SERVER_FRAME_SHAPES,
  SERVER_FRAME_TYPES,
  type Shape,
} from "../../packages/core/src/protocol/server-frame-shapes";

// A fixed-seed corpus of server frames for the native decoders (L6 in
// fuzz corpus specification). Each entry is the raw
// WebSocket text and the TypeScript decoder's verdict; generation fails when
// the decoder disagrees with the verdict a mutation is meant to have.

export const CORPUS_SEED = 20261006;

export interface CorpusEntry {
  name: string;
  raw: string;
  expect: "accept" | "reject";
  reason?: string;
  frameType?: string;
}

type Frame = Record<string, unknown>;

function minimalValue(rule: FieldRule): unknown {
  if (typeof rule === "string")
    return { string: "x", boolean: true, integer: 1, id: 1, object: {} }[rule];
  if (isShape(rule)) return minimalShape(rule);
  if ("oneOf" in rule) return rule.oneOf[0];
  return [];
}

function minimalShape(shape: Shape): Frame {
  return Object.fromEntries(
    Object.entries(shape.required).map(([name, rule]) => [
      name,
      minimalValue(rule),
    ]),
  );
}

function wrongValue(rule: FieldRule): unknown {
  if (typeof rule === "string")
    return { string: 1, boolean: "x", integer: "1", id: "007", object: [] }[
      rule
    ];
  if (isShape(rule) || "arrayOf" in rule) return "x";
  return typeof rule.oneOf[0] === "number" ? 1 : "unknown-value";
}

function arbitraryOf(rule: FieldRule): fc.Arbitrary<unknown> {
  if (typeof rule === "string")
    return {
      string: fc.string({ maxLength: 12 }),
      boolean: fc.boolean(),
      integer: fc.integer({ min: -1000, max: 1_000_000 }),
      id: fc.oneof(
        fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
        fc.integer({ min: 1, max: 999_999_999_999_999 }).map(String),
      ),
      object: fc.dictionary(
        fc.string({ maxLength: 6 }),
        fc.jsonValue({ maxDepth: 2 }),
        { maxKeys: 3 },
      ),
    }[rule];
  if (isShape(rule)) return shapeArbitrary(rule);
  if ("oneOf" in rule) return fc.constantFrom(...rule.oneOf);
  return fc.array(arbitraryOf(rule.arrayOf), { maxLength: 2 });
}

function shapeArbitrary(shape: Shape): fc.Arbitrary<Frame> {
  const required = Object.entries(shape.required).map(
    ([name, rule]) => [name, arbitraryOf(rule)] as const,
  );
  const optional = Object.entries(shape.optional ?? {}).map(
    ([name, rule]) =>
      [name, fc.oneof(arbitraryOf(rule), fc.constant(null))] as const,
  );
  return fc.record(Object.fromEntries([...required, ...optional]), {
    requiredKeys: required.map(([name]) => name),
  });
}

function nested(depth: number): unknown {
  let value: unknown = { leaf: true };
  for (let level = 0; level < depth; level++) value = { next: value };
  return value;
}

/** The smallest frame of `type` the decoder accepts: its required fields only. */
export function minimalServerFrame(
  type: (typeof SERVER_FRAME_TYPES)[number],
): Frame {
  return { type, ...minimalShape(SERVER_FRAME_SHAPES[type]) };
}

/** Variants of one frame type's minimal frame, each with its intended verdict. */
function mutations(type: (typeof SERVER_FRAME_TYPES)[number]) {
  const shape = SERVER_FRAME_SHAPES[type];
  const minimal = minimalServerFrame(type);
  const variants: Array<[string, Frame | string, "accept" | "reject"]> = [
    ["minimal", minimal, "accept"],
    [
      "extra-field",
      { ...minimal, added_by_newer_gateway: [1, "two"] },
      "accept",
    ],
  ];
  const strings = Object.entries(shape.required).filter(
    ([, rule]) => rule === "string",
  );
  const [firstString] = strings[0] ?? [];
  for (const [name, rule] of Object.entries(shape.required)) {
    const { [name]: _, ...dropped } = minimal;
    variants.push([`missing-${name}`, dropped, "reject"]);
    variants.push([`null-${name}`, { ...minimal, [name]: null }, "reject"]);
    variants.push([
      `wrong-type-${name}`,
      { ...minimal, [name]: wrongValue(rule) },
      "reject",
    ]);
    if (rule === "object")
      variants.push([
        `deep-${name}`,
        { ...minimal, [name]: nested(1000) },
        "accept",
      ]);
  }
  for (const [name, rule] of Object.entries(shape.optional ?? {})) {
    variants.push([
      `null-optional-${name}`,
      { ...minimal, [name]: null },
      "accept",
    ]);
    variants.push([
      `wrong-type-optional-${name}`,
      { ...minimal, [name]: wrongValue(rule) },
      "reject",
    ]);
  }
  if (firstString) {
    variants.push([
      `paired-surrogates-${firstString}`,
      { ...minimal, [firstString]: "😀" },
      "accept",
    ]);
    variants.push([
      `lone-surrogate-${firstString}`,
      JSON.stringify(minimal).replace('"x"', '"\\ud800"'),
      "reject",
    ]);
  }
  return variants;
}

const TOP_LEVEL: Array<[string, string, "reject"]> = [
  ["array", "[]", "reject"],
  ["null", "null", "reject"],
  ["number", "42", "reject"],
  ["string", '"connection.closing"', "reject"],
  ["boolean", "true", "reject"],
  ["truncated", '{"type":"connection.closing","reason":"x"', "reject"],
  ["empty", "", "reject"],
  ["unknown-type", '{"type":"reaction.added","emoji":"+1"}', "reject"],
  ["numeric-type", '{"type":7}', "reject"],
  ["missing-type", '{"reason":"x"}', "reject"],
  ["prototype-type", '{"type":"__proto__"}', "reject"],
  ["constructor-type", '{"type":"constructor"}', "reject"],
];

function entry(
  name: string,
  frame: Frame | string,
  intended: "accept" | "reject",
): CorpusEntry {
  const raw = typeof frame === "string" ? frame : JSON.stringify(frame);
  const decoded = decodeServerFrame(raw);
  const accepted = !(decoded instanceof FrameDecodeError);
  if (accepted !== (intended === "accept"))
    throw new Error(
      `Corpus entry ${name}: meant to ${intended}, the decoder ${accepted ? "accepts" : "rejects"} it`,
    );
  return decoded instanceof FrameDecodeError
    ? {
        name,
        raw,
        expect: "reject",
        reason: decoded.reason,
        ...(decoded.frameType ? { frameType: decoded.frameType } : {}),
      }
    : { name, raw, expect: "accept", frameType: decoded.type };
}

export function buildFuzzCorpus(): {
  version: 1;
  seed: number;
  entries: CorpusEntry[];
} {
  const entries: CorpusEntry[] = [];
  for (const type of SERVER_FRAME_TYPES) {
    for (const [variant, frame, intended] of mutations(type))
      entries.push(entry(`${type}/${variant}`, frame, intended));
    const samples = fc.sample(shapeArbitrary(SERVER_FRAME_SHAPES[type]), {
      seed: CORPUS_SEED,
      numRuns: 5,
    });
    samples.forEach((fields, index) =>
      entries.push(
        entry(`${type}/generated-${index}`, { ...fields, type }, "accept"),
      ),
    );
  }
  // One oversized string: the decoder sets no length limit (the gateway's
  // caps apply to what it accepts, not what clients read).
  entries.push(
    entry(
      "message.new/oversized-content",
      {
        type: "message.new",
        ...minimalShape(SERVER_FRAME_SHAPES["message.new"]),
        msg_type: "text",
        content: "y".repeat(70_000),
      },
      "accept",
    ),
  );
  for (const [name, raw, intended] of TOP_LEVEL)
    entries.push(entry(`top-level/${name}`, raw, intended));
  return { version: 1, seed: CORPUS_SEED, entries };
}
