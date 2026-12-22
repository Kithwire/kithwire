import { isVisibleTo } from "../cards/visibility";
import type { Message } from "../types/message";
import { canGroupPair, localDayKey } from "../utils/message-grouping";

/** One row of a rendered conversation: a day separator or a message. */
export type TimelineItem =
  | { kind: "separator"; key: string; date: string }
  | {
      kind: "message";
      key: string;
      message: Message;
      isOwn: boolean;
      senderIsAgent: boolean;
      groupWithPrev: boolean;
      groupWithNext: boolean;
    };

export interface TimelineOptions {
  currentUserId: string | undefined;
  /** Senders that are Agent participants (`Participant.isAgent`). */
  agentIds?: ReadonlySet<string>;
  grouping?: boolean;
  /** IANA zone whose calendar days separate and split groups; the runtime's by default. */
  timeZone?: string;
}

/**
 * A key that survives the pending → confirmed transition of a message. The
 * sender is part of it because another participant's message may carry the
 * same clientMsgId as a live Stream placeholder.
 */
export function messageKey(message: Message): string {
  return `${message.senderId}:${message.clientMsgId || `id-${message.id}`}`;
}

export function buildTimeline(
  messages: readonly Message[],
  { currentUserId, agentIds, grouping = true, timeZone }: TimelineOptions,
): TimelineItem[] {
  const visible = messages.filter((m) => isVisibleTo(m, currentUserId));
  const count = visible.length;
  if (count === 0) return [];

  const times = new Array<number>(count);
  const days = new Array<string | undefined>(count);
  for (let i = 0; i < count; i++) {
    const createdAt = visible[i]!.createdAt;
    const parsed = Date.parse(createdAt);
    times[i] = parsed;
    days[i] = Number.isNaN(parsed)
      ? undefined
      : localDayKey(createdAt, timeZone);
  }

  const items: TimelineItem[] = [];
  let lastDay: string | undefined;
  let groupWithPrev = false;

  for (let i = 0; i < count; i++) {
    const message = visible[i]!;
    const day = days[i];
    const key = messageKey(message);
    if (day !== undefined) {
      if (lastDay === undefined || lastDay !== day) {
        items.push({
          kind: "separator",
          key: `day-${key}`,
          date: message.createdAt,
        });
      }
      lastDay = day;
    }

    const next = visible[i + 1];
    const groupWithNext =
      grouping && next !== undefined
        ? canGroupPair(
            message,
            next,
            times[i]!,
            times[i + 1]!,
            day,
            days[i + 1],
          )
        : false;

    items.push({
      kind: "message",
      key,
      message,
      isOwn: message.senderId === currentUserId,
      senderIsAgent: agentIds?.has(message.senderId) ?? false,
      groupWithPrev,
      groupWithNext,
    });
    groupWithPrev = groupWithNext;
  }
  return items;
}
