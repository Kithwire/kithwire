import React, { type ReactNode, useMemo } from "react";
import { buildTimeline, type Channel, type Message } from "@kithwire/chat-core";
import { DateSeparator } from "../DateSeparator";
import { InfiniteList } from "../InfiniteList/index";
import { MessageRow, type MessageRowProps } from "./MessageRow";
import { MessageErrorBoundary } from "./MessageErrorBoundary";
import { useViewableRows } from "./use-viewable-rows";

export interface MessageTimelineProps {
  channel: Channel;
  messages: Message[];
  currentUserId: string;
  enableMessageGrouping: boolean;
  onLoadMore: () => void;
  /** Own messages up to this id show as read (`readByOthersUpTo`). */
  readUpTo?: number;
  /** Sends the failed own message with this `clientMsgId` again. */
  onResend?: (clientMsgId: string) => void;
  renderMessage?: (props: {
    message: Message;
    isOwn: boolean;
    senderIsAgent: boolean;
  }) => ReactNode;
  renderMessageContent?: MessageRowProps["renderMessageContent"];
  renderCustomSeparator?: (props: { date: string }) => ReactNode;
  /**
   * The messages whose rows are on screen, after every change: what read
   * receipts are given for (`useReadOnView`).
   */
  onViewableMessagesChange?: (messages: readonly Message[]) => void;
}

function agentIdsOf(channel: Channel): ReadonlySet<string> {
  return new Set(
    channel.participants
      .filter((participant) => participant.isAgent)
      .map((participant) => participant.userId),
  );
}

function CustomMessageRow({
  renderMessage,
  item,
}: {
  renderMessage: NonNullable<MessageTimelineProps["renderMessage"]>;
  item: { message: Message; isOwn: boolean; senderIsAgent: boolean };
}) {
  return <>{renderMessage(item)}</>;
}

/** Day separators and message rows; one failing row falls back on its own. */
export function MessageTimeline({
  channel,
  messages,
  currentUserId,
  enableMessageGrouping,
  onLoadMore,
  readUpTo = 0,
  onResend,
  renderMessage,
  renderMessageContent,
  renderCustomSeparator,
  onViewableMessagesChange,
}: MessageTimelineProps) {
  const agentIds = useMemo(() => agentIdsOf(channel), [channel]);
  const rowRef = useViewableRows(messages, onViewableMessagesChange);
  const items = useMemo(
    () =>
      buildTimeline(messages, {
        currentUserId,
        agentIds,
        grouping: enableMessageGrouping,
      }),
    [messages, currentUserId, agentIds, enableMessageGrouping],
  );
  const messagesById = useMemo(() => {
    const map = new Map<number, Message>();
    for (const item of items) {
      if (item.kind === "message" && item.message.id > 0) {
        map.set(item.message.id, item.message);
      }
    }
    return map;
  }, [items]);
  const visibleMessageKeys = useMemo(
    () =>
      items.filter((item) => item.kind === "message").map((item) => item.key),
    [items],
  );
  const firstKey = items[0]?.key;
  const latestKey = visibleMessageKeys.at(-1);
  return (
    <InfiniteList
      onLoadPrevious={onLoadMore}
      messageCount={items.length}
      messageKeys={visibleMessageKeys}
      firstKey={firstKey}
      latestKey={latestKey}
    >
      {items.map((item) =>
        item.kind === "separator" ? (
          <React.Fragment key={item.key}>
            {renderCustomSeparator ? (
              renderCustomSeparator({ date: item.date })
            ) : (
              <DateSeparator date={item.date} />
            )}
          </React.Fragment>
        ) : (
          <div
            key={item.key}
            ref={rowRef(item.key, item.message)}
            className="kithwire-timeline-row"
            data-message-id={item.message.id}
          >
            <MessageErrorBoundary message={item.message}>
              {renderMessage ? (
                <CustomMessageRow renderMessage={renderMessage} item={item} />
              ) : (
                <MessageRow
                  message={item.message}
                  isOwn={item.isOwn}
                  senderIsAgent={item.senderIsAgent}
                  groupWithPrev={item.groupWithPrev}
                  groupWithNext={item.groupWithNext}
                  parentMessage={
                    item.message.parentId !== undefined
                      ? messagesById.get(item.message.parentId)
                      : undefined
                  }
                  isRead={
                    item.isOwn &&
                    item.message.id > 0 &&
                    item.message.id <= readUpTo
                  }
                  onResend={onResend}
                  renderMessageContent={renderMessageContent}
                />
              )}
            </MessageErrorBoundary>
          </div>
        ),
      )}
    </InfiniteList>
  );
}
