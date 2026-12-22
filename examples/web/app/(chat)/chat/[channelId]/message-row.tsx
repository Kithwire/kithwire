import { useEffect, useRef } from "react";
import {
  AgentBadge,
  Avatar,
  MessageContent,
  KithwireIcon,
  useUserNames,
} from "@kithwire/chat-react";
import { carriedSenderName, type Message } from "@kithwire/chat-core";

export interface MessageRowProps {
  message: Message;
  isOwn: boolean;
  isRead: boolean;
  isAgent: boolean;
  showSender: boolean;
  groupEnd: boolean;
  onResend?: () => void;
  observe: (element: HTMLElement, messageId: number) => void;
  unobserve: (element: HTMLElement) => void;
}

export function MessageRow(props: MessageRowProps) {
  const { message, isOwn, isAgent, showSender, groupEnd } = props;
  const senderName =
    useUserNames()(message.senderId, carriedSenderName(message)) ?? "Someone";
  const rowRef = useReadObservation(props);

  return (
    <div
      ref={rowRef}
      className={`message-group-row${showSender ? " group-start" : ""}`}
    >
      {!isOwn && showSender && (
        <div className="message-sender">
          {senderName}
          {isAgent && <AgentBadge className="agent-badge" />}
        </div>
      )}
      <div className={`message-row${isOwn ? " outgoing" : " incoming"}`}>
        {!isOwn && (
          <span className="message-avatar-slot">
            {groupEnd && (
              <Avatar
                name={senderName}
                isAgent={isAgent}
                showAgentBadge={false}
              />
            )}
          </span>
        )}
        <div>
          <div
            className={`message-bubble${message.type === "custom" || message.type === "file" ? " rich-content" : ""}`}
          >
            <MessageContent
              message={message}
              isOwn={isOwn}
              senderIsAgent={isAgent}
            />
          </div>
          {(groupEnd || props.onResend) && <MessageMeta {...props} />}
        </div>
      </div>
    </div>
  );
}

/** Only messages from others with a server id are marked read. */
function useReadObservation({
  message,
  isOwn,
  observe,
  unobserve,
}: MessageRowProps) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const shouldObserve = !isOwn && message.id > 0;
  useEffect(() => {
    const element = rowRef.current;
    if (!element || !shouldObserve) return;
    observe(element, message.id);
    return () => unobserve(element);
  }, [observe, unobserve, message.id, shouldObserve]);
  return rowRef;
}

function MessageMeta({ message, isOwn, isRead, onResend }: MessageRowProps) {
  const time = new Date(message.createdAt).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  return (
    <div className="message-meta">
      {time}
      {isOwn && (
        <DeliveryStatus
          status={message.sendingStatus}
          isRead={isRead}
          onResend={onResend}
        />
      )}
    </div>
  );
}

function DeliveryStatus({
  status,
  isRead,
  onResend,
}: {
  status: Message["sendingStatus"];
  isRead: boolean;
  onResend?: () => void;
}) {
  if (status === "pending")
    return <span className="pending-dot">Sending…</span>;
  if (status === "failed")
    return (
      <span className="failed-dot">
        <KithwireIcon name="error" /> Failed
        {onResend && (
          <button
            type="button"
            className="kithwire-chat-ui-retry"
            onClick={(event) => {
              if (event?.detail === 0) {
                event.currentTarget
                  .closest<HTMLElement>('[role="log"]')
                  ?.focus({ preventScroll: true });
              }
              onResend();
            }}
          >
            Retry
          </button>
        )}
      </span>
    );
  if (status !== "sent") return null;
  return isRead ? (
    <span className="read-dot">
      <KithwireIcon name="checks" /> Read
    </span>
  ) : (
    <span className="sent-dot">
      <KithwireIcon name="check" /> Sent
    </span>
  );
}
