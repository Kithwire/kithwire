import { Schema } from "effect";

// Admin API lists (spec 2026-10-12-console): `?cursor=&limit=`, answered as
// `{ items, next_cursor }`. The cursor is opaque to callers.
export const ADMIN_PAGE_DEFAULT = 50;
export const ADMIN_PAGE_MAX = 100;

// Long enough for a position holding a 128-character user id.
const AdminCursor = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{1,1024}$/u),
);

export const AdminPageQuery = Schema.Struct({
  cursor: Schema.optionalKey(AdminCursor),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: ADMIN_PAGE_MAX })),
  ),
});

export const adminPage = <Item extends Schema.Top>(item: Item) =>
  Schema.Struct({
    items: Schema.Array(item),
    // Null on the last page.
    next_cursor: Schema.NullOr(Schema.String),
  });

// A keyset position as a cursor: a microsecond timestamp and an id, the order
// most Admin lists use (newest first).
export interface KeysetPosition {
  readonly createdUs: number;
  readonly id: string;
}

export const encodeCursor = ({ createdUs, id }: KeysetPosition): string =>
  Buffer.from(`${createdUs}.${id}`, "utf8").toString("base64url");

// Undefined for a cursor this gateway did not write.
export const decodeCursor = (
  cursor: string,
  isId: (id: string) => boolean,
): KeysetPosition | undefined => {
  const [at, id, ...rest] = Buffer.from(cursor, "base64url")
    .toString("utf8")
    .split(".");
  const createdUs = Number(at);
  return rest.length === 0 &&
    id !== undefined &&
    isId(id) &&
    /^\d{1,16}$/.test(at ?? "") &&
    Number.isSafeInteger(createdUs)
    ? { createdUs, id }
    : undefined;
};

// A position that is one key, such as a user id: lists ordered by that key.
export const encodeKeyCursor = (key: string): string =>
  Buffer.from(key, "utf8").toString("base64url");

// Undefined for a cursor that does not hold a key `isKey` accepts.
export const decodeKeyCursor = (
  cursor: string,
  isKey: (key: string) => boolean,
): string | undefined => {
  const key = Buffer.from(cursor, "base64url").toString("utf8");
  return key !== "" && isKey(key) ? key : undefined;
};

// A keyset position in one of a list's named phases, such as Channels with
// and without Messages.
export const encodePhaseCursor = (
  phase: string,
  position: KeysetPosition,
): string =>
  Buffer.from(`${phase}:${encodeCursor(position)}`, "utf8").toString(
    "base64url",
  );

export const decodePhaseCursor = <Phase extends string>(
  cursor: string,
  phases: ReadonlyArray<Phase>,
  isId: (id: string) => boolean,
): (KeysetPosition & { readonly phase: Phase }) | undefined => {
  const [phase, inner, ...rest] = Buffer.from(cursor, "base64url")
    .toString("utf8")
    .split(":");
  const known = phases.find((candidate) => candidate === phase);
  const position =
    known === undefined || inner === undefined || rest.length > 0
      ? undefined
      : decodeCursor(inner, isId);
  return position === undefined || known === undefined
    ? undefined
    : { ...position, phase: known };
};
