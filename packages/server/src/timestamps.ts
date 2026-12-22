import type { TimestampInput } from "./types";

// A date and a time with a zone. `Date.parse` alone would also take a date
// without a time (read as UTC) and a time without a zone (read as local time
// of whichever machine runs this), and engines differ on anything looser.
const ISO_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

// The latest and earliest instants a Date can hold.
const DATE_RANGE_MS = 8.64e15;

const instantOf = (value: unknown): number => {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (typeof value === "string" && ISO_DATE_TIME.test(value))
    return Date.parse(value);
  return Number.NaN;
};

/**
 * The instant a caller gave, as whole milliseconds since the epoch. The one
 * place a timestamp enters this SDK: whatever names no instant is a TypeError
 * here, before any request is made.
 */
export function epochMillisOf(value: TimestampInput, name: string): number {
  const ms = instantOf(value);
  if (!Number.isFinite(ms) || Math.abs(ms) > DATE_RANGE_MS)
    throw new TypeError(
      `Kithwire Admin API: ${name} must be a Date, an ISO 8601 date-time with a time zone, or milliseconds since the epoch`,
    );
  return Math.trunc(ms);
}

/** The ISO 8601 string of an instant; every timestamp this SDK returns is one. */
export const isoOf = (epochMillis: number): string =>
  new Date(epochMillis).toISOString();
