import type { ServerFrame } from "./frames";
import { isWireMessageId } from "./message-id";
import { isWellFormedText } from "./well-formed-text";
import {
  type FieldRule,
  isShape,
  type PrimitiveRule,
  SERVER_FRAME_SHAPES,
  type Shape,
} from "./server-frame-shapes";

export { SERVER_FRAME_TYPES } from "./server-frame-shapes";

export type FrameDecodeFailure = "not_json" | "unknown_type" | "malformed";

/** A server frame the client cannot use; `frameType` is set once the type was read. */
export class FrameDecodeError extends Error {
  constructor(
    readonly reason: FrameDecodeFailure,
    message: string,
    readonly frameType?: string,
  ) {
    super(message);
    this.name = "FrameDecodeError";
  }
}

function isServerFrameType(type: unknown): type is ServerFrame["type"] {
  return (
    typeof type === "string" &&
    Object.prototype.hasOwnProperty.call(SERVER_FRAME_SHAPES, type)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const PRIMITIVES: Record<PrimitiveRule, (value: unknown) => boolean> = {
  string: (value) => typeof value === "string",
  boolean: (value) => typeof value === "boolean",
  integer: (value) => Number.isInteger(value),
  id: isWireMessageId,
  object: isRecord,
};

/** "" when `value` itself breaks `rule`, a nested path below it, or undefined. */
function matches(value: unknown, rule: FieldRule): string | undefined {
  if (typeof rule === "string") return PRIMITIVES[rule](value) ? undefined : "";
  if ("oneOf" in rule)
    return rule.oneOf.includes(value as string | number) ? undefined : "";
  if (isShape(rule))
    return isRecord(value) ? dotted(mismatch(value, rule)) : "";
  if (!Array.isArray(value)) return "";
  for (const [index, item] of value.entries()) {
    const failure = matches(item, rule.arrayOf);
    if (failure !== undefined) return `[${index}]${failure}`;
  }
  return undefined;
}

const dotted = (path: string | undefined) =>
  path === undefined ? undefined : `.${path}`;

/** The path of the first field that breaks `shape`, or undefined. */
function mismatch(
  value: Record<string, unknown>,
  shape: Shape,
): string | undefined {
  for (const [name, rule] of Object.entries(shape.required)) {
    const failure = matches(value[name], rule);
    if (failure !== undefined) return name + failure;
  }
  for (const [name, rule] of Object.entries(shape.optional ?? {})) {
    if (value[name] === undefined || value[name] === null) continue;
    const failure = matches(value[name], rule);
    if (failure !== undefined) return name + failure;
  }
  return undefined;
}

/**
 * Reads one WebSocket message. Unknown frame types are reported rather than
 * thrown, so an older client keeps working beside a newer gateway.
 */
export function decodeServerFrame(
  raw: unknown,
): ServerFrame | FrameDecodeError {
  let value: unknown;
  try {
    value = typeof raw === "string" ? JSON.parse(raw) : undefined;
  } catch {
    value = undefined;
  }
  if (!isRecord(value))
    return new FrameDecodeError("not_json", "Frame is not a JSON object");
  const type = value["type"];
  if (!isServerFrameType(type))
    return new FrameDecodeError(
      "unknown_type",
      `Unknown frame type ${JSON.stringify(type)}`,
      typeof type === "string" ? type : undefined,
    );
  const failure = mismatch(value, SERVER_FRAME_SHAPES[type]);
  if (failure !== undefined)
    return new FrameDecodeError(
      "malformed",
      `Malformed ${type} frame: ${failure}`,
      type,
    );
  if (!isWellFormedText(value))
    return new FrameDecodeError(
      "malformed",
      `Malformed ${type} frame: a string is not well-formed UTF-16`,
      type,
    );
  // Checked field by field against SERVER_FRAME_SHAPES just above.
  return value as unknown as ServerFrame;
}
