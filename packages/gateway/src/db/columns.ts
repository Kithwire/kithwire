import { Schema } from "effect";

// BIGINT columns decode to numbers: see the int8 codec in pg-codecs.ts.
export const BigintColumn = Schema.Int;
export const TimestamptzColumn = Schema.Date;
export const JsonbObjectColumn = Schema.Record(Schema.String, Schema.Unknown);
