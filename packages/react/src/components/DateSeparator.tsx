import { isSameLocalDay } from "@kithwire/chat-core";
import { useLocalization } from "../localization/provider";

const DAY_MS = 24 * 60 * 60 * 1000;

export function DateSeparator({ date }: { date: string }) {
  const strings = useLocalization();
  const now = new Date();
  const todayIso = now.toISOString();
  const yesterdayIso = new Date(now.getTime() - DAY_MS).toISOString();
  const label = isSameLocalDay(date, todayIso)
    ? strings.DATE_TODAY
    : isSameLocalDay(date, yesterdayIso)
      ? strings.DATE_YESTERDAY
      : new Date(date).toLocaleDateString();

  return (
    <div data-testid="date-separator" className={"kithwire-date-separator-1"}>
      {label}
    </div>
  );
}
