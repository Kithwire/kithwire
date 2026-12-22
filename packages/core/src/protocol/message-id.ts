/**
 * Message ids are Postgres BIGSERIAL values: positive, at most 2^53 - 1 (the
 * gateway's int8 codec refuses larger ones: db/pg-codecs.ts). The gateway
 * sends numbers; JSON from raw driver rows carries decimal strings, which the
 * gateway itself only accepts in this form (validation/schemas.ts).
 */
export const WIRE_ID_PATTERN = "^[1-9][0-9]{0,14}$";

const WIRE_ID_STRING = new RegExp(WIRE_ID_PATTERN);

export function isWireMessageId(value: unknown): value is number | string {
  if (typeof value === "number")
    return Number.isSafeInteger(value) && value >= 1;
  return typeof value === "string" && WIRE_ID_STRING.test(value);
}
