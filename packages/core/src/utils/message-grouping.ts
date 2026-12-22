import type { Message } from "../types/message";

export interface MessageGrouping {
  groupWithPrev: boolean;
  groupWithNext: boolean;
}

/** Neighbours further apart than this never group. */
export const GROUPING_WINDOW_MS = 5 * 60_000;

const dayFormatters = new Map<string, Intl.DateTimeFormat>();

function getDayFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = dayFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    if (dayFormatters.size >= 64) dayFormatters.clear();
    dayFormatters.set(timeZone, formatter);
  }
  return formatter;
}

export function localDayKey(
  timestamp: string,
  timeZone?: string,
): string | undefined {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return undefined;
  return dayOf(date, timeZone);
}

/**
 * Whether two ISO timestamps fall on the same calendar day in `timeZone`
 * (an IANA name), or in the runtime's local time zone when it is omitted.
 * Invalid timestamps are never the same day.
 *
 * This is the day rule `calcMessageGrouping` uses; clients rendering date
 * separators must use it too, so a group never spans a separator.
 */
export function isSameLocalDay(
  a: string,
  b: string,
  timeZone?: string,
): boolean {
  const first = localDayKey(a, timeZone);
  if (first === undefined) return false;
  const second = localDayKey(b, timeZone);
  return second !== undefined && first === second;
}

function dayOf(date: Date, timeZone: string | undefined): string {
  if (timeZone === undefined) return date.toDateString();
  return getDayFormatter(timeZone).format(date);
}

/**
 * Visual grouping of adjacent messages. Two neighbours group when they share a
 * sender, are both ordinary sent messages (not system, deleted, pending,
 * failed or replies), fall on the same calendar day (in `timeZone`, else the
 * runtime's), and the later one is less than GROUPING_WINDOW_MS after the
 * earlier one.
 *
 * Date separators in every client must use the same local-calendar-day rule
 * (`isSameLocalDay`); otherwise a group could straddle a separator.
 */
export function calcMessageGrouping(
  enabled: boolean,
  curr: Message,
  prev: Message | undefined,
  next: Message | undefined,
  timeZone?: string,
): MessageGrouping {
  if (!enabled) {
    return { groupWithPrev: false, groupWithNext: false };
  }

  return {
    groupWithPrev: shouldGroup(prev, curr, timeZone),
    groupWithNext: shouldGroup(curr, next, timeZone),
  };
}

export function canGroupPair(
  earlier: Message,
  later: Message,
  earlierMs: number,
  laterMs: number,
  earlierDay: string | undefined,
  laterDay: string | undefined,
): boolean {
  if (earlier.senderId !== later.senderId) return false;
  if (earlier.type === "system" || later.type === "system") return false;
  if (earlier.parentId || later.parentId) return false;
  if (earlier.isDeleted || later.isDeleted) return false;
  if (earlier.sendingStatus !== "sent" || later.sendingStatus !== "sent")
    return false;
  if (earlierDay === undefined || earlierDay !== laterDay) return false;
  const elapsed = laterMs - earlierMs;
  return elapsed >= 0 && elapsed < GROUPING_WINDOW_MS;
}

function shouldGroup(
  earlier: Message | undefined,
  later: Message | undefined,
  timeZone: string | undefined,
): boolean {
  if (!earlier || !later) return false;
  if (earlier.senderId !== later.senderId) return false;
  if (earlier.type === "system" || later.type === "system") return false;
  if (earlier.parentId || later.parentId) return false;
  if (earlier.isDeleted || later.isDeleted) return false;
  if (earlier.sendingStatus !== "sent" || later.sendingStatus !== "sent")
    return false;

  const earlierDate = new Date(earlier.createdAt);
  const laterDate = new Date(later.createdAt);
  const earlierTime = earlierDate.getTime();
  const laterTime = laterDate.getTime();
  if (Number.isNaN(earlierTime) || Number.isNaN(laterTime)) return false;
  if (dayOf(earlierDate, timeZone) !== dayOf(laterDate, timeZone)) return false;
  const elapsed = laterTime - earlierTime;
  return elapsed >= 0 && elapsed < GROUPING_WINDOW_MS;
}
