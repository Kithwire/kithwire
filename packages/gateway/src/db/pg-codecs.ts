import { PgTypes } from "@effect/sql-pg";
import { Result } from "effect";

const INT8_BYTE_LENGTH = 8;
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

const isSafe = (value: bigint): boolean =>
  value >= MIN_SAFE && value <= MAX_SAFE;

const safeBigInt = (value: number): bigint | undefined =>
  Number.isSafeInteger(value) ? BigInt(value) : undefined;

// BIGSERIAL ids, BIGINT columns and count(*) are int8. The protocol declares
// them as numbers, so both directions refuse anything a JavaScript number
// cannot hold exactly instead of rounding it. PgConnection binds integers
// beyond int32 as bigint, hence the bigint input.
const int8Codec: PgTypes.Codec<number | bigint> = {
  encode: (value) => {
    const wide = typeof value === "bigint" ? value : safeBigInt(value);
    if (wide === undefined || !isSafe(wide)) {
      return Result.fail(
        new PgTypes.CodecError({
          message: `int8 parameter ${String(value)} is outside the JavaScript safe integer range`,
        }),
      );
    }
    const bytes = new Uint8Array(INT8_BYTE_LENGTH);
    new DataView(bytes.buffer).setBigInt64(0, wide);
    return Result.succeed(bytes);
  },
  decode: (bytes) => {
    if (bytes.byteLength !== INT8_BYTE_LENGTH) {
      return Result.fail(
        new PgTypes.CodecError({
          message: `int8 value has ${bytes.byteLength} bytes, expected ${INT8_BYTE_LENGTH}`,
        }),
      );
    }
    const wide = new DataView(
      bytes.buffer,
      bytes.byteOffset,
      INT8_BYTE_LENGTH,
    ).getBigInt64(0);
    return isSafe(wide)
      ? Result.succeed(Number(wide))
      : Result.fail(
          new PgTypes.CodecError({
            message: `int8 value ${wide} is outside the JavaScript safe integer range`,
          }),
        );
  },
};

export function makeGatewayTypes(): PgTypes.Registry {
  const types = PgTypes.makeRegistry();
  types.register(PgTypes.OID.int8, int8Codec);
  return types;
}

// Explicitly int8[]: inference would pick int4[] for small ids and reject an
// array that straddles the int32 boundary.
export function int8Array(values: ReadonlyArray<number>): PgTypes.Parameter {
  return Result.getOrThrow(PgTypes.array(values, PgTypes.OID.int8));
}

// One bind per list, regardless of the number of sessions or memberships.
export function uuidArray(values: ReadonlyArray<string>): PgTypes.Parameter {
  return Result.getOrThrow(PgTypes.array(values, PgTypes.OID.uuid));
}

export function textArray(values: ReadonlyArray<string>): PgTypes.Parameter {
  return Result.getOrThrow(PgTypes.array(values, PgTypes.OID.text));
}
