import { strings } from "../strings";

const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

/** A timestamp for tables; "Never" when absent, the raw text when unparseable. */
export function formatDateTime(value: string | null | undefined): string {
  if (value === null || value === undefined) return strings.common.never;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : dateTime.format(date);
}

/** Whether an optional timestamp lies in the past. */
export function isPast(value: string | null | undefined, now = Date.now()) {
  if (!value) return false;
  const time = new Date(value).getTime();
  return !Number.isNaN(time) && time <= now;
}

/** A message from anything thrown. */
export function errorMessage(error: unknown): string {
  return error instanceof Error && error.message !== ""
    ? error.message
    : strings.common.errorTitle;
}
