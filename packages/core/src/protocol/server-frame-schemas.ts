import { WIRE_ID_PATTERN } from "./message-id";
import {
  type FieldRule,
  isShape,
  type PrimitiveRule,
  SERVER_FRAME_SHAPES,
  SERVER_FRAME_TYPES,
  type Shape,
} from "./server-frame-shapes";

export type JsonSchema = Record<string, unknown>;

const PRIMITIVE_SCHEMAS: Record<PrimitiveRule, JsonSchema> = {
  string: { type: "string" },
  boolean: { type: "boolean" },
  integer: { type: "integer" },
  object: { type: "object" },
  id: {
    anyOf: [
      { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
      { type: "string", pattern: WIRE_ID_PATTERN },
    ],
  },
};

function fieldSchema(rule: FieldRule): JsonSchema {
  if (typeof rule === "string") return PRIMITIVE_SCHEMAS[rule];
  if (isShape(rule)) return shapeSchema(rule);
  if ("oneOf" in rule) return { enum: [...rule.oneOf] };
  return { type: "array", items: fieldSchema(rule.arrayOf) };
}

function shapeSchema(
  shape: Shape,
  extra: Record<string, JsonSchema> = {},
): JsonSchema {
  const required = Object.entries(shape.required).map(
    ([name, rule]) => [name, fieldSchema(rule)] as const,
  );
  const optional = Object.entries(shape.optional ?? {}).map(
    ([name, rule]) =>
      [name, { anyOf: [fieldSchema(rule), { type: "null" }] }] as const,
  );
  return {
    type: "object",
    properties: { ...extra, ...Object.fromEntries([...required, ...optional]) },
    required: [...Object.keys(extra), ...required.map(([name]) => name)],
    additionalProperties: true,
  };
}

/**
 * A JSON Schema (draft-07 subset) per server frame type, generated from the
 * shapes decodeServerFrame checks. It accepts what the decoder accepts,
 * except that the decoder also refuses strings that are not well-formed
 * UTF-16, which JSON Schema cannot express.
 */
export function serverFrameSchemas(): Record<string, JsonSchema> {
  return Object.fromEntries(
    SERVER_FRAME_TYPES.map((type) => [
      type,
      shapeSchema(SERVER_FRAME_SHAPES[type], { type: { const: type } }),
    ]),
  );
}
