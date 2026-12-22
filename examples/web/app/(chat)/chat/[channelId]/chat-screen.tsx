"use client";

import { useMemo, useRef } from "react";
import {
  InfiniteList,
  isVisibleTo,
  readByOthersUpTo,
  useChannel,
  useConnectionState,
  useMessages,
  useKithwireChatContext,
  useReadReceipts,
  useTypingIndicator,
  useUserNames,
} from "@kithwire/chat-react";
import {
  calcMessageGrouping,
  messageKey,
  type Message,
} from "@kithwire/chat-core";
import { composedMessage, typingLabel } from "@kithwire/example-shared";
import { ChatHeader } from "./chat-header";
import { Composer } from "./composer";
import { MessageRow, type MessageRowProps } from "./message-row";
import { useReadMarking } from "./use-read-marking";

/**
 * Full chat screen composing the SDK hooks directly, so product teams can
 * copy what each feature needs. `<KithwireChannel>` wires all of this for you:
 * `/connected/[channelId]` is the same conversation in one component.
 *
 *   - useMessages         — history + live messages + sendMessage
 *   - useTypingIndicator  — incoming in TypingLine, outgoing in Composer
 *   - useReadReceipts     — mark read + watch receipts from other users
 *   - useConnectionState  — reconnect banner
 *   - useUpload           — presigned upload + file message (Composer)
 *   - useChannel          — participants, to badge Agent senders
 *   - useUserNames        — display names, from the provider's
 *                           `resolveUserName` and the names messages carry
 *
 * Bubbles render through the SDK's MessageContent, so Agent Streams show up
 * without extra wiring. Run `pnpm example:stream-demo` to drive one.
 */
export function ChatScreen({ channelId }: { channelId: string }) {
  const { currentUserId } = useKithwireChatContext();
  const { messages, loading, error, sendMessage, resend, reload, loadMore } =
    useMessages(channelId);
  const { receipts, markAsRead } = useReadReceipts(channelId);
  const connectionState = useConnectionState();
  const { channel } = useChannel(channelId);
  const listRef = useRef<HTMLDivElement | null>(null);
  const { observe, unobserve } = useReadMarking(listRef, markAsRead);

  // The provider's list still holds the previous channel's messages until
  // this channel's history arrives; never show or mark those here.
  const visibleMessages = useMemo(
    () =>
      messages.filter(
        (m) => m.channelId === channelId && isVisibleTo(m, currentUserId),
      ),
    [messages, channelId, currentUserId],
  );
  // Participant.isAgent mirrors metadata.agent: a rendering hint, never authorization.
  const agentIds = useMemo(
    () =>
      new Set(
        (channel?.participants ?? [])
          .filter((p) => p.isAgent)
          .map((p) => p.userId),
      ),
    [channel],
  );

  return (
    <div className="chat">
      <ChatHeader
        channelId={channelId}
        channel={channel}
        connectionState={connectionState}
      />
      {(connectionState === "reconnecting" ||
        connectionState === "disconnected") && (
        <div className="reconnect-banner connection-lost" role="status">
          Connection lost — attempting to reconnect…
        </div>
      )}
      <MessageList
        listRef={listRef}
        messages={visibleMessages}
        loading={loading}
        error={error}
        onRetry={reload}
        onLoadPrevious={loadMore}
        onResend={resend}
        currentUserId={currentUserId}
        readUpTo={readByOthersUpTo(receipts, currentUserId)}
        agentIds={agentIds}
        observe={observe}
        unobserve={unobserve}
      />
      <TypingLine channelId={channelId} currentUserId={currentUserId} />
      <Composer
        channelId={channelId}
        connected={connectionState === "connected"}
        onSend={(text) => sendMessage(composedMessage(text, currentUserId))}
      />
    </div>
  );
}

function TypingLine({
  channelId,
  currentUserId,
}: {
  channelId: string;
  currentUserId: string;
}) {
  const { typingUserIds } = useTypingIndicator(channelId);
  const nameOf = useUserNames();
  return (
    <div className="typing" role="status" data-testid="typing-line">
      {typingLabel(
        typingUserIds,
        currentUserId,
        // A user id is not a name: never show it in its place.
        (id) => nameOf(id) ?? "Someone",
      )}
    </div>
  );
}

function MessageList({
  listRef,
  messages,
  loading,
  error,
  onRetry,
  onLoadPrevious,
  onResend,
  currentUserId,
  readUpTo,
  agentIds,
  observe,
  unobserve,
}: {
  listRef: React.RefObject<HTMLDivElement | null>;
  messages: Message[];
  loading: boolean;
  error: Error | null;
  onRetry: () => void;
  onLoadPrevious: () => void;
  onResend: (clientMsgId: string) => void;
  currentUserId: string;
  readUpTo: number;
  agentIds: ReadonlySet<string>;
} & Pick<MessageRowProps, "observe" | "unobserve">) {
  const keys = useMemo(() => messages.map(messageKey), [messages]);
  return (
    <div className="message-viewport" ref={listRef}>
      <InfiniteList
        className="messages"
        messageCount={messages.length}
        messageKeys={keys}
        firstKey={keys[0]}
        onLoadPrevious={onLoadPrevious}
      >
        <div className="message-rows">
          {messages.length === 0 ? (
            error ? (
              <div className="empty-state" role="alert">
                <p>Messages could not be loaded.</p>
                <button type="button" className="picker-user" onClick={onRetry}>
                  Retry
                </button>
              </div>
            ) : (
              <div
                className="empty-state"
                role={loading ? "status" : undefined}
              >
                {loading ? "Loading messages…" : "No messages yet — say hi!"}
              </div>
            )
          ) : (
            messages.map((msg, i) => {
              const isOwn = msg.senderId === currentUserId;
              const group = calcMessageGrouping(
                true,
                msg,
                messages[i - 1],
                messages[i + 1],
              );
              return (
                <MessageRow
                  key={keys[i]}
                  message={msg}
                  isOwn={isOwn}
                  isRead={isOwn && msg.id > 0 && msg.id <= readUpTo}
                  isAgent={agentIds.has(msg.senderId)}
                  showSender={!group.groupWithPrev}
                  groupEnd={!group.groupWithNext}
                  onResend={
                    isOwn && msg.sendingStatus === "failed"
                      ? () => onResend(msg.clientMsgId)
                      : undefined
                  }
                  observe={observe}
                  unobserve={unobserve}
                />
              );
            })
          )}
        </div>
      </InfiniteList>
    </div>
  );
}
