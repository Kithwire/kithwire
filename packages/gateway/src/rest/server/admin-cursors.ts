import { Effect } from "effect";
import {
  decodeCursor,
  decodeKeyCursor,
  decodePhaseCursor,
  encodeCursor,
  encodeKeyCursor,
  encodePhaseCursor,
  type KeysetPosition,
} from "../api/admin-pages";
import { BadRequest } from "../api/rest-errors";

const invalidCursor = () => new BadRequest({ error: "Invalid cursor" });

// A list's decoded cursor, undefined for the first page, or a 400 for a cursor
// this gateway did not write for that list.
const read =
  <Position>(decode: (cursor: string) => Position | undefined) =>
  (cursor: string | undefined) => {
    if (cursor === undefined) return Effect.succeed(undefined);
    const position = decode(cursor);
    return position === undefined
      ? Effect.fail(invalidCursor())
      : Effect.succeed(position);
  };

export const readTimeCursor = (
  cursor: string | undefined,
  isId: (id: string) => boolean,
) => read((text) => decodeCursor(text, isId))(cursor);

export const readKeyCursor = (
  cursor: string | undefined,
  isKey: (key: string) => boolean,
) => read((text) => decodeKeyCursor(text, isKey))(cursor);

export const readPhaseCursor = <Phase extends string>(
  cursor: string | undefined,
  phases: ReadonlyArray<Phase>,
  isId: (id: string) => boolean,
) => read((text) => decodePhaseCursor(text, phases, isId))(cursor);

export const nextTimeCursor = (next: KeysetPosition | undefined) =>
  next === undefined ? null : encodeCursor(next);

export const nextKeyCursor = (next: string | undefined) =>
  next === undefined ? null : encodeKeyCursor(next);

export const nextPhaseCursor = (
  next: (KeysetPosition & { readonly phase: string }) | undefined,
) => (next === undefined ? null : encodePhaseCursor(next.phase, next));
